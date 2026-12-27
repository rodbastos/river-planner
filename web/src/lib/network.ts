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

export async function trace([start, end]: Choice) {
  const coords: LonLat[] = [];
  const rivers: HydroInfo['rivers'] = [];
  const seen = new Set<number>();
  const cells = new Set<string>();
  let code = start.code;
  let data = await tile(cell(start.point));
  const disconnected = 'Take-out não alcançável a jusante. Confira os afluentes e a ordem dos pontos.';
  while (true) {
    if (!code) throw new Error(disconnected);
    if (seen.has(code)) throw new Error('Ciclo na rede BHO6.');
    seen.add(code);
    const from = coords[coords.length - 1];
    if (!data.offsets.has(code)) {
      const key = cell(from);
      cells.add(key);
      if (cells.size > 20) throw new Error('Rota de expedição muito longa. Confira os pontos ou divida a viagem.');
      data = await tile(key);
    }
    const { name, next, line } = data.reach(code);
    if (from && (from[0] !== line[0][0] || from[1] !== line[0][1])) {
      throw new Error('Geometria descontínua na BHO6. Não foi possível ligar os trechos.');
    }
    const first = code === start.code, last = code === end.code;
    if (first && last && end.position <= start.position) throw new Error(disconnected);
    const part = line.slice(first ? Math.floor(start.position) + 1 : 0, last ? Math.ceil(end.position) : undefined);
    if (first) part.unshift(start.point);
    if (last) part.push(end.point);
    let km = 0;
    for (const point of part) {
      const prev = coords[coords.length - 1];
      if (prev && prev[0] === point[0] && prev[1] === point[1]) continue;
      if (prev) km += ellipsoid.Inverse(prev[1], prev[0], point[1], point[0]).s12! / 1000;
      coords.push(point);
    }
    if (km) {
      if (rivers[rivers.length - 1]?.name !== name) rivers.push({ name, km: 0 });
      rivers[rivers.length - 1].km += km;
    }
    if (coords.length > 100000) throw new Error('Rota de expedição muito longa. Divida a viagem.');
    if (last) break;
    code = next;
  }
  if (!rivers.length) throw new Error('Os dois pontos coincidem.');
  const info: HydroInfo = { reaches: seen.size, rivers, areas: [start.area, end.area] };
  return { coords, info };
}

let generation = 0;
export async function view({ bounds: [w, s, e, n], zoom }: View): Promise<Overlay> {
  const id = ++generation;
  const step = zoom >= 11 ? 0.5 : zoom >= 8 ? 2 : 10;
  const result: Overlay = [[], [], []];
  const seen = new Set<number>();
  for (let x = Math.floor(Math.max(-82, w) / step); x <= Math.floor(Math.min(-34, e) / step); x++) {
    for (let y = Math.floor(Math.max(-54, s) / step); y <= Math.floor(Math.min(13, n) / step); y++) {
      if (id !== generation) return result;
      const data = await tile(`${step}_${x}_${y}`);
      for (const code of data.offsets.keys()) {
        if (seen.has(code)) continue;
        seen.add(code);
        const { line, area } = data.reach(code);
        if (line.some(([a,b], i) => {
          const [c,d] = line[i-1] ?? line[i];
          return Math.max(a,c) >= w && Math.min(a,c) <= e && Math.max(b,d) >= s && Math.min(b,d) <= n;
        })) result[area >= 25000 ? 2 : area >= 250 ? 1 : 0].push(line);
      }
    }
  }
  return result;
}
