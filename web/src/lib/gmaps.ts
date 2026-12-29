import distance from '@turf/distance';
import { point as tpoint } from '@turf/helpers';
import type { GeoPhoto, LonLat } from '../types';

const KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;
export const gmapsEnabled = !!KEY;
const API = 'https://places.googleapis.com/v1';
// 1 foto por lugar, até 3 por ponto de interesse — cada foto renderizada
// cobra um media call (free tier 1.000/mês, pausamos em 950).
const MAX_PHOTOS_PER_PLACE = 1;
const MAX_PHOTOS_PER_SEARCH = 3;
// Link de lugar específico: uma foto por marcador — cada mídia renderizada
// cobra um media call (free tier 1.000/mês, pausamos em 950).
const MAX_LINK_PHOTOS = 1;
const TEXT_SEARCH_RADIUS_M = 300;

interface PlacePhoto {
  name: string;
  authorAttributions?: { displayName?: string }[];
}

interface PlaceResult {
  id: string;
  displayName?: { text: string };
  location?: { latitude: number; longitude: number };
  googleMapsUri?: string;
  photos?: PlacePhoto[];
}

// O endpoint /media responde com redirect para a imagem — vai direto no <img>.
const mediaUrl = (photoName: string, w: number) =>
  `${API}/${photoName}/media?maxWidthPx=${w}&key=${KEY}`;

/** Fotos de lugares próximos ao ponto: Nearby Search (New) + Place Photos (New). */
export async function searchPlacesPhotos(center: LonLat, radiusM: number): Promise<GeoPhoto[]> {
  if (!KEY) return [];
  const res = await fetch(`${API}/places:searchNearby`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': KEY,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.location,places.photos,places.googleMapsUri',
    },
    body: JSON.stringify({
      maxResultCount: 20,
      rankPreference: 'DISTANCE',
      locationRestriction: {
        circle: {
          center: { latitude: center[1], longitude: center[0] },
          radius: Math.min(Math.round(radiusM), 10_000),
        },
      },
    }),
  });
  if (res.status === 400 || res.status === 403) {
    throw new Error('Places: chave, API ou billing inválido');
  }
  if (!res.ok) throw new Error(`Places ${res.status}`);
  const { places = [] } = (await res.json()) as { places?: PlaceResult[] };
  const from = tpoint(center);
  return places.flatMap(pl => {
    if (!pl.location) return [];
    const point: LonLat = [pl.location.longitude, pl.location.latitude];
    const dist = distance(from, tpoint(point), { units: 'meters' });
    return (pl.photos ?? []).slice(0, MAX_PHOTOS_PER_PLACE).map(ph => ({
      id: `g:${ph.name}`,
      source: 'places' as const,
      name: pl.displayName?.text ?? 'Google Maps',
      thumb: mediaUrl(ph.name, 480),
      url: mediaUrl(ph.name, 1600),
      page: pl.googleMapsUri
        ?? `https://www.google.com/maps/search/?api=1&query=${point[1]},${point[0]}`,
      point,
      dist,
      artist: ph.authorAttributions?.[0]?.displayName,
      license: '© Google Maps',
    }));
  }).sort((a, b) => a.dist - b.dist).slice(0, MAX_PHOTOS_PER_SEARCH);
}

/** Resultado da callable gmaps_resolve (shortlink do Maps expandido). */
export interface ResolvedLink {
  url: string;
  lat?: number;
  lng?: number;
  name?: string;
  placeId?: string;
}

const badKey = (res: Response) => {
  if (res.status === 400 || res.status === 403) {
    throw new Error('Places: chave, API ou billing inválido');
  }
  if (!res.ok) throw new Error(`Places ${res.status}`);
};

// fields=id,photos → SKU "Place Details Essentials (IDs Only)" — chamada grátis.
async function detailsPhotos(placeId: string): Promise<PlacePhoto[]> {
  const res = await fetch(`${API}/places/${placeId}`, {
    headers: { 'X-Goog-Api-Key': KEY!, 'X-Goog-FieldMask': 'id,photos' },
  });
  badKey(res);
  return ((await res.json()) as { photos?: PlacePhoto[] }).photos ?? [];
}

// Sem place_id (link com CID hex): Text Search por nome perto da coordenada (Pro).
async function textSearchPlace(name: string, center: LonLat): Promise<PlaceResult | null> {
  const res = await fetch(`${API}/places:searchText`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': KEY!,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.location,places.photos,places.googleMapsUri',
    },
    body: JSON.stringify({
      textQuery: name,
      maxResultCount: 1,
      locationBias: {
        circle: {
          center: { latitude: center[1], longitude: center[0] },
          radius: TEXT_SEARCH_RADIUS_M,
        },
      },
    }),
  });
  badKey(res);
  const { places = [] } = (await res.json()) as { places?: PlaceResult[] };
  return places[0] ?? null;
}

/** Fotos do lugar de um link do Maps resolvido por gmaps_resolve. */
export async function searchLinkPhotos(link: ResolvedLink, marker: LonLat): Promise<GeoPhoto[]> {
  if (!KEY) return [];
  let name = link.name;
  let page = link.url;
  let point: LonLat | undefined =
    link.lat != null && link.lng != null ? [link.lng, link.lat] : undefined;
  let photos: PlacePhoto[] = [];
  if (link.placeId) {
    photos = await detailsPhotos(link.placeId);
  } else if (name && point) {
    const place = await textSearchPlace(name, point);
    if (!place) return [];
    photos = place.photos ?? [];
    name = place.displayName?.text ?? name;
    page = place.googleMapsUri ?? page;
    if (place.location) point = [place.location.longitude, place.location.latitude];
  } else if (point) {
    // Pin solto sem lugar: cai na busca por proximidade (Nearby, Pro).
    return (await searchPlacesPhotos(point, 250)).map(p => ({ ...p, page }));
  }
  if (!point) return [];
  const from = tpoint(marker);
  const dist = distance(from, tpoint(point), { units: 'meters' });
  return photos.slice(0, MAX_LINK_PHOTOS).map(ph => ({
    id: `g:${ph.name}`,
    source: 'places' as const,
    name: name ?? 'Google Maps',
    thumb: mediaUrl(ph.name, 480),
    url: mediaUrl(ph.name, 1600),
    page,
    point: point!,
    dist,
    artist: ph.authorAttributions?.[0]?.displayName,
    license: '© Google Maps',
  }));
}
