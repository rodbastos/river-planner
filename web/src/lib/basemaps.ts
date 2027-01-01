import type { StyleSpecification } from 'maplibre-gl';

/**
 * Basemap provider abstraction.
 *
 * Analysis layers (route, markers, annotations) live in their own
 * sources/layers added on top of whatever the provider returns, so
 * switching providers never touches analysis state. Future providers
 * (MapTiler, Google Map Tiles) implement this same interface.
 */
export interface BasemapProvider {
  id: string;
  label: string;
  /** MapLibre style with only the basemap (no analysis layers). */
  style: () => StyleSpecification;
}

const ARCGIS_KEY = import.meta.env.VITE_ARCGIS_API_KEY ?? '';
const ESRI_MAX_ZOOM = 19;
// Glifos locais (public/fonts/Noto Sans Regular): rótulos funcionam offline
// e sem depender de CDN. Faixas baixadas: 0-255, 256-511 e 8192-8447 (latim +
// pontuação) — fora delas o MapLibre omite o glifo sem quebrar o mapa.
const GLYPHS = '/fonts/{fontstack}/{range}.pbf';

export async function esriCaptureDate(lng: number, lat: number, zoom: number, signal: AbortSignal) {
  // MapLibre uses 512px zoom levels; Esri uses 256px tiles and rounds raster zoom.
  const level = Math.min(ESRI_MAX_ZOOM, Math.round(zoom + 1));
  // World Imagery metadata layers: 9 at level 19 through 18 at level 10 and below.
  const layer = Math.min(18, 28 - level);
  const params = new URLSearchParams({
    geometry: `${lng},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326',
    outFields: 'SRC_DATE2', returnGeometry: 'false', f: 'json',
  });
  const url = `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/${layer}/query`;
  const response = await fetch(`${url}?${params}`, { signal });
  if (!response.ok) return null;
  const { features } = await response.json();
  const timestamp = features?.[0]?.attributes?.SRC_DATE2;
  if (typeof timestamp !== 'number' || timestamp <= 0) return null;
  const d = new Date(timestamp);
  return { iso: d.toISOString().slice(0, 10),
    label: d.toLocaleDateString('pt-BR', { timeZone: 'UTC' }) };
}

function esriStyle(): StyleSpecification {
  const layers: StyleSpecification['layers'] = [
    {
      id: 'rp-base-imagery',
      type: 'raster',
      source: 'rp-esri-imagery',
    },
  ];
  const sources: StyleSpecification['sources'] = {
    'rp-esri-imagery': {
      type: 'raster',
      tiles: [
        `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=${ARCGIS_KEY}`,
      ],
      tileSize: 256,
      maxzoom: ESRI_MAX_ZOOM,
      attribution:
        'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    },
  };
  return { version: 8, sources, layers, glyphs: GLYPHS };
}

const esriProvider: BasemapProvider = {
  id: 'esri',
  label: 'Esri World Imagery',
  style: esriStyle,
};

function rasterStyle(id: string, url: string, maxzoom: number, attribution: string): StyleSpecification {
  const source = `rp-${id}-tiles`;
  return {
    version: 8,
    sources: {
      [source]: {
        type: 'raster',
        tiles: [url],
        tileSize: 256,
        maxzoom,
        attribution,
      },
    },
    layers: [
      {
        id: `rp-base-${id}`,
        type: 'raster',
        source,
      },
    ],
    glyphs: GLYPHS,
  };
}

const osmProvider: BasemapProvider = {
  id: 'osm',
  label: 'OpenStreetMap',
  style: () => rasterStyle('osm', 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', 19, '© OpenStreetMap contributors'),
};

const topoProvider: BasemapProvider = {
  id: 'opentopo',
  label: 'OpenTopoMap',
  style: () => rasterStyle(
    'opentopo', 'https://a.tile.opentopomap.org/{z}/{x}/{y}.png', 17,
    'Dados: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM | ' +
    'Estilo: © <a href="https://opentopomap.org/">OpenTopoMap</a> ' +
    '(<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA</a>)',
  ),
};

/**
 * Mapa offline mínimo: fundo escuro + camadas de análise. A hidrografia do
 * corredor baixada entra pelo source geojson `hydro` (camadas `hydro`/
 * `hydro-labels` já existentes); glifos são locais, então os rótulos não
 * dependem de rede. Não oferece satélite — os tiles Esri/OSM não são
 * redistribuídos.
 */
function offlineStyle(): StyleSpecification {
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: {},
    layers: [{
      id: 'rp-offline-bg',
      type: 'background',
      paint: { 'background-color': '#0d2430' },
    }],
  };
}

export const offlineProvider: BasemapProvider = {
  id: 'offline',
  label: 'Ygara offline',
  style: offlineStyle,
};

const providers: Record<string, BasemapProvider> = { esri: esriProvider, osm: osmProvider, opentopo: topoProvider };

export function getProvider(id?: string): BasemapProvider {
  const key = id ?? import.meta.env.VITE_DEFAULT_MAP_PROVIDER ?? 'esri';
  return providers[key] ?? esriProvider;
}

export function listProviders(): BasemapProvider[] {
  return Object.values(providers);
}
