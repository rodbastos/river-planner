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
  style: (opts: { labels: boolean }) => StyleSpecification;
}

const ARCGIS_KEY = import.meta.env.VITE_ARCGIS_API_KEY ?? '';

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
      maxzoom: 19,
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
  style: (opts) => esriStyle(opts.labels),
};

const providers: Record<string, BasemapProvider> = { esri: esriProvider };

export function getProvider(id?: string): BasemapProvider {
  const key = id ?? import.meta.env.VITE_DEFAULT_MAP_PROVIDER ?? 'esri';
  return providers[key] ?? esriProvider;
}

export function listProviders(): BasemapProvider[] {
  return Object.values(providers);
}
