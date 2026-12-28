import distance from '@turf/distance';
import { point as tpoint } from '@turf/helpers';
import type { GeoPhoto, LonLat } from '../types';

const API = 'https://api.inaturalist.org/v1';
// Mesmo limite do seletor do painel (Commons geosearch).
export const MAX_RADIUS_M = 10_000;

interface InatPhoto {
  id: number;
  url?: string;
  license_code?: string;
}

interface InatObs {
  id: number;
  uri?: string;
  geojson?: { coordinates?: [number, number] };
  observed_on?: string;
  species_guess?: string;
  license_code?: string;
  taxon?: { name?: string; preferred_common_name?: string };
  user?: { login?: string; name?: string };
  photos?: InatPhoto[];
}

// 'cc-by-nc' → 'CC BY-NC', 'cc0' → 'CC0'.
const cc = (code?: string) => code
  ? code === 'cc0' ? 'CC0' : `CC ${code.slice(3).toUpperCase()}`
  : undefined;

// A API serve sempre ".../square.jpg"; outros tamanhos trocam o segmento
// (small 240, medium 500, large 1024, original).
const size = (url: string, s: string) => url.replace('/square.', `/${s}.`);

/** Observações com foto do iNaturalist num raio (km na API) ao redor do ponto. */
export async function searchInatPhotos(center: LonLat, radiusM: number, limit = 200) {
  const params = new URLSearchParams({
    lat: String(center[1]), lng: String(center[0]),
    radius: String(Math.min(radiusM, MAX_RADIUS_M) / 1000),
    photos: 'true', geo: 'true',
    per_page: String(limit),
    // order_by=votes prioriza as observações mais curtidas quando estoura o limite.
    order_by: 'votes', order: 'desc',
    locale: 'pt-BR',
  });
  const res = await fetch(`${API}/observations?${params}`);
  if (!res.ok) throw new Error(`iNaturalist ${res.status}`);
  const { results = [] } = (await res.json()) as { results?: InatObs[] };
  const from = tpoint(center);
  return results.flatMap(o => {
    const ph = o.photos?.[0];
    const c = o.geojson?.coordinates;
    if (!ph?.url || !c) return [];
    const point: LonLat = [c[0], c[1]];
    return [{
      id: `inat:${o.id}`,
      source: 'inat' as const,
      name: o.taxon?.preferred_common_name ?? o.taxon?.name
        ?? o.species_guess ?? 'Observação iNaturalist',
      thumb: size(ph.url, 'medium'),
      url: size(ph.url, 'large'),
      page: o.uri ?? `https://www.inaturalist.org/observations/${o.id}`,
      point,
      dist: distance(from, tpoint(point), { units: 'meters' }),
      date: o.observed_on ?? undefined,
      artist: o.user?.name || o.user?.login,
      license: cc(ph.license_code ?? o.license_code),
    }];
  }).sort((a, b) => a.dist - b.dist) as GeoPhoto[];
}
