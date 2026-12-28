import { Geodesic } from 'geographiclib-geodesic';
import type { Candidate, Choice, HydroInfo, Overlay, View } from './hydro';
import type { LonLat } from '../types';

const base = '/bho6/v1/';
const decoder = new TextDecoder();
const ellipsoid = new Geodesic.Geodesic(6378137, 1 / 298.257222101);
const cache = new Map<string, Promise<Tile>>();
let manifest: Promise<Record<string, number>> | undefined;

async function get(path: string) {
  const res = await fetch(base + path);
  if (!res.ok || res.headers.get('content-type')?.includes('text/html')) throw new Error('BHO6 indisponível. Verifique a conexão.');
  return res;
}

function index() {
  return manifest ??= get('index.json').then(r => r.json()).catch(e => { manifest = undefined; throw e; });
}

// Keep only offsets in memory. A detailed tile can contain tens of thousands of reaches.
class Tile {
  offsets = new Map<number, number>();
  constructor(readonly data: DataView) {
    for (let i = 0; i < data.byteLength;) {
      this.offsets.set(data.getUint32(i, true), i);
      i += 18 + data.getUint16(i + 16, true) + 8 * data.getUint32(i + 12, true);
    }
  }

  reach(code: number) {
    const i = this.offsets.get(code);
    if (i == null) throw new Error('Conexão ausente na BHO6. Confira os pontos.');
    const d = this.data;
    const next = d.getUint32(i + 4, true), area = d.getFloat32(i + 8, true);
    const count = d.getUint32(i + 12, true), size = d.getUint16(i + 16, true);
    const name = decoder.decode(new Uint8Array(d.buffer, i + 18, size)) || 'Sem nome';
    const line: LonLat[] = [];
    let x = 0, y = 0, offset = i + 18 + size;
    for (let j = 0; j < count; j++, offset += 8) {
      x += d.getInt32(offset, true);
      y += d.getInt32(offset + 4, true);
      line.push([x / 1e7, y / 1e7]);
    }
    return { code, next, area, name, line };
  }
}

async function tile(key: string): Promise<Tile> {
  if (!(await index())[key]) return new Tile(new DataView(new ArrayBuffer(0)));
  let job = cache.get(key);
  cache.delete(key);
  if (!job) {
    job = get(key + '.bin').then(async res => {
      const body = res.body!.pipeThrough(new DecompressionStream('gzip'));
      return new Tile(new DataView(await new Response(body).arrayBuffer()));
    }).catch(e => { cache.delete(key); throw e; });
  }
  cache.set(key, job);
  if (cache.size > 6) cache.delete(cache.keys().next().value!);
  return job;
}

const cell = ([x, y]: LonLat) => `0.5_${Math.floor(x * 2)}_${Math.floor(y * 2)}`;

export async function snap([x, y]: LonLat): Promise<Candidate[]> {
  const data = await tile(cell([x, y]));
  const matches: Candidate[] = [];
  // Local east/north scale on GRS80; measure the final distance on the ellipsoid.
  const lat = y * Math.PI / 180;
  const w = Math.sqrt(1 - 0.00669438 * Math.sin(lat) ** 2);
  const sx = 111319.49 * Math.cos(lat) / w, sy = 110574.28 / w ** 3;
  for (const code of data.offsets.keys()) {
    const { line, name, area } = data.reach(code);
    let best = 301, position = 0;
    let point: LonLat | null = null;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = line[i - 1], [c, d] = line[i];
      const dx = (c - a) * sx, dy = (d - b) * sy;
      const u = (x - a) * sx, v = (y - b) * sy;
      const t = Math.max(0, Math.min(1, (u * dx + v * dy) / (dx * dx + dy * dy || 1)));
      const dist = Math.hypot(u - dx * t, v - dy * t);
      if (dist < best) {
        best = dist;
        position = i - 1 + t;
        point = [a + (c - a) * t, b + (d - b) * t];
      }
    }
    if (point) {
      const meters = ellipsoid.Inverse(y, x, point[1], point[0]).s12!;
      if (meters <= 300) matches.push({ code, area, name, point, meters, position, line });
    }
  }
  return matches.sort((a, b) => a.meters - b.meters);
}

type Part = { name: string; line: LonLat[] };

function branch(origin: Candidate) {
  const parts: Part[] = [];
  const visited = new Map([[origin.code, 0]]);
  const cells = new Set<string>();
  let data: Tile | undefined;
  let vertices = 0;
  const path = { parts, visited, code: origin.code, area: origin.area, advance };
  async function advance() {
    const previous = parts[parts.length - 1]?.line;
    const from = previous ? previous[previous.length - 1] : origin.point;
    if (!data?.offsets.has(path.code)) {
      const key = cell(from);
      cells.add(key);
      if (cells.size > 20) throw new Error('Rota de expedição muito longa. Confira os pontos ou divida a viagem.');
      data = await tile(key);
    }
    const { name, next, line, area } = data.reach(path.code);
    if (previous && (from[0] !== line[0][0] || from[1] !== line[0][1])) {
      throw new Error('Geometria descontínua na BHO6. Não foi possível ligar os trechos.');
    }
    if (!previous) line.splice(0, Math.floor(origin.position) + 1, origin.point);
    vertices += line.length;
    if (vertices > 100000 + parts.length) throw new Error('Rota de expedição muito longa. Divida a viagem.');
    if (visited.has(next)) throw new Error('Ciclo na rede BHO6.');
    parts.push({ name, line });
    if (next) visited.set(next, parts.length);
    path.code = next;
    path.area = area;
  }
  return path;
}

export async function trace([start, end]: Choice) {
  const a = branch(start), b = branch(end);
  let common = start.code === end.code ? start.code : 0;
  // Follow both downstream chains. Drainage area only prioritizes the search;
  // a shared reach ID, never proximity or a matching name, proves connectivity.
  while (!common) {
    if (!a.code && !b.code) throw new Error('Os rios não têm uma conexão na rede BHO6. Confira os pontos.');
    const [current, other] = !b.code || (a.code && a.area <= b.area) ? [a, b] : [b, a];
    await current.advance();
    if (other.visited.has(current.code)) common = current.code;
  }
  const down = a.parts.slice(0, a.visited.get(common));
  const up = b.parts.slice(0, b.visited.get(common));
  // A point inside the shared reach needs only the interval between the two entries.
  const from = start.code === common ? start.position : 0;
  const to = end.code === common ? end.position : 0;
  if (from !== to) {
    const hi = from < to ? end : start;
    const lo = Math.min(from, to);
    const line = hi.line.slice(Math.floor(lo) + 1, Math.ceil(hi.position));
    line.unshift(lo === 0 ? hi.line[0] : from < to ? start.point : end.point);
    line.push(hi.point);
    (from < to ? down : up).push({ name: hi.name, line });
  }

  const coords: LonLat[] = [];
  const rivers: HydroInfo['rivers'] = [];
  let total = 0;
  function append({ name, line }: Part, upstream: boolean) {
    const last = coords[coords.length - 1];
    if (last && (last[0] !== line[0][0] || last[1] !== line[0][1])) {
      throw new Error('Geometria descontínua na BHO6. Não foi possível ligar os trechos.');
    }
    let km = 0;
    for (const point of line) {
      const prev = coords[coords.length - 1];
      if (prev && prev[0] === point[0] && prev[1] === point[1]) continue;
      if (prev) km += ellipsoid.Inverse(prev[1], prev[0], point[1], point[0]).s12! / 1000;
      coords.push(point);
    }
    if (km) {
      const prev = rivers[rivers.length - 1];
      if (prev?.name !== name || prev.upstream !== upstream) rivers.push({ name, km: 0, upstream });
      rivers[rivers.length - 1].km += km;
      total += km;
    }
    if (coords.length > 100000) throw new Error('Rota de expedição muito longa. Divida a viagem.');
  }
  for (const part of down) append(part, false);
  const turn = total;
  for (const part of up.reverse()) append({ ...part, line: part.line.reverse() }, true);
  // The reach just below a confluence often inherits the tributary's name in the
  // BHO6 (e.g. a few metres of "Córrego X" in the middle of "Rio Y"). Fold these
  // stubs into the surrounding stretch.
  for (let i = 1; i < rivers.length - 1;) {
    const prev = rivers[i - 1], river = rivers[i], next = rivers[i + 1];
    if (river.km < 0.1 && prev.name === next.name &&
        river.upstream === prev.upstream && river.upstream === next.upstream) {
      prev.km += river.km + next.km;
      rivers.splice(i, 2);
    } else i++;
  }
  if (!rivers.length) throw new Error('Os dois pontos coincidem.');
  const info: HydroInfo = { reaches: down.length + up.length, rivers, areas: [start.area, end.area] };
  if (total > turn) info.upstreamFromKm = turn;
  return { coords, info };
}

let generation = 0;
export async function view({ bounds: [w, s, e, n], zoom, labelsOnly }: View): Promise<Overlay> {
  const id = ++generation;
  const step = zoom >= 11 ? 0.5 : zoom >= 8 ? 2 : 10;
  const result: Overlay = { named: [], unnamed: [[], [], []] };
  const seen = new Set<number>();
  for (let x = Math.floor(Math.max(-82, w) / step); x <= Math.floor(Math.min(-34, e) / step); x++) {
    for (let y = Math.floor(Math.max(-54, s) / step); y <= Math.floor(Math.min(13, n) / step); y++) {
      if (id !== generation) return result;
      const data = await tile(`${step}_${x}_${y}`);
      for (const [code, offset] of data.offsets) {
        // Skip decoding unnamed geometries when only labels are visible.
        if (labelsOnly && !data.data.getUint16(offset + 16, true)) continue;
        if (seen.has(code)) continue;
        seen.add(code);
        const { line, area, name } = data.reach(code);
        if (line.some(([a,b], i) => {
          const [c,d] = line[i-1] ?? line[i];
          return Math.max(a,c) >= w && Math.min(a,c) <= e && Math.max(b,d) >= s && Math.min(b,d) <= n;
        })) {
          const rank = area >= 25000 ? 2 : area >= 250 ? 1 : 0;
          if (name === 'Sem nome') result.unnamed[rank].push(line);
          else result.named.push({ name, line, rank });
        }
      }
    }
  }
  return result;
}
