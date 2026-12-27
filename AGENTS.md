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
  Camadas de análise ficam em sources próprios (`route`, `selection`, `points`, `hoverpt`, `kmmarks`) —
  troca de basemap não toca nelas (`styledata` re-adiciona).
- **Elevação**: function callable `sample_elevation` (auth obrigatória) → `functions/dem.py`
  amostra Copernicus DEM GLO-30 COGs no bucket público `copernicus-dem-30m` (S3) via rasterio/vsicurl.
  Tiles: `Copernicus_DSM_COG_10_{S|N}{lat}_00_{W|E}{lon}_DEM.tif`, 1°×1°, bilinear, cache LRU de datasets.
- **Auth**: sign-in anônimo automático no boot (necessário para a function); Google sign-in opcional.
- **Estado**: `web/src/store.ts` (zustand). Sincronização mapa↔gráfico via `hoverKm` (distância ao longo do rio).
- **Import**: KML/GPX via `@tmcw/togeojson`; linha mais longa = rota; pontos "Embarque"/"Desembarque" = put-in/take-out.
- **Perfil**: resample 250 m (turf.along) → function → raw + tratado (fill + suavização + monotônico) em `geo.ts/processElevations`.
- **Seleção de trecho**: brush lineX do ECharts → `selection` em km → destaque no mapa via `lineSliceAlong` + métricas recalculadas.

## Pendências conhecidas

- Function `sample_elevation` deployada em `us-central1` (runtime python312). Deploy local exige
  `PATH="$PWD/functions/venv/Scripts:$PATH" firebase deploy` no Windows (o CLI não ativa o venv no git-bash).
- Auth anônimo precisa estar habilitado no console Firebase (senão `sample_elevation` retorna UNAUTHENTICATED).
- v0.2 (não implementado): roteamento BHO6 (`cotrecho`/`nutrjus`), GeoPackage nacional.
- KML de teste: `Tracados-Alto-Parnaiba.kml` (Riozinho→Parnaíba, ~118 km).
