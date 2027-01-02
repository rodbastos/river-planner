# River Planner

Planejador de expedições fluviais. Contexto e decisões em `plano.md`.

## Estrutura

- `web/` — SPA React 18 + TypeScript + Vite + Tailwind v4 + MapLibre GL + ECharts + zustand + Firebase SDK.
- `functions/` — Firebase Cloud Functions **Python** (`firebase_functions`, `rasterio` para ALOS DEM COG via HTTP range requests).
- `firebase.json`, `firestore.rules` — hosting aponta para `web/dist`.

## Setup

```bash
# frontend
cd web && npm install
cp .env.example .env.local   # preencher chaves (já preenchido localmente)

# functions (Windows git-bash)
cd functions && python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt
# credenciais da API HidroWebService da ANA (não versionadas; já criadas localmente):
#   functions/.env       → ANA_ID=<CNPJ/CPF>
#   functions/.env.local → ANA_SENHA=<senha>
# em produção ANA_SENHA é secret do Secret Manager:
#   firebase functions:secrets:set ANA_SENHA   (uma vez; já criado em river-planner)
```

## Comandos

```bash
cd web && npm run dev        # dev server
cd web && npm run build      # tsc -b && vite build (typecheck incluso)
firebase emulators:start     # auth/functions/firestore locais (set VITE_USE_EMULATOR=true)
firebase deploy              # hosting + functions + rules
```

Verificação: rode `npm run build` (typecheck) após mudanças no `web/`. Testes de
tela/visuais o usuário faz manualmente — não tente abrir o app no navegador
(a rota `/app` exige login Google).

## CI/CD

Dois ambientes: **stage** = projeto `river-planner` (branch `stage`), **prod** = projeto
`ygarapp` (branch `main`). Aliases no `.firebaserc`: `firebase deploy --project stage|prod`
(`default` = stage).

`.github/workflows/deploy.yml` — push em `main` ou `stage` (ou `workflow_dispatch` manual no
branch) faz deploy completo no projeto correspondente (`FIREBASE_PROJECT` por `github.ref_name`):
baixa os tiles BHO6 do asset `bho6-v1.tar` da release `bho6-v1` (o GeoPackage e os
binários não são versionados), roda `npm ci` + `node --test routing.test.mjs` + build do `web/`
e `firebase deploy --only hosting,functions,firestore` (o predeploy `check-build.mjs` valida
os tiles no `web/dist`). O job usa o GitHub Environment `production`/`stage` conforme o branch
— os secrets `VITE_FIREBASE_*` e `FIREBASE_SERVICE_ACCOUNT` de cada projeto vivem lá; os demais
`VITE_*` (ArcGIS, Flickr etc.) seguem em repo secrets/vars compartilhados. O build
aborta se `VITE_FIREBASE_PROJECT_ID` != `FIREBASE_PROJECT` (proteção contra secret faltante no
environment cair no fallback do repo). **O target `storage` fica fora do CI**: a SA
`github-actions@…` não tem `firebasestorage.defaultBucket.get` — `storage.rules` muda
raramente e é deployado manualmente (`firebase deploy --only storage`; alternativa:
dar `roles/firebasestorage.admin` à SA e voltar o target). Após o deploy, o step
"Prune old hosting versions" roda `tools/hosting-cleanup.mjs` (REST API, sem deps — auth pela
SA ou `GOOGLE_ACCESS_TOKEN`): cada versão retida do Hosting guarda cópia integral do dist
(~930 MB de tiles BHO6+OSM) e a métrica de armazenamento **não deduplica** entre versões, então
cada deploy soma ~1 GB; o script mantém só as 2 mais recentes + a live. Deploys locais
frequentes pedem rodar à mão: `GOOGLE_ACCESS_TOKEN=$(gcloud auth print-access-token) node
tools/hosting-cleanup.mjs <projeto> 2`.

Secrets: `FIREBASE_SERVICE_ACCOUNT` de prod = JSON da SA `github-actions@ygarapp.iam.
gserviceaccount.com` (mesmas 6 roles da SA homônima do river-planner); o de repo continua sendo
o do river-planner e serve o environment `stage`. `VITE_FIREBASE_*` de prod vem do web app
"Ygara" (`1:20942669542:web:42bffac5dc4ec9359d5d27`); localmente `web/.env.production.local`
(gitignored) sobrepõe o `.env.local` em `vite build`. Para reempacotar os tiles quando a base mudar:
`tar -cf data/bho6-v1.tar -C web/public bho6 && gh release upload bho6-v1 data/bho6-v1.tar --clobber`.

Checklist de setup do projeto novo (feito p/ `ygarapp`, serve de receita): criar web app
(`firebase apps:create WEB`), `functions/.env` já vale p/ ambos (ANA_ID compartilhado),
`echo <senha> | firebase functions:secrets:set ANA_SENHA --project ygarapp --data-file -`,
SA `github-actions` com roles cloudbuild.builds.editor, cloudfunctions.admin,
datastore.indexAdmin, firebasehosting.admin, firebaserules.admin, iam.serviceAccountUser,
GitHub Environments + secrets, e no console: ativar Google sign-in (Authentication) e o
Firestore/Storage.

## Decisões de arquitetura

- **Basemap**: abstração em `web/src/lib/basemaps.ts`. Providers: Esri World Imagery (default, via
  `ibasemaps-api.arcgis.com` raster tiles + `VITE_ARCGIS_API_KEY`) e OpenStreetMap raster. Nomes dos rios
  vêm de `noriocomp` da BHO6, com controle independente das linhas em Camadas → Mapa base.
  Camadas de análise ficam em sources próprios (`route`, `selection`, `points`, `hoverpt`, `kmmarks`,
  `slope`, `hydro`, `candidate`, `snap`, `others`) — troca de basemap não toca nelas (`styledata` re-adiciona).
  **Toda symbol layer precisa de `text-font: ['Noto Sans Regular']` explícito** — o default do spec
  (`Open Sans Regular, Arial Unicode MS Regular`) não existe em `public/fonts/`; um range de glifo
  sem arquivo volta como `index.html` (SPA fallback do dev e rewrite `**` do hosting), o parser pbf
  explode (`Unimplemented type: 4`) e **o tile inteiro do source morre no worker** — somem círculos e
  linhas junto com os rótulos. `glyphSafe` no MapView troca por '·' chars fora das faixas baixadas
  (0–511, 8192–8447) em textos vindos de usuário/dados externos (nota de marcador, nome de estação/rio).
  **Créditos do rodapé são condicionais**: o AttributionControl cita todo source com layer
  visível, mesmo vazio — por isso `hydro`/`hydro-labels`/`telemetry-*`/`route`/`slope` ficam com
  `visibility: none` enquanto não há o que desenhar (hidrografia sem feições na viewport, sem
  estação selecionada, sem rota), e o `photos` não tem `attribution` (autor/licença de cada foto
  já vão no popup e no lightbox).
- **Elevação**: function callable `sample_elevation` (auth obrigatória) → `functions/dem.py`
  amostra o DEM em COGs públicos via rasterio/vsicurl. Único provider: ALOS AW3D30
  v3.2 na coleção JAXA `JAXA.EORC_ALOS.PRISM_AW3D30.v3.2_global` (Wasabi `je-pds`, nível 3, tiles
  `.../2021-02/3/W045.00-W044.00/W045.00-S22.00-W044.00-S21.00-DSM.tiff` + `-MSK.tiff`).
  Tiles 1°×1°, bilinear, cache LRU de datasets. A máscara entra no condicionamento e na validade:
  MSK `& 3` = 2/3 = água/mar, `== 1` = nuvem/neve sem preenchimento
  (pixel inválido → nodata), MSK ≥ 4 = void preenchido por outro DEM (válido). O campo `wbm`/`waterMask`
  carrega o byte MSK bruto; o frontend normaliza com `maskClass` (`msk & 3`) e usa as classes
  de artefact `MASK_ARTEFACT_CLASSES` (0/2). Perfis guardam `elevationSourceVersion`;
  o bump de `PROFILE_ALGO_VERSION` para 3 invalidou perfis legados (Copernicus).
- **Auth**: Google sign-in obrigatório. Function `sample_elevation` e regras do Firestore
  rejeitam anônimo/não-autenticado (`firebase.sign_in_provider != 'anonymous'`).
- **Estado**: `web/src/store.ts` (zustand). Sincronização mapa↔gráfico via `hoverKm` (distância ao longo do rio).
- **Import**: KML/GPX via `@tmcw/togeojson`; linha mais longa = rota; pontos "Embarque"/"Desembarque" = put-in/take-out.
- **Perfil**: resample 250 m (turf.along) → function → raw + tratado (fill + suavização + monotônico) em `geo.ts/processElevations`.
- **Rio por declividade**: toggle em Camadas (`slopeLayer`/`slopeScale` na store) → `geo.ts/slopeStretches`
  particiona a rota em trechos contíguos de `slopeWindowKm` km (mesma janela do gráfico; resto < metade
  funde no último) e `slopeFeatures` fatia a geometria original por trecho mantendo os vértices,
  com `band` 0–4. Escala absoluta fixa (0,5/1/2/5 m/km) ou relativa (frações 20–80% do máximo do rio).
  Os sources `slope`, `selection` e `upstream` usam `tolerance: 0` — o geojson-vt descarta do tile
  LineStrings menores que ~29 km/2^z, e as fatias da rota (dezenas de metros) sumiam em zoom aberto.
- **Pontes e nomes OSM**: `lib/osm.ts` ganhou o fetcher `overpass` compartilhado (Cache Storage
  por query, mirrors Overpass em rotação — cada busca parte do último que respondeu,
  timeout 8 s por mirror) usado por `onlineWays` (hidrografia do refine), `onlineBridges`
  (`way["bridge"]`) e `nearbyNamed` (`nwr["name"](around:100)` → `out center`). `corridorBoxes`
  (caixas ~1,1 km ao longo da rota, máx. ~22 km) saiu de `refineNewRoute` e é reusado pelas pontes.
  Detecção automática ao carregar a rota (sem toggle — pontes são marcadores) →
  `lib/bridges.ts/searchBridges`
  intersecta cada bridge way com a rota segmento a segmento (dedupe 30 m, prefere way nomeada,
  fallback "Ponte") e `store.addBridges` **converte travessias em marcadores comuns**
  (`origin: 'bridge'`, `ref` = `w<wayid>` — dedupe entre buscas; pula refs ocultadas ou
  marcador existente a <30 m; falha na busca dispara uma retentativa em ~20 s e, persistindo,
  um toast dispensável no mapa). Excluir um marcador de pente grava o `ref` em `hiddenBridges`
  (`river-planner:hidden-bridges:v1`) → não volta no rescan. No detalhe do marcador, o botão
  "Nomes · OSM" chama `nearbyNamed` a 100 m e mostra chips clicáveis que preenchem o `note`
  (auto-preenche com o mais próximo se vazio). Popups de marcador (inclusive pontes) são
  padronizados com o link "Buscar no Google Maps" (`/maps/search/?api=1&query=lat,lng` —
  site público, sem API/custo; o usuário digita o termo lá).
- **Telemetria ANA**: modo `telemetry` do painel inferior (botão no canto superior direito da
  TopBar e do `chart-tools`), ocupa o lugar do módulo de declividade. Callables
  `telemetry_stations` (coords da rota → estações telemétricas ordenadas por distância; o
  inventário `HidroInventarioEstacoes` exige filtro de UF — `functions/ana.py` escolhe as UFs
  pela bbox da rota) e `telemetry_series` (`SerieTelemetricaAdotada/v2`,
  cota cm / vazão m³/s / chuva mm acumulada no intervalo → convertida a mm/h no gráfico;
  intervalos DIAS_7–30 e `MESES_12` = janelas de 30 dias ancoradas em `Data de Busca
  (yyyy-MM-dd)` — o nome literal do parâmetro inclui o sufixo — em threads paralelas com retry
  de 5xx; janela que falha vira lacuna). **Cache no Firestore, compartilhado entre usuários/rotas**:
  `ana_inventory/{uf}` (só estações telemétricas, campos reduzidos, TTL 7 dias — inventário
  frio ~17s/UF → ~0,1s) e `telemetry_cache/{code}/months/{YYYY-MM}` (um doc por mês; busca só
  o delta desde a última medição cacheada — ano inteiro vira 1 chamada à ANA — e pula a API se
  `lastFetch` <15 min, o intervalo de medição; meses só são regravados quando alterados).
  Callable `telemetry_stats` gera climatologia (mediana + P10/P90 por mês) das séries
  convencionais diárias `HidroSerieVazao/Cotas/Chuva` (366 dias/request, registro mensal
  com slots _01.._31, décadas de histórico; `Data_Periodo_*_Inicio` do inventário dá o ano
  inicial) — gravada em `telemetry_cache/{code}.stats` com refresh anual (fetch único ~20 s)
  e plotada como banda sombreada + mediana tracejada atrás da série.
  Credenciais: `ANA_ID` via `os.environ` com fallback no código (StringParam com default não
  resolve em deploy não-interativo) e `ANA_SENHA` SecretParam. Token OAUth de 60 min cacheado
  com refresh em 401. Só a estação selecionada aparece no mapa (source `telemetry`,
  `tolerance: 0`): marcador rosa com halo, nome sempre visível e linha tracejada ao ponto mais
  próximo da rota com a distância. A série plota em grid único: cota (eixo esq), vazão (eixo
  dir) e chuva mm/h em barras invertidas no topo (3º eixo); arraste no gráfico dá zoom no
  período (dataZoomSelect + `inside` na roda) e um botão restaura o período inteiro.
  Períodos: 7/14/30 dias e 12 meses (padrão). **Sem modo offline** — os dados são
  rede pura (callables → ANA): o botão some da TopBar (`useOnline`),
  `setChartMode('telemetry')` é negado sem conexão e perder a rede com o painel
  aberto volta o modo para elevação (listener `offline` na store).
- **Imagens**: modo `images` do painel inferior (botão na TopBar, visível com rota ou pontos) →
  `lib/commons.ts/searchCommonsImages` consulta o MediaWiki Action API do Wikimedia Commons
  (`generator=geosearch`, ns 6, `iiprop=url|mime|extmetadata`, `origin=*` para CORS; raio máx. 10 km),
  `lib/flickr.ts/searchFlickrPhotos` busca fotos no `flickr.photos.search` (REST
  `api.flickr.com/services/rest`, `format=json&nojsoncallback=1`, `has_geo`, raio em km máx. 32 —
  mesmo valor do seletor, `sort=interestingness-desc`, `extras` trazem `url_m/z/l`, geo, data,
  autor e `license` numérica mapeada no código; exige `VITE_FLICKR_API_KEY` — sem ela a fonte
  some do seletor; erros da API vêm em HTTP 200 com `"stat":"fail"`, code 100/96/97
  = chave inválida),
  `lib/inat.ts/searchInatPhotos` busca observações com foto na API v1 do iNaturalist
  (`/observations?photos=true&geo=true`, raio em km — mesmo valor do seletor, `order_by=votes`,
  `per_page` 200, `locale=pt-BR` para nome comum do táxon; thumb/full trocam `/square.` por
  `/medium.` 500 px e `/large.` 1024 px na URL da foto; API pública sem chave).
  Itens são `GeoPhoto` (`source`/`id`
  string: `commons:<pageid>`, `inat:<obsid>` ou `flickr:<photoid>`). **Centros de busca são
  amostrados ao longo do traçado** (com rota): espaçamento ~10 km cobre o corredor de
  `imageRadius` (default 500 m) com círculos de raio maior (`hypot(step/2, radius)+250 m`,
  teto 10 km = cap Commons/iNat; máx. 60 centros) e as fotos retornadas são filtradas por
  `geo.ts/distToLineM` ≤ `imageRadius` — só ficam as do corredor. Sem rota, os centros são os
  pontos nomeados (put-in `wpid 'putin'`, marcadores, take-out `'takeout'`) com o raio do seletor.
  Resultados ficam em
  `images` na store (lista plana, dedupe por `pageId`; cada foto só herda `wpid`/`dist` do ponto nomeado
  quando está a ≤50 m dele — `IMAGE_POINT_LINK_M`; mais longe fica `wpid ''` e vira o grupo "Sem ponto",
  ordenado pelo km do rio (`nearestPointOnLine`) depois dos grupos nomeados; caches separados em memória:
  Commons, iNaturalist, Flickr e fotos de usuários por
  coordenada+raio da busca); rota/ponto/raio/fontes alterados com o painel aberto refazem a busca. O painel (`ImagesPanel.tsx`) mostra todas as fotos numa grade
  única ordenada por ponto+distância, com badge colorido do ponto em cada card (não-atribuídas ficam sem
  badge; pseudo-id `''` "Sem ponto" em `namedPointIds` enquanto existirem), **filtros
  multi-select** de pontos e de fontes (`FilterSelect` — dropdowns com switches; `imagePoints`/`imageSources`
  na store, sets vazias = todos/todas; ids de pontos inexistentes são podados num subscribe) —
  fontes desmarcadas nem são consultadas, e os filtros persistem em
  `river-planner:image-filters:v1` (localStorage) e no campo `imageFilters` do doc `expeditions`
  (salvo no `saveExpedition`, devolvido sanitizado por `expedition_get`, aplicado no `loadDoc`)
  — e raio (500 m–10 km, `IMAGE_RADII`), lightbox com "Ver no mapa"/link pro Commons e botão que cria um
  marcador comum na coordenada da foto (nota=título, obs=data/autor/licença). O X em cada card
  oculta a foto (`hiddenImages` na store, persistido em `river-planner:hidden-images:v1`).
  As posições das fotos vão para o source `photos` no mapa (ícone SDF de câmera
  `wp-photo`, lilás `#c4b5fd`; popup com thumbnail) — exceto as
  ligadas a um marcador (`wpid` a <15 m do ponto), que só aparecem como thumbnails no popup do
  marcador (dedupe). O lightbox é global (`photoView` na store, `PhotoLightbox` montado no App):
  abre pelo grid do painel ou pelo clique no thumbnail do popup do marcador; sem o painel aberto
  o popup consulta `user_photos` num raio de 100 m. Fechar o
  painel sai do modo, como na telemetria.
  **Fotos de usuários** (source `user`, id `user:<docid>`, públicas para todos os
  autenticados): botão de upload na toolbar aceita `.zip` e/ou JPEGs soltos →
  `lib/userphotos.ts/importUserPhotos` descompacta com `fflate`, lê o GPS do EXIF
  com `exifr` (sem GPS, HEIC ou >20 MB nem sobe pro Storage), gera thumb 480 px
  via canvas respeitando `imageOrientation: 'from-image'` e grava
  `user-photos/{uid}/{docid}{,_thumb}.jpg` (regras em `storage.rules`: leitura
  autenticada, escrita só na própria pasta) + doc em `user_photos` (`firestore.rules`:
  read autenticado, create/delete só o dono — `ownerId`). A busca
  (`searchUserPhotos`) faz range query por `lat` no Firestore e filtra lng/distância
  no cliente, usando o mesmo raio do seletor. `deletePhoto` (lixeira no lightbox,
  só nas próprias) apaga doc + arquivos; status do envio aparece na toolbar
  (`photoImport`).
- **Seleção de trecho**: brush lineX do ECharts → `selection` em km → destaque no mapa via `lineSliceAlong` + métricas recalculadas.
- **Marcadores**: `waypoints` na store (`{id, point, note, obs?, color?, icon?}` — `note` = rótulo no mapa, `obs` = texto longo). Mira na seção Marcadores ativa `picking:
  'waypoint'` — cada clique no mapa cria um ponto e o modo permanece ativo (X/Esc para sair). Clique
  num marcador abre popup com a nota; lista no painel permite editar nota, expandir para editar
  coordenadas e cor (`updateWaypoint`), localizar (`flyTo`/`mapTarget`) e excluir. Pontos nomeados de
  KML/GPX viram marcadores na importação e saem como Placemarks no export. Persistem na sessão e na
  expedição (`expeditions.waypoints`).
  **Ícones** (`lib/markerIcons.ts`, conjunto fechado de 7): `putin` (caiaque), `takeout` (bandeira),
  `bridge` (`TbBuildingBridge2` do react-icons/tb — o `Bridge` do lucide era ilegível pequeno),
  `rapid` (corredeira), `camp`, `danger`, `support` (apoio/porto). Put-in/take-out e
  pontes OSM ganham o ícone automaticamente (`icon` ausente + `origin: 'bridge'` → `bridge`);
  `'none'` força o círculo colorido. No mapa são imagens SDF rasterizadas em runtime a partir do
  próprio componente de ícone, lucide ou react-icons (createRoot+flushSync → SVG → canvas,
  `registerMarkerIcons` no MapView)
  tingidas por `icon-color` com a cor do marcador — layer `pointicons` substitui o círculo nas
  features com `icon` (hit-test consulta as duas layers). Seletor `MarkerIconPicker` no detalhe do
  painel e no popup. Ícones só de mapa ficam em `MAP_ONLY_ICONS`/`MAP_ICONS` (registrados pelo mesmo
  `registerMarkerIcons`, fora do seletor): hoje só `photo` (Camera do lucide), usado pela layer
  `photos`.
- **Sessão**: `localStorage` guarda a visão do mapa (`river-planner:view:v1`, gravada no `moveend`)
  e a rota em edição (`river-planner:session:v1` — rota, otherLines, comparison, pontos, perfil,
  marcadores, nome e vínculo com expedição salva). Ambas são restauradas na abertura: a visão vence o `frame` inicial
  da rota (ResizeObserver pula o primeiro notify quando há visão salva) e, sem perfil persistido,
  `fetchProfile` roda quando o auth resolve. Exceção: ao abrir expedição por `/e/:id` (`loadDoc`), `expedition`
  já está na store no init do mapa — a visão salva é ignorada e o traçado é sempre enquadrado.

## Pendências conhecidas

- Function `sample_elevation` deployada em `us-central1` (runtime python312). Deploy local exige
  `PATH="$PWD/functions/venv/Scripts:$PATH" firebase deploy` no Windows (o CLI não ativa o venv no git-bash).
- Desabilitar o provider "Anonymous" no console Firebase (Authentication → Sign-in method).
  Docs salvos por uid anônimo antigo ficam órfãos — corrigir `ownerId` no console do Firestore.
- v0.2 (não implementado): roteamento BHO6 (`cotrecho`/`nutrjus`), GeoPackage nacional.
- KML de teste: `Tracados-Alto-Parnaiba.kml` (Riozinho→Parnaíba, ~118 km).
- Benchmark de elevação: `tools/elevbench/bench.mjs` amostra o ALOS nos pontos de validação
  do Rio Grande, MG (quedas reais e falsos positivos conhecidos) — monta a rota na BHO6 local,
  amostra via `tools/elevbench/sample.py` (venv de `functions/`) e gera `report.txt`/`report.json`.

## Ygar.app — beta aberto (rotas, compartilhamento, offline)

- **Nome visível**: Ygar.app (HomeEntry, TopBar, index.html, manifest) — de *ygarapé*,
  "caminho na água" em tupi; no wordmark o ponto usa a cor do rio (`--river`). O projeto
  Firebase continua `river-planner`.
- **Home `/`**: hero com paisagem SVG inline (`components/Landscape.tsx`, mesma arte do
  `valley.svg`, `preserveAspectRatio slice` + overlay `.home-hero::after` fundindo em
  `--base`) e marca `components/Logo.tsx` — a arte canônica é `public/Ygara.svg`
  (path único, viewBox 768; `currentColor` no rio → herda `--river`; TopBar e
  home usam). CTAs:
  "Usar no navegador" (sign-in Google) e "Baixar o app" (`beforeinstallprompt` → prompt
  nativo; sem o evento — iOS Safari não dispara — abre `.install-tip` com passo a passo;
  `appinstalled`/`display-mode: standalone` viram "App instalado"). Logado, o CTA
  primário vira "Abrir na web" (nav /app) — a home nunca redireciona. Empilhados
  (≤560px) os CTAs usam `flex: none` e `.primary` carrega `min-height`: `flex-basis:
  0%` no eixo vertical ignora `height` e esmaga o botão ao conteúdo — só
  `min-height` segura. Mesmo conteúdo
  pré-renderizado inline no index.html (espelhar alterações lá). Ícones:
  `icon.svg` + `icon-maskable.svg` no manifest (favicon `/icon.svg`) e PNGs
  192/512/maskable regerados pela mesma marca via `tools/gen_icons.py`
  (Pillow, venv de `functions/`).
- **Rotas** (React Router declarativo em `web/src/main.tsx`): `/` home pública,
  `/app` planejador (conta Google com e-mail verificado), `/e/:id` expedição por
  link (leitura para todos; autor edita; demais podem duplicar). Entradas em
  `web/src/entries/`. `noindex` em `/app` e `/e/**` via headers do Hosting.
  Toda abertura de `/e/:id` (rede ou pacote offline, dono ou visitante) começa
  **mapa-first** — `loadDoc` fecha `sidebarOpen`/`chartOpen`; os painéis abrem
  pelos botões da TopBar.
- **Acesso**: cadastro aberto — `approved()` nas rules = `signedIn() + email_verified`;
  `_require_approved` nas callables idem. Sem convite nem aprovação manual.
- **Compartilhar**: `expedition_get` (on_request público em `functions/main.py`)
  devolve só os campos de visualização/cópia + flag `mine` — nunca `ownerId`.
  Docs novos gravam `linkAccess: true`; legados sem o campo só abrem ao dono.
  URL: `VITE_EXPEDITION_GET_URL` (gen2 .run.app) ou fallback
  `us-central1-<project>.cloudfunctions.net/expedition_get`.
- **Perfil obrigatório na expedição**: leitura (`/e/:id`) nunca recalcula
  elevação — o doc precisa chegar completo. `saveExpedition` rejeita
  `profile` nulo/vazio, o botão Salvar/Duplicar fica desabilitado sem perfil
  e as rules exigem `profileJson` string >10 no create/update. Doc legado
  sem perfil: o dono abre e usa "Calcular" no SidePanel antes de salvar.
- **SidePanel** (edição): ordem das seções muda com o contexto — sem rota, a
  criação vem primeiro ("Início e fim da rota", campos `Put-in (entrada)` /
  `Take-out (saída)`, no slot `creation` do `RouteManager`) e a importação de
  KML/GPX é a segunda opção; com rota, fica Resumo (recolhível, reabre sozinho
  ao selecionar trecho no gráfico) → Marcadores → "Início e fim da rota"
  (recolhida por padrão — mudar os pontos e buscar rios retraça o trajeto).
- **Sessão**: isolada por conta — `river-planner:session:v1:{uid|anon}`
  (`setSessionUser`); `LAST_UID` guarda a última conta autorizada (apagada só no
  logout explícito via `clearSessionUser`) e resolve a cópia offline em `/e/:id`
  sem rede. Modo leitura (`readOnly` na store) nunca grava sessão e bloqueia
  mutações (setPoints, marcadores, fetchProfile, bridges, routing).
- **Offline/PWA**: `vite-plugin-pwa` (generateSW, navigateFallback `/index.html`,
  bho6/osm fora do pré-cache, glifos `Noto Sans Regular` locais em
  `public/fonts/` para rótulos offline). Pacotes no IndexedDB `ygara-offline`
  (`lib/offline.ts`, chave `${uid}:${expId}`): payload + hidrografia do corredor
  via `hydro('view')` (margem `corridorMarginKm` ~10%/5 km) + tiles Esri do
  corredor (`corridorTiles`, margem ~4 km, zooms 9–13 adaptivos ao teto de 900
  tiles, gravados no cache `ygara-basemap` que o runtimeCaching do SW serve) +
  as fotos do painel de imagens (lista `pkg.photos` — o subconjunto visível no
  painel na hora do download, filtros de ponto/fonte aplicados — restaurada no `loadDoc`,
  thumbs + ampliadas pré-baixadas no cache `ygara-photos` — mesmo do
  runtimeCaching para `upload.wikimedia.org`/`staticflickr`/`inaturalist`/
  `firebasestorage`, teto `PHOTO_MAX` 200; `fetchImages` nem roda sem rede e
  preserva a lista) —
  **pré-download de tiles Esri é zona cinzenta nos termos da Esri** (cache
  temporário é permitido; volume questionável — decisão do dono da chave).
  Se o doc salvo não tem `profileJson` (salvo antes do cálculo), o pacote usa
  o perfil da sessão (`opts.profile`). Versão por `updatedAt`; botão "Baixar
  p/ offline" no RouteManager (só dono) com progresso hidrografia/imagens/fotos.
  A lista de `/app` mostra os pacotes baixados (badge "offline") mesmo sem rede.
  Mapa offline = `offlineProvider` (fundo escuro + raster Esri do cache —
  tile ausente falha transparente — + hidro baixada no source `hydro`).
- **GPS**: botão no MapView, só fora do modo leitura (`watchPosition`, source
  `gps`, círculo de precisão, leitura velha fica cinza; `clearWatch` ao
  desligar/desmontar/trocar rota). O botão abre um dropdown (`gpsMenu`/
  `.gps-panel`, fecha ao escolher, em clique no mapa ou Esc) com os modos
  "Seguir posição" / "Só mostrar no mapa" (e "Desligar GPS" quando ligado);
  o botão distingue os modos por ícone+cor (flecha `Navigation` cor-de-rio =
  seguindo, mira `LocateFixed` âmbar = só mostrando). Arrastar o mapa,
  enquadrar rota ou `mapTarget` soltam a câmera sem desligar o GPS. O recentrar por fix só
  ocorre quando a posição sai de ~15% do centro da tela e **nunca toca o
  zoom** (só o primeiro fix e o clique em "Seguir posição" forçam ≥14,5).
  Moveends causados pelo seguir (`followEase`) não gravam `saveView`; o
  texto da data Esri mantém o último valor durante o movimento e o status
  "Carregando rios…" só aparece após 600 ms — senão ambos piscavam a cada
  recentrar.
- **Testes**: `web/rules.test.mjs` (`@firebase/rules-unit-testing`, exige
  `firebase emulators:start --only firestore`); `node --test routing.test.mjs`
  continua cobrindo rede/geo.
