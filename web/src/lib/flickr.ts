import distance from '@turf/distance';
import { point as tpoint } from '@turf/helpers';
import type { GeoPhoto, LonLat } from '../types';

const KEY = import.meta.env.VITE_FLICKR_API_KEY as string | undefined;
export const flickrEnabled = !!KEY;
const API = 'https://api.flickr.com/services/rest/';
// flickr.photos.search: radius em km, máx. 32.
const MAX_RADIUS_KM = 32;

// flickr.photos.licenses — ids fixos da API.
const LICENSES: Record<string, string> = {
  '0': 'Todos os direitos reservados',
  '1': 'CC BY-NC-SA 2.0', '2': 'CC BY-NC 2.0', '3': 'CC BY-NC-ND 2.0',
  '4': 'CC BY 2.0', '5': 'CC BY-SA 2.0', '6': 'CC BY-ND 2.0',
  '7': 'Sem restrições conhecidas', '8': 'Obra do gov. dos EUA',
  '9': 'CC0 1.0', '10': 'PDM 1.0',
};

interface FlickrPhoto {
  id: string;
  owner: string;
  pathalias?: string | null;
  title?: string;
  // A API devolve latitude/longitude como strings.
  latitude?: number | string;
  longitude?: number | string;
  datetaken?: string;
  ownername?: string;
  license?: string;
  url_m?: string;
  url_z?: string;
  url_l?: string;
}

/** Fotos georreferenciadas do Flickr num raio ao redor do ponto (photos.search). */
export async function searchFlickrPhotos(center: LonLat, radiusM: number, limit = 250) {
  if (!KEY) return [] as GeoPhoto[];
  const params = new URLSearchParams({
    method: 'flickr.photos.search', api_key: KEY,
    format: 'json', nojsoncallback: '1',
    lat: String(center[1]), lon: String(center[0]),
    radius: String(Math.min(radiusM / 1000, MAX_RADIUS_KM)),
    radius_units: 'km', has_geo: '1', content_type: '1', media: 'photos',
    safe_search: '1', sort: 'interestingness-desc',
    per_page: String(limit),
    extras: 'url_m,url_z,url_l,geo,date_taken,owner_name,license,path_alias',
  });
  const res = await fetch(`${API}?${params}`);
  if (!res.ok) throw new Error(`Flickr ${res.status}`);
  const data = await res.json() as {
    stat: string; code?: number; message?: string;
    photos?: { photo?: FlickrPhoto[] };
  };
  // Erros da API chegam com HTTP 200: {"stat":"fail","code":100,...}.
  if (data.stat === 'fail') {
    throw new Error(data.code === 100 || data.code === 96 || data.code === 97
      ? 'Flickr: chave inválida' : `Flickr ${data.code}: ${data.message}`);
  }
  const from = tpoint(center);
  return (data.photos?.photo ?? []).flatMap(p => {
    const lat = Number(p.latitude), lon = Number(p.longitude);
    const thumb = p.url_z ?? p.url_m;
    if (!thumb || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    const point: LonLat = [lon, lat];
    return [{
      id: `flickr:${p.id}`,
      source: 'flickr' as const,
      name: p.title?.trim() || 'Flickr',
      thumb,
      url: p.url_l ?? thumb,
      page: `https://www.flickr.com/photos/${p.pathalias || p.owner}/${p.id}/`,
      point,
      dist: distance(from, tpoint(point), { units: 'meters' }),
      // 'YYYY-MM-DD HH:MM:SS' → 'YYYY-MM-DD'.
      date: p.datetaken?.slice(0, 10),
      artist: p.ownername,
      license: LICENSES[p.license ?? ''],
    }];
  }).sort((a, b) => a.dist - b.dist) as GeoPhoto[];
}
