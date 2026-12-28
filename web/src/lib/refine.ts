import { lineString } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { chainage, edgeOrigins, originRuns, straightKm, updateRivers, type Origin } from './geo';
import { nationalWays, onlineWays, type Bounds, type Way } from './osm';
import type { HydroInfo } from './hydro';
import type { LonLat } from '../types';

type Track = Feature<LineString>;
type Path = { points: LonLat[]; start: string; end: string };
type Anchor = { vertex: number; position: number; point: LonLat; distance: number };
const normalize = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

export async function refineNewRoute(line: Track, signal: AbortSignal, refresh = false): Promise<Track> {
  const info = line.properties?.bho6 as HydroInfo | undefined;
  if (!info?.rivers.some(r => r.name !== 'Sem nome')) return line;
  const coords = line.geometry.coordinates as LonLat[];
  // The boxes select waterways, not vertices. Download whole ways so a bend
  // can leave the search area without cutting the OSM path in two.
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
  try {
    const local = await nationalWays(boxes, signal);
    if (local) {
      const match = refineRoute(line, local);
      if (match) return match.next;
      if (!refresh) return line;
    }
    const ways = await onlineWays(boxes, signal, refresh);
    return refineRoute(line, ways)?.next ?? line;
  } catch {
    return lineString(coords, { ...line.properties, osmUnavailable: true });
  }
}

// OSM often splits a single river into many ways. Join only at a shared
// node with a unique continuation, never by proximity across a gap.
function connectedPaths(parts: Path[]) {
  const starts = new Map<string, Path | null>(), ends = new Map<string, Path | null>();
  for (const part of parts) {
    starts.set(part.start, starts.has(part.start) ? null : part);
    ends.set(part.end, ends.has(part.end) ? null : part);
  }
  const paths: LonLat[][] = [];
  for (const head of parts) {
    if (ends.get(head.start) && starts.get(head.start)) continue;
    const points = head.points.slice();
    let tail = head;
    while (ends.get(tail.end)) {
      const next = starts.get(tail.end);
      if (!next) break;
      for (let i = 1; i < next.points.length; i++) points.push(next.points[i]);
      tail = next;
    }
    paths.push(points);
  }
  return paths;
}

// Only the entry and exit must match BHO6. Project onto segments, not just
// survey vertices, which can be hundreds of metres apart on straight reaches.
function project(points: LonLat[], [x, y]: LonLat, vertex: number): Anchor | undefined {
  const scale = Math.cos(y * Math.PI / 180);
  let best: Anchor | undefined;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (y < Math.min(a[1], b[1]) - 0.003 || y > Math.max(a[1], b[1]) + 0.003 ||
        x < Math.min(a[0], b[0]) - 0.004 || x > Math.max(a[0], b[0]) + 0.004) continue;
    const dx = (b[0] - a[0]) * scale, dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * scale * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    const point: LonLat = t === 0 ? a : t === 1 ? b : [a[0] + t * (b[0] - a[0]), a[1] + t * dy];
    const distance = straightKm([x, y], point);
    if (distance <= 0.3 && (!best || distance < best.distance)) best = { vertex, position: i - 1 + t, point, distance };
  }
  return best;
}

function matchPath(points: LonLat[], coords: LonLat[], begin: number, end: number) {
  function entry(from: number, to: number, step: number) {
    let best: Anchor | undefined;
    for (let i = from; i !== to; i += step) {
      const hit = project(points, coords[i], i);
      if (!hit) continue;
      // Prefer the actual leg endpoints. For partial coverage, avoid long
      // connectors to a dangling way by choosing the closest nearby anchor.
      const interior = hit.position > 0 && hit.position < points.length - 1;
      if (!interior && hit.distance > 0.03) continue;
      if (i === from && interior) return hit;
      if (!best || hit.distance < best.distance) best = hit;
      if (best.distance < 0.001 || interior) break;
    }
    return best;
  }
  const start = entry(begin, end, 1), stop = entry(end, begin, -1);
  if (!start || !stop || start.vertex >= stop.vertex || start.position >= stop.position) return;
  return { points, start, stop };
}

export function refineRoute(line: Track, ways: Way[], bounds?: Bounds) {
  const info = line.properties?.bho6 as HydroInfo | undefined;
  if (!info) return null;
  const inside = ([x, y]: LonLat) => !bounds || (x >= bounds[0] && x <= bounds[2] && y >= bounds[1] && y <= bounds[3]);
  const parts = new Map<string, Path[]>();
  for (const way of ways) {
    const name = normalize(way.tags.name);
    const group = parts.get(name) ?? [];
    parts.set(name, group);
    let part: Path | undefined;
    way.geometry.forEach((node, i) => {
      if (!node || !inside([node.lon, node.lat])) { part = undefined; return; }
      const point: LonLat = [node.lon, node.lat];
      const id = String(way.nodes?.[i] ?? point.join(','));
      if (!part) part = { points: [], start: id, end: id };
      part.points.push(point);
      part.end = id;
      if (part.points.length === 2) group.push(part);
    });
  }

  const coords = line.geometry.coordinates as LonLat[], km = chainage(line);
  const output: LonLat[] = [], indices: number[] = [];
  const previous = edgeOrigins(line), edges: Origin[] = [];
  let end = 0, first = 0, adjustedKm = 0, cursor = 0;
  function copyThrough(stop: number) {
    for (; cursor <= stop; cursor++) {
      indices[cursor] = output.length;
      if (edges.length < output.length) edges.push(previous[cursor - 1]);
      output.push(coords[cursor]);
    }
  }
  function follow(paths: LonLat[][], begin: number, finish: number) {
    const matches = paths.flatMap(points => matchPath(points, coords, begin, finish) ?? []);
    const span = (m: typeof matches[number]) => km[m.stop.vertex] - km[m.start.vertex];
    matches.sort((a, b) => span(b) - span(a) ||
      (a.start.distance + a.stop.distance) - (b.start.distance + b.stop.distance));
    const selected: typeof matches = [];
    for (const m of matches) {
      if (!selected.some(s => s.start.vertex < m.stop.vertex && s.stop.vertex > m.start.vertex)) selected.push(m);
    }
    for (const { points, start, stop } of selected.sort((a, b) => a.start.vertex - b.start.vertex)) {
      const middle = points.slice(Math.floor(start.position) + 1, Math.ceil(stop.position));
      if (start.distance > 0.00001) middle.unshift(start.point);
      if (stop.distance > 0.00001) middle.push(stop.point);
      const sources = new Array<Origin>(middle.length + 1).fill('osm');
      if (start.distance > 0.00001) sources[0] = 'link';
      if (stop.distance > 0.00001) sources[middle.length] = 'link';
      if (middle.length === stop.vertex - start.vertex - 1 &&
          sources.every((s, j) => previous[start.vertex + j] === s) &&
          middle.every((p, j) => straightKm(p, coords[start.vertex + j + 1]) < 0.00001)) continue;
      copyThrough(start.vertex);
      for (const point of middle) output.push(point);
      for (const source of sources) edges.push(source);
      cursor = stop.vertex;
      adjustedKm += km[stop.vertex] - km[start.vertex];
    }
  }
  for (const river of info.rivers) {
    end += river.km;
    let begin = first;
    while (first < km.length - 1 && km[first] < end - 1e-7) first++;
    const group = parts.get(normalize(river.name));
    if (!group || river.name === 'Sem nome') continue;
    const paths = connectedPaths(group);
    if (river.upstream) for (const path of paths) path.reverse();
    for (let i = begin; i <= first; i++) {
      if (inside(coords[i])) continue;
      if (begin < i - 1) follow(paths, begin, i - 1);
      begin = i + 1;
    }
    if (begin < first) follow(paths, begin, first);
  }
  if (!adjustedKm) return null;
  copyThrough(coords.length - 1);
  if (output.length > 100000) throw new Error('Rota muito longa. Divida a viagem.');
  const next = lineString(output, { ...line.properties, osmRefined: true, osmUnavailable: false, originRuns: originRuns(edges) });
  updateRivers(line, next, vertex => indices[vertex]);
  return { next, adjustedKm };
}
