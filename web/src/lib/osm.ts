export type Bounds = [number, number, number, number];
export type Way = {
  tags: { name: string };
  nodes?: number[];
  geometry: ({ lon: number; lat: number } | null)[];
};

type Row = [number, string, number, number, [number, number][]];
const root = '/osm/v1/';
const servers = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const tiles = new Map<string, Row[]>();
const maxAge = 7 * 24 * 60 * 60 * 1000;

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

export async function onlineWays(boxes: Bounds[], signal: AbortSignal, refresh = false): Promise<Way[]> {
  const box = ([w, s, e, n]: Bounds) => `${s},${w},${n},${e}`;
  const ways = boxes.map(b => `way[waterway~"^(river|stream)$"][name](${box(b)});`).join('');
  const params = new URLSearchParams({ data: `[out:json][timeout:15];(${ways});out geom;` });
  const key = `${servers[0]}?${params}`;
  let cache: Cache | undefined;
  try {
    cache = await caches.open('river-planner-osm-v1');
    const hit = !refresh && await cache.match(key);
    if (hit && Date.now() - Number(hit.headers.get('cached-at')) < maxAge) return await hit.json();
  } catch { /* Private browsing can disable Cache Storage. */ }
  for (const url of servers) {
    try {
      const result = await timed(signal, 8000, async signal => {
        const res = params.toString().length < 6000
          ? await fetch(`${url}?${params}`, { signal })
          : await fetch(url, { method: 'POST', body: params, signal });
        if (!res.ok) throw new Error();
        return res.json();
      });
      if (!Array.isArray(result.elements) || result.remark) continue;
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

export async function nationalWays(boxes: Bounds[], signal: AbortSignal) {
  try {
    const ways = await timed(signal, 8000, child => localWays(boxes, child));
    if (ways.length) return ways;
  } catch {
    signal.throwIfAborted();
  }
  return null;
}
