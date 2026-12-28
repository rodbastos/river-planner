import distance from '@turf/distance';
import { point as tpoint } from '@turf/helpers';
import type { GeoPhoto, LonLat } from '../types';

const API = 'https://commons.wikimedia.org/w/api.php';
const THUMB_WIDTH = 480;
// Limite do geosearch na API do MediaWiki.
export const MAX_RADIUS_M = 10_000;

/** Reescreve a miniatura do Commons para outra largura ("…/480px-Nome.jpg"). */
export function thumbAt(thumb: string, width: number) {
  return thumb.replace(/\/\d+px-/, `/${width}px-`);
}

const strip = (html?: string) => html
  ? new DOMParser().parseFromString(html, 'text/html').body.textContent
      ?.replace(/\s+/g, ' ').trim() || undefined
  : undefined;

interface ExtMeta {
  Artist?: { value: string };
  LicenseShortName?: { value: string };
  DateTimeOriginal?: { value: string };
  DateTime?: { value: string };
}

// EXIF pode vir "2015:08:22" ou só o ano — normaliza para 'YYYY-MM-DD' quando der.
function photoDate(meta?: ExtMeta) {
  const raw = strip(meta?.DateTimeOriginal?.value) ?? strip(meta?.DateTime?.value);
  const m = raw?.match(/(\d{4})[-:](\d{2})[-:](\d{2})/) ?? raw?.match(/\b(\d{4})\b/);
  return m ? (m[2] ? `${m[1]}-${m[2]}-${m[3]}` : m[1]) : undefined;
}

interface CommonsPage {
  pageid: number;
  title: string;
  coordinates?: { lat: number; lon: number }[];
  imageinfo?: {
    url: string;
    thumburl?: string;
    descriptionurl: string;
    mime?: string;
    extmetadata?: ExtMeta;
  }[];
}

/** Fotos georreferenciadas do Wikimedia Commons num raio ao redor do ponto. */
export async function searchCommonsImages(center: LonLat, radiusM: number, limit = 50) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', origin: '*',
    generator: 'geosearch',
    ggscoord: `${center[1]}|${center[0]}`,
    ggsradius: String(Math.min(Math.round(radiusM), MAX_RADIUS_M)),
    ggslimit: String(limit),
    ggsnamespace: '6',
    prop: 'coordinates|imageinfo',
    colimit: '50',
    iiprop: 'url|mime|extmetadata',
    iiurlwidth: String(THUMB_WIDTH),
  });
  const res = await fetch(`${API}?${params}`);
  if (!res.ok) throw new Error(`Commons ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error.info ?? 'Commons API error');
  const from = tpoint(center);
  return ((data.query?.pages ?? []) as CommonsPage[]).flatMap(p => {
    const ii = p.imageinfo?.[0];
    const c = p.coordinates?.[0];
    if (!ii?.mime?.startsWith('image/') || !c) return [];
    // "File:ISS042-E-…" = fotos da Estação Espacial, não do lugar.
    if (/^File:ISS\d{3}/i.test(p.title)) return [];
    return [{
      id: `commons:${p.pageid}`,
      source: 'commons' as const,
      name: p.title.replace(/^File:/, '').replace(/\.[^.]+$/, '').replace(/_/g, ' '),
      thumb: ii.thumburl ?? ii.url,
      url: ii.url,
      page: ii.descriptionurl,
      point: [c.lon, c.lat] as LonLat,
      dist: distance(from, tpoint([c.lon, c.lat]), { units: 'meters' }),
      date: photoDate(ii.extmetadata),
      artist: strip(ii.extmetadata?.Artist?.value),
      license: strip(ii.extmetadata?.LicenseShortName?.value),
    }];
  }).sort((a, b) => a.dist - b.dist) as GeoPhoto[];
}
