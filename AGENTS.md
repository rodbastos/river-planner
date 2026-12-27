# River Planner

Planejador de expedições fluviais. Contexto e decisões em `plano.md`.

## Estrutura

- `web/` — SPA React 18 + TypeScript + Vite + Tailwind v4 + MapLibre GL + ECharts + zustand + Firebase SDK.
- `functions/` — Firebase Cloud Functions **Python** (`firebase_functions`, `rasterio` para Copernicus DEM COG via HTTP range requests).
- `firebase.json`, `firestore.rules` — hosting aponta para `web/dist`.

## Setup

```bash
# frontend
cd web && npm install
cp .env.example .env.local   # preencher chaves (já preenchido localmente)

# functions (Windows git-bash)
cd functions && python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt
```

## Comandos

```bash
cd web && npm run dev        # dev server
cd web && npm run build      # tsc -b && vite build (typecheck incluso)
firebase emulators:start     # auth/functions/firestore locais (set VITE_USE_EMULATOR=true)
firebase deploy              # hosting + functions + rules
```

## Decisões de arquitetura

- **Basemap**: abstração em `web/src/lib/basemaps.ts`. Providers: Esri World Imagery (default, via
  `ibasemaps-api.arcgis.com` raster tiles + `VITE_ARCGIS_API_KEY`) e OpenStreetMap raster. Labels Esri =
  layer raster separado (World_Boundaries_and_Places). Usuário alterna em Camadas → Mapa base.
  Camadas de análise ficam em sources próprios (`route`, `selection`, `points`, `hoverpt`, `kmmarks`,
  `slope`, `hydro`, `candidate`, `snap`, `others`) — troca de basemap não toca nelas (`styledata` re-adiciona).
- **Elevação**: function callable `sample_elevation` (auth obrigatória) → `functions/dem.py`
  amostra Copernicus DEM GLO-30 COGs no bucket público `copernicus-dem-30m` (S3) via rasterio/vsicurl.
  Tiles: `Copernicus_DSM_COG_10_{S|N}{lat}_00_{W|E}{lon}_DEM.tif`, 1°×1°, bilinear, cache LRU de datasets.
- **Auth**: Google sign-in obrigatório. Function `sample_elevation` e regras do Firestore
  rejeitam anônimo/não-autenticado (`firebase.sign_in_provider != 'anonymous'`).
- **Estado**: `web/src/store.ts` (zustand). Sincronização mapa↔gráfico via `hoverKm` (distância ao longo do rio).
- **Import**: KML/GPX via `@tmcw/togeojson`; linha mais longa = rota; pontos "Embarque"/"Desembarque" = put-in/take-out.
- **Perfil**: resample 250 m (turf.along) → function → raw + tratado (fill + suavização + monotônico) em `geo.ts/processElevations`.
- **Rio por declividade**: toggle em Camadas (`slopeLayer`/`slopeScale` na store) → `geo.ts/slopeStretches`
  particiona a rota em trechos contíguos de `slopeWindowKm` km (mesma janela do gráfico; resto < metade
  funde no último) e `slopeFeatures` fatia a geometria original por trecho mantendo os vértices,
  com `band` 0–4. Escala absoluta fixa (0,5/1/2/5 m/km) ou relativa (frações 20–80% do máximo do rio).
- **Seleção de trecho**: brush lineX do ECharts → `selection` em km → destaque no mapa via `lineSliceAlong` + métricas recalculadas.

## Pendências conhecidas

- Function `sample_elevation` deployada em `us-central1` (runtime python312). Deploy local exige
  `PATH="$PWD/functions/venv/Scripts:$PATH" firebase deploy` no Windows (o CLI não ativa o venv no git-bash).
- Desabilitar o provider "Anonymous" no console Firebase (Authentication → Sign-in method).
  Docs salvos por uid anônimo antigo ficam órfãos — corrigir `ownerId` no console do Firestore.
- v0.2 (não implementado): roteamento BHO6 (`cotrecho`/`nutrjus`), GeoPackage nacional.
- KML de teste: `Tracados-Alto-Parnaiba.kml` (Riozinho→Parnaíba, ~118 km).
