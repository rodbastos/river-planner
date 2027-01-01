# Ygara | Instruções de implementação para o IDE

Implemente no repositório [rodbastos/river-planner](https://github.com/rodbastos/river-planner) o primeiro beta por convite do Ygara. Trabalhe sobre o código existente. Leia `AGENTS.md` e `web/DESIGN.md`, confira as diferenças em relação à revisão `1cf6c34` e preserve alterações locais. Entregue código, testes e instruções de configuração. Não faça deploy nem push para `main` nesta tarefa.

## 1. O fluxo que precisa funcionar

Rodrigo salva a expedição do Rio Grande e envia o link pelo WhatsApp. Ana abre o link sem conta, explora o mapa, consulta o perfil de elevação e lê os marcadores. Para levar a expedição no celular, Ana entra com uma conta aprovada e toca em **Duplicar**. Ela passa a ser dona de uma cópia independente, ajusta os acampamentos, salva e toca em **Baixar para uso offline**. No rio, abre o Ygara em modo avião, escolhe a cópia baixada e liga o GPS no próprio mapa. A expedição de Rodrigo permanece intacta.

**Uma interface de mapa. Três URLs.** A propriedade da expedição determina as ações disponíveis. GPS é um botão. Download é uma ação. Ambos entram nesta entrega.

## 2. URLs e acesso

| URL | Sem login ou sem convite aprovado | Conta aprovada |
|---|---|---|
| `/` | Home pública com apresentação, formulário de convite e entrada com Google | Redirecionar automaticamente para `/app` com `replace` |
| `/app` | Redirecionar para `/` com `replace` | Planejador atual, nova expedição e lista das próprias expedições |
| `/e/:id` | Abrir a expedição pelo link, somente leitura | Autor edita a original. Demais pessoas visualizam e podem duplicar |

Use React Router em modo declarativo em `web/src/main.tsx`. Mantenha o Firebase Hosting, o domínio atual, o Vite e o mesmo repositório. Use Ygara como nome visível sem renomear o projeto Firebase ou invalidar dados locais. Exemplo de estrutura, com nomes de componentes sugeridos:

```tsx
<BrowserRouter>
  <Routes>
    <Route path="/" element={<HomeEntry />} />
    <Route path="/app" element={<PlannerEntry />} />
    <Route path="/e/:id" element={<ExpeditionEntry />} />
    <Route path="*" element={<NotFound />} />
  </Routes>
</BrowserRouter>
```

- Reutilize `App`, `MapView`, os painéis e gráficos em ambas as entradas do mapa. Mantenha o ID na URL e derive as permissões dos dados carregados. Evite um estado paralelo de navegação no Zustand.
- Enquanto a sessão e o convite são verificados, evite redirecionamentos prematuros. Um link direto tem prioridade. Ao entrar pelo link, preserve a URL e retorne à mesma expedição. Nunca duplique automaticamente ao fazer login.
- Em `/app`, o usuário aprovado pode criar e editar uma nova expedição antes de existir um ID. O primeiro salvamento usa o ID gerado pelo Firestore e troca a URL para `/e/{id}` com `replace`. Abrir outra expedição pela lista atualiza a URL. **Nova** volta a `/app` com o editor limpo, respeitando alterações pendentes.
- A home deve entregar no HTML inicial título, descrição, H1 e texto em português sobre planejamento e navegação nos rios brasileiros. Pré-renderize no build do Vite. Use `noindex` em `/app` e `/e/*`, preferencialmente via cabeçalhos do Hosting. Confira acesso direto, recarga e histórico. O rewrite para `index.html` já existe. Não exiba a home durante a abertura de uma expedição.

## 3. Permissões e botões

| Ação em uma expedição salva | Visitante | Convidado que não é autor | Autor aprovado |
|---|:---:|:---:|:---:|
| Explorar mapa, perfil, declividade, marcadores e copiar link | Sim | Sim | Sim |
| Duplicar para a própria conta | Pedir acesso ou entrar | Sim | Sim |
| Editar, salvar alterações ou excluir a original | — | — | Sim |
| Baixar para uso offline e ligar GPS | — | Após duplicar | Sim |

- **Compartilhar** usa a URL canônica da última versão salva, formada com a origem atual. Use o compartilhamento nativo quando disponível e ofereça copiar link. Se houver mudanças pendentes, deixe claro qual versão será enviada. Não salve silenciosamente.
- **Duplicar** cria um novo documento, com outro ID, dono atual e novas datas. Copie nome, traçado, origem, embarque, desembarque, marcadores, observações, métricas e perfil. Não copie identidade, vínculo de edição, posição GPS ou estado de download. Abra a nova URL após sucesso. Evite duplicação por toque duplo.
- **Baixar para uso offline** é diferente do botão de exportar KML. Preserve importação KML/GPX e exportação KML do editor. Usuários sem convite devem poder solicitar acesso a partir do link sem perder a rota.
- A visualização usa os dados salvos pelo autor. Não recalcule o perfil, adicione pontes, altere marcadores ou dispare consultas protegidas automaticamente ao abrir um link de terceiros. Bloqueie também atalhos e eventos de edição no mapa.

## 4. Dados, convites e isolamento entre expedições

Mantenha `expeditions/{id}` como fonte única. Preserve o formato atual de `routeJson`, `profileJson` e `waypoints`. Em `web/src/lib/expeditions.ts`, extraia a desserialização comum e adicione leitura por ID. Abrir um link não deve exigir baixar a biblioteca inteira.

**Implementação sugerida para o beta**

1. Reutilize Firebase Auth com Google. Para 20–50 pessoas, aceite pedidos por e-mail e permita aprovação manual no Firebase Console. Um registro por e-mail normalizado com estado pendente ou aprovado basta. Documente como liberar a primeira conta. Valide o e-mail verificado da conta. Impeça listar pedidos, ler pedidos alheios, aprovar a si mesmo ou rebaixar um aprovado ao reenviar o formulário.
2. Mantenha as leituras diretas da coleção e a escrita restritas ao dono aprovado. Na criação, exija `ownerId == uid`. Limite a listagem à consulta por `ownerId` do próprio usuário. Em atualizações, valide o dono anterior e impeça alteração de `ownerId`. Aplique o convite também nas funções e regras que dão acesso a operações reservadas do planejador. Teste as permissões fora da interface.
3. Para leitura por link, prefira uma função Python pública em `functions/main.py` que receba um único ID, valide-o e devolva somente os campos necessários à visualização e à cópia. Selecione explicitamente os campos, inclusive propriedades do GeoJSON e dos marcadores. Exclua UID, e-mail, metadados internos e credenciais. Sem busca ou listagem pública. Renderize campos enviados por usuários como texto seguro. Não crie uma segunda coleção de rotas. As regras do Firestore não ocultam campos individuais de documentos legíveis.
4. Toda nova expedição salva fica acessível pelo link, sem etapa de publicação. Avise no primeiro salvamento que quem tiver o link poderá ler os marcadores e as observações. Para preservar dados anteriores ao beta, mantenha documentos antigos acessíveis ao dono e habilite a leitura por link no primeiro compartilhamento pelo autor, com aviso. Não abra os documentos legados em massa.
5. Em `web/src/store.ts`, `web/src/components/RouteManager.tsx` e `web/src/components/MapView.tsx`, revise restauração, `persistSession`, estado `saved` e câmera. A sessão do editor deve ficar isolada por conta e expedição. Abrir um link não pode apagar a edição anterior, reutilizar o ID errado nem mostrar o último mapa enquanto a nova rota carrega. Ignore respostas atrasadas após troca de ID. Para link inexistente ou removido, mostre uma mensagem e uma saída adequada.

## 5. Download, PWA e GPS

**Critério principal** — depois de concluir o download, fechar completamente o aplicativo e reiniciar o celular em modo avião, o autor consegue encontrar a expedição baixada, abri-la e acompanhar sua posição no mapa. O fluxo deve funcionar sem renovar login, consultar o Firestore ou esperar resposta de rede.

- Configure manifesto com `start_url: "/app"`, escopo `/`, ícones e service worker. Guarde a interface, JS, CSS, fontes, workers e recursos locais necessários. Sirva a aplicação em navegações diretas offline para `/app` e `/e/:id`. Evite pré-cache dos diretórios nacionais inteiros de BHO6 e OSM.
- Use IndexedDB para os pacotes locais, identificados por conta, ID e versão salva. Inclua geometria completa, pontos, observações, métricas, perfil disponível e mapa do corredor. Mostre **Baixando**, **Disponível offline**, **Atualização disponível** ou **Falha**. Permita atualizar e remover só a cópia local. Valide o pacote antes de marcá-lo como pronto. Uma atualização interrompida deve preservar a última versão válida.
- Na própria lista de `/app`, permita abrir as baixadas sem internet. Resolva a cópia local da sessão previamente autorizada antes de aplicar redirecionamentos online. Trate conexão instável, sessão remota expirada, pacote ausente e falta de espaço. Não mostre downloads de outra conta. Diferencie perda de sinal de logout explícito.
- **Mapa offline mínimo sugerido:** reaproveite o traçado, a hidrografia do entorno já servida pelo projeto e os marcadores em um estilo MapLibre local legível. Use o corredor da rota com margem, sem gerar infraestrutura própria de mapas. Em `web/src/`, verifique `lib/network.ts`, `lib/hydro.ts`, `lib/osm.ts` e `lib/basemaps.ts`. Garanta rótulos legíveis sem depender dos glifos remotos. Mostre a cobertura antes do download. Não prometa satélite offline. Para camadas externas, só faça download antecipado com permissão do provedor. Não use o servidor público de tiles do OSM para isso.
- **GPS:** botão no mapa para ligar e desligar a localização. Use `watchPosition` em contexto seguro, com permissão solicitada após o toque. Mostre posição, precisão e quando a leitura está desatualizada. Permita acompanhar, arrastar livremente e recentralizar. Encerre com `clearWatch` ao desligar, trocar de expedição ou desmontar. Trate acesso negado e sinal ausente. Não grave nem transmita a posição ao servidor.
- Preserve o mapa, o perfil e os controles úteis no celular. Em modo avião, sinalize a indisponibilidade de telemetria ao vivo, novas fotos e recálculos remotos. Não apresente estimativas do modelo de elevação como quedas confirmadas em campo.

## 6. Ordem de execução e aceite

Implemente os três blocos na mesma entrega. Valide cada um antes de avançar.

| Bloco | Testes de aceite |
|---|---|
| 1. Home, convite e URLs | Conferir o HTML da home. Testar visitante, conta pendente e aprovada, primeiro login, recarga, voltar e acesso direto às três URLs. |
| 2. Compartilhamento e cópia | Usar contas A e B e uma janela anônima. A salva e compartilha. B abre, duplica e altera a cópia. A original fica intacta. A edição anterior de B continua recuperável. Testar link inválido, permissão negada, troca de proprietário, listagem indevida e dados legados. |
| 3. PWA, download e GPS | No celular, baixar uma expedição, reiniciar em modo avião, abrir pelo ícone, localizar a baixada e testar GPS, precisão, zoom, rótulos, pontos e gráfico. Simular download interrompido, atualização, remoção local, permissão de GPS negada e troca de conta. |

Execute o build em `web/` com `npm run build`, rode `node --test routing.test.mjs` com os dados de teste disponíveis e acrescente testes para as novas regras e fluxos nos emuladores Firebase. Verifique regressões com `Tracados-Alto-Parnaiba.kml`. Informe arquivos alterados, configuração manual de convites, verificações executadas, falhas e pendências. Identifique separadamente o que foi simulado e o que foi validado em celular real.

**Fora desta entrega** — catálogo, publicação, níveis de visibilidade, tela ou URL de navegação separada, planos pagos, colaboração simultânea, criação de servidor de mapas, migração de stack e alteração de licença do repositório. Mantenha o projeto preparado para distribuição aberta e não inclua segredos no código.

## Referências para implementação

[React Router](https://reactrouter.com/start/declarative/routing) · [Segurança por documento no Firestore](https://firebase.google.com/docs/firestore/security/rules-fields) · [Funções callable](https://firebase.google.com/docs/functions/callable) · [Navegação offline com Workbox](https://developer.chrome.com/docs/workbox/modules/workbox-routing/) · [Geolocalização](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition) · [Política de tiles do OSM](https://operations.osmfoundation.org/policies/tiles/) · [Controle de indexação](https://developers.google.com/search/docs/crawling-indexing/block-indexing)
