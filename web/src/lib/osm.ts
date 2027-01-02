import { straightKm } from './geo';
import type { LonLat } from '../types';

export type Bounds = [number, number, number, number];
export type Way = {
  id?: number;
  tags: { name?: string };
  nodes?: number[];
  geometry: ({ lon: number; lat: number } | null)[];
};
export interface Poi {
  name: string;
  kind: string;
  point: LonLat;
  dist: number;
}

type Row = [number, string, number, number, [number, number][]];
const root = '/osm/v1/';
const servers = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
// Rotação com memória: cada busca começa pelo último mirror que respondeu —
// um endpoint morto não custa o timeout de 8 s em toda chamada.
let nextServer = 0;
const tiles = new Map<string, Row[]>();
const maxAge = 7 * 24 * 60 * 60 * 1000;

// Caixas de busca ao longo do corredor da rota (~1,1 km de margem, no máx.
// ~22 km de largura) — melhor que a bbox inteira em rotas longas e sinuosas.
export function corridorBoxes(coords: LonLat[]): Bounds[] {
  const around = ([x, y]: LonLat): Bounds => [x - 0.01, y - 0.01, x + 0.01, y + 0.01];
  const extend = ([w, s, e, n]: Bounds, [x, y, u, v]: Bounds): Bounds =>
    [Math.min(w, x), Math.min(s, y), Math.max(e, u), Math.max(n, v)];
  const boxes: Bounds[] = [];
  let current = around(coords[0]);
  for (let i = 1; i < coords.length; i++) {
    const point = around(coords[i]);
    const next = extend(current, point);
    if (next[2] - next[0] > 0.2 || next[3] - next[1] > 0.2) {
      boxes.push(current);
      current = extend(around(coords[i - 1]), point);
    } else current = next;
  }
  boxes.push(current);
  return boxes;
}

async function readTile(hash: string, signal: AbortSignal) {
  const hit = tiles.get(hash);
  if (hit) return hit;
  const response = await fetch(`${root}${hash}.bin`, { signal, cache: 'force-cache' });
  if (!response.ok || !response.body) throw new Error('Tile OSM indisponível');
  const text = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).text();
  const rows: Row[] = text.trim().split('\n').map(row => JSON.parse(row));
  if (tiles.size >= 6) tiles.delete(tiles.keys().next().value!);
  tiles.set(hash, rows);
  return rows;
}

async function localWays(boxes: Bounds[], signal: AbortSignal) {
  const res = await fetch(`${root}index.json`, { signal });
  if (!res.ok) throw new Error('Índice OSM indisponível');
  const { tiles: index } = await res.json() as { tiles: Record<string, string> };
  const hashes = new Set<string>();
  for (const [w, s, e, n] of boxes) {
    for (let x = Math.floor(w); x <= Math.floor(e); x++) {
      for (let y = Math.floor(s); y <= Math.floor(n); y++) {
        const hash = index[`${x}_${y}`];
        if (hash) hashes.add(hash);
      }
    }
  }
  if (!hashes.size) throw new Error('Área sem tiles OSM');
  const ways = new Map<number, Way>();
  for (const hash of hashes) {
    for (const [id, name, first, last, xy] of await readTile(hash, signal)) {
      if (ways.has(id) || !xy.some(([x, y]) => boxes.some(([w, s, e, n]) =>
        x >= w * 1e7 && x <= e * 1e7 && y >= s * 1e7 && y <= n * 1e7))) continue;
      const nodes = [first];
      nodes[xy.length - 1] = last;
      ways.set(id, { tags: { name }, nodes, geometry: xy.map(([x, y]) => ({ lon: x / 1e7, lat: y / 1e7 })) });
    }
  }
  return [...ways.values()];
}

async function timed<T>(signal: AbortSignal, ms: number, run: (s: AbortSignal) => Promise<T>) {
  signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, ms);
  try { return await run(controller.signal); }
  finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

async function overpass(query: string, signal: AbortSignal, refresh = false): Promise<unknown[]> {
  const params = new URLSearchParams({ data: query });
  const key = `${servers[0]}?${params}`;
  let cache: Cache | undefined;
  try {
    cache = await caches.open('river-planner-osm-v1');
    const hit = !refresh && await cache.match(key);
    if (hit && Date.now() - Number(hit.headers.get('cached-at')) < maxAge) return await hit.json();
  } catch { /* Private browsing can disable Cache Storage. */ }
  for (let i = 0; i < servers.length; i++) {
    const idx = (nextServer + i) % servers.length;
    const url = servers[idx];
    try {
      const result = await timed(signal, 8000, async signal => {
        const res = params.toString().length < 6000
          ? await fetch(`${url}?${params}`, { signal })
          : await fetch(url, { method: 'POST', body: params, signal });
        if (!res.ok) throw new Error();
        return res.json();
      });
      if (!Array.isArray(result.elements) || result.remark) continue;
      nextServer = idx;
      if (cache && result.elements.length) {
        try {
          const keys = await cache.keys();
          if (keys.length >= 20) await cache.delete(keys[0]);
          await cache.put(key, Response.json(result.elements, { headers: { 'cached-at': String(Date.now()) } }));
        } catch { /* Quota errors must not discard a successful response. */ }
      }
      return result.elements;
    } catch { signal.throwIfAborted(); }
  }
  throw new Error('OpenStreetMap indisponível. Tente novamente mais tarde.');
}

const box = ([w, s, e, n]: Bounds) => `${s},${w},${n},${e}`;

export async function onlineWays(boxes: Bounds[], signal: AbortSignal, refresh = false): Promise<Way[]> {
  const ways = boxes.map(b => `way[waterway~"^(river|stream)$"][name](${box(b)});`).join('');
  return await overpass(`[out:json][timeout:15];(${ways});out geom;`, signal, refresh) as Way[];
}

export async function onlineBridges(boxes: Bounds[], signal: AbortSignal): Promise<Way[]> {
  const ways = boxes.map(b => `way["bridge"](${box(b)});`).join('');
  return await overpass(`[out:json][timeout:20];(${ways});out geom;`, signal) as Way[];
}

const KIND_TAGS = ['amenity', 'tourism', 'leisure', 'natural', 'waterway',
  'man_made', 'historic', 'place', 'shop', 'building', 'highway', 'railway', 'aeroway'];

export async function nearbyNamed(center: LonLat, radiusM: number, signal: AbortSignal): Promise<Poi[]> {
  const elements = await overpass(
    `[out:json][timeout:15];nwr["name"](around:${radiusM},${center[1]},${center[0]});out center;`,
    signal) as {
      lat?: number; lon?: number; center?: { lat: number; lon: number };
      tags?: Record<string, string>;
    }[];
  const seen = new Set<string>();
  return elements.flatMap(e => {
    const name = e.tags?.name?.trim();
    const lon = e.lon ?? e.center?.lon, lat = e.lat ?? e.center?.lat;
    if (!name || lat == null || lon == null || seen.has(name)) return [];
    seen.add(name);
    const kind = KIND_TAGS.map(k => e.tags![k]).find(v => v) ?? '';
    const point: LonLat = [lon, lat];
    return [{ name, kind, point, dist: straightKm(center, point) * 1000 }];
  }).sort((a, b) => a.dist - b.dist).slice(0, 8);
}

export async function nationalWays(boxes: Bounds[], signal: AbortSignal) {
  try {
    const ways = await timed(signal, 8000, child => localWays(boxes, child));
    if (ways.length) return ways;
  } catch {
    signal.throwIfAborted();
  }
  return null;
}
