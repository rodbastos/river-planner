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
  /** Whether the provider supports toggling a separate labels layer. */
  hasLabels?: boolean;
  /** MapLibre style with only the basemap (no analysis layers). */
  style: (opts: { labels: boolean }) => StyleSpecification;
}

const ARCGIS_KEY = import.meta.env.VITE_ARCGIS_API_KEY ?? '';
const ESRI_MAX_ZOOM = 19;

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
  return new Date(timestamp).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
}

function esriStyle(labels: boolean): StyleSpecification {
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
  if (labels) {
    sources['rp-esri-labels'] = {
      type: 'raster',
      tiles: [
        `https://ibasemaps-api.arcgis.com/arcgis/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}?token=${ARCGIS_KEY}`,
      ],
      tileSize: 256,
      maxzoom: 19,
      attribution: 'Esri',
    };
    layers.push({
      id: 'rp-base-labels',
      type: 'raster',
      source: 'rp-esri-labels',
    });
  }
  return { version: 8, sources, layers, glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf' };
}

const esriProvider: BasemapProvider = {
  id: 'esri',
  label: 'Esri World Imagery',
  hasLabels: true,
  style: (opts) => esriStyle(opts.labels),
};

function osmStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {
      'rp-osm-tiles': {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        maxzoom: 19,
        attribution: '© OpenStreetMap contributors',
      },
    },
    layers: [
      {
        id: 'rp-base-osm',
        type: 'raster',
        source: 'rp-osm-tiles',
      },
    ],
    glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
  };
}

const osmProvider: BasemapProvider = {
  id: 'osm',
  label: 'OpenStreetMap',
  style: () => osmStyle(),
};

const providers: Record<string, BasemapProvider> = { esri: esriProvider, osm: osmProvider };

export function getProvider(id?: string): BasemapProvider {
  const key = id ?? import.meta.env.VITE_DEFAULT_MAP_PROVIDER ?? 'esri';
  return providers[key] ?? esriProvider;
}

export function listProviders(): BasemapProvider[] {
  return Object.values(providers);
}
