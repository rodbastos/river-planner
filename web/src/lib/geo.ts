import length from '@turf/length';
import distance from '@turf/distance';
import lineSliceAlong from '@turf/line-slice-along';
import { featureCollection, lineString, point } from '@turf/helpers';
import { Geodesic } from 'geographiclib-geodesic';
import type { Feature, LineString } from 'geojson';
import type { ElevationProfile, LonLat, RouteMetrics } from '../types';
import type { HydroInfo } from './hydro';

const ellipsoid = new Geodesic.Geodesic(6378137, 1 / 298.257222101);
const distances = new WeakMap<Feature<LineString>, number[]>();

// Reuse the cumulative length for chart samples, map markers and mouse hover.
export function chainage(line: Feature<LineString>) {
  let km = distances.get(line);
  if (!km) {
    km = [0];
    const coords = line.geometry.coordinates;
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i-1] as LonLat, b = coords[i] as LonLat;
      const step = line.properties?.bho6
        ? ellipsoid.Inverse(a[1], a[0], b[1], b[0]).s12! / 1000
        : straightKm(a, b);
      km.push(km[i-1] + step);
    }
    distances.set(line, km);
  }
  return km;
}

export function lengthKm(line: Feature<LineString>) {
  const km = chainage(line);
  return km[km.length - 1];
}

export type Origin = 'bho6' | 'osm' | 'link' | 'manual' | 'unknown';
// A run ends at a vertex shared with the next run. Store indices, not
// kilometres, so distances always come from the same chainage as the profile.
type Run = [number, Origin];
function runs(line: Feature<LineString>): Run[] {
  return line.properties?.originRuns ?? [[line.geometry.coordinates.length - 1,
    line.properties?.osmRefined ? 'unknown' : 'bho6']];
}

export function edgeOrigins(line: Feature<LineString>) {
  const edges = new Array<Origin>(line.geometry.coordinates.length - 1);
  let start = 0;
  for (const [end, source] of runs(line)) {
    edges.fill(source, start, end);
    start = end;
  }
  return edges;
}

export function originRuns(edges: Origin[]) {
  const result: Run[] = [];
  edges.forEach((source, i) => {
    if (source !== edges[i + 1]) result.push([i + 1, source]);
  });
  return result;
}

export function originSummary(line: Feature<LineString>) {
  const distances = chainage(line);
  const totals = new Map<Origin, number>();
  let start = 0;
  for (const [end, source] of runs(line)) {
    totals.set(source, (totals.get(source) ?? 0) + distances[end] - distances[start]);
    start = end;
  }
  return [...totals].map(([source, km]) => ({ source, km }));
}

export function lowOsmCoverage(line: Feature<LineString>) {
  if (!line.properties?.bho6 || !lengthKm(line)) return null;
  const sources = originSummary(line);
  if (sources.some(s => s.source === 'unknown')) return null;
  const coverage = (sources.find(s => s.source === 'osm')?.km ?? 0) / lengthKm(line);
  return coverage < 0.9 ? coverage : null;
}

// River boundaries are vertices. Track them across insertions and replacements.
export function updateRivers(line: Feature<LineString>, next: Feature<LineString>,
  newIndex: (vertex: number) => number) {
  const info = line.properties?.bho6 as HydroInfo | undefined;
  if (!info) return;
  const km = chainage(line), distances = chainage(next);
  let vertex = 0, end = 0, start = 0;
  const updated = { ...info };
  updated.rivers = info.rivers.map((river, i) => {
    if (river.upstream && !info.rivers[i - 1]?.upstream) updated.upstreamFromKm = start;
    end += river.km;
    while (vertex < km.length - 1 && km[vertex] < end - 1e-7) vertex++;
    const stop = distances[newIndex(vertex)];
    const segment = { ...river, km: stop - start };
    start = stop;
    return segment;
  });
  next.properties!.bho6 = updated;
}

export function hoverDistance(line: Feature<LineString>, index: number, pos: LonLat) {
  const km = chainage(line);
  const [x, y] = line.geometry.coordinates[index];
  return km[index] + ellipsoid.Inverse(y, x, pos[1], pos[0]).s12! / 1000;
}

export const straightKm = (a: LonLat, b: LonLat) =>
  distance(point(a), point(b), { units: 'kilometers' });

export const SAMPLE_STEP_M = 100;

/** Fixed centreline stations plus endpoints and the confluence. */
export function resample(line: Feature<LineString>): {
  distKm: number[];
  coords: LonLat[];
} {
  const stepKm = SAMPLE_STEP_M / 1000;
  const total = lengthKm(line);
  const distKm: number[] = [];
  const coords: LonLat[] = [];
  const turn = line.properties?.bho6?.upstreamFromKm;
  for (let i = 0; i * stepKm < total - 1e-8; i++) {
    const d = i * stepKm;
    if (i && Math.abs(d - turn) < 1e-8) continue;
    distKm.push(d);
    coords.push(pointAtKm(line, d));
  }
  if (turn > 0 && turn < total) {
    const i = distKm.findIndex(d => d > turn);
    distKm.splice(i < 0 ? distKm.length : i, 0, turn);
    coords.splice(i < 0 ? coords.length : i, 0, pointAtKm(line, turn));
  }
  // ensure exact endpoint
  const end = line.geometry.coordinates[line.geometry.coordinates.length - 1] as LonLat;
  if (!coords.length || coords[coords.length - 1] !== end) {
    distKm.push(total);
    coords.push(end);
  }
  return { distKm, coords };
}

export function pointAtKm(line: Feature<LineString>, km: number): LonLat {
  const d = chainage(line), c = line.geometry.coordinates;
  let lo = 0, hi = d.length - 1;
  if (km <= 0) return c[0] as LonLat;
  if (km >= d[hi]) return c[hi] as LonLat;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d[mid] <= km) lo = mid; else hi = mid;
  }
  const t = (km - d[lo]) / (d[hi] - d[lo]);
  return [c[lo][0] + t * (c[hi][0] - c[lo][0]), c[lo][1] + t * (c[hi][1] - c[lo][1])];
}

export function sliceKm(
  line: Feature<LineString>,
  startKm: number,
  stopKm: number
): Feature<LineString> {
  if (line.properties?.bho6) {
    const km = chainage(line);
    const middle = line.geometry.coordinates.filter((_, i) => km[i] > startKm && km[i] < stopKm);
    return lineString([pointAtKm(line, startKm), ...middle, pointAtKm(line, stopKm)], line.properties);
  }
  return lineSliceAlong(line, startKm, stopKm, { units: 'kilometers' });
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

/** Fit each leg in flow order. A local Theil-Sen line rejects isolated DEM
 * spikes without flattening the endpoints of a constant gradient. */
export function processElevations(raw: ElevationProfile['raw'], turn = -1,
  distances = raw.map((_, i) => i * SAMPLE_STEP_M / 1000)): number[] {
  const filled = raw.map(v => v ?? NaN);
  let last = -1;
  for (let i = 0; i < filled.length; i++) {
    if (!Number.isFinite(filled[i])) continue;
    for (let j = last + 1; j < i; j++) {
      filled[j] = last < 0 ? filled[i] : filled[last] + (filled[i] - filled[last]) *
        (distances[j] - distances[last]) / (distances[i] - distances[last]);
    }
    last = i;
  }
  if (last < 0) throw new Error('Perfil sem dados de elevação.');
  filled.fill(filled[last], last + 1);

  function leg(values: number[], d: number[]) {
    const fit = values.map((v, i) => {
      if (values.length < 5) return v;
      const start = Math.max(0, Math.min(i - 2, values.length - 5));
      const slopes: number[] = [];
      for (let j = start; j < start + 5; j++) {
        for (let k = j + 1; k < start + 5; k++) {
          if (d[k] !== d[j]) slopes.push((values[k] - values[j]) / (d[k] - d[j]));
        }
      }
      const slope = slopes.length ? median(slopes) : 0;
      return median(values.slice(start, start + 5).map((y, j) => y + slope * (d[i] - d[start + j])));
    });
    // Weighted isotonic regression (pool adjacent violators). Unlike a running
    // minimum, a low outlier cannot pin every subsequent station to its height.
    const blocks: { start: number; mean: number; weight: number }[] = [];
    for (let i = 0; i < fit.length; i++) {
      const width = Math.abs((d[i + 1] ?? d[i]) - (d[i - 1] ?? d[i]));
      const block = { start: i, mean: fit[i], weight: width || 1 };
      while (blocks.length && blocks[blocks.length - 1].mean < block.mean) {
        const prev = blocks.pop()!;
        block.start = prev.start;
        block.mean = (prev.mean * prev.weight + block.mean * block.weight) / (prev.weight + block.weight);
        block.weight += prev.weight;
      }
      blocks.push(block);
    }
    blocks.forEach((b, i) => fit.fill(b.mean, b.start, blocks[i + 1]?.start ?? fit.length));
    return fit;
  }
  if (turn < 0) return leg(filled, distances);
  const up = leg(filled.slice(turn).reverse(), distances.slice(turn).reverse()).reverse();
  if (!turn) return up;
  const down = leg(filled.slice(0, turn + 1), distances.slice(0, turn + 1));
  down[turn] = Math.min(down[turn], up[0]);
  return down.concat(up.slice(1));
}

export function processProfile(line: Feature<LineString>, p: Omit<ElevationProfile, 'smooth'>): ElevationProfile {
  const upstreamFromKm = line.properties?.bho6?.upstreamFromKm;
  // Explicit fields discard legacy lateral minima when restoring a saved profile.
  const { distKm, coords, raw, sampleStepM } = p;
  const smooth = processElevations(raw, distKm.indexOf(upstreamFromKm), distKm);
  return { distKm, coords, raw, sampleStepM, upstreamFromKm, smooth };
}

/** Slide a full-length window at the ends instead of amplifying noise over
 * half the requested distance. Never mix upstream and downstream samples. */
export function slopeWindows(profile: ElevationProfile, windowKm: number) {
  const { distKm, upstreamFromKm: turn } = profile;
  const total = distKm[distKm.length - 1];
  return distKm.map(d => {
    const upstream = turn != null && d >= turn;
    const start = upstream ? turn : 0, end = upstream ? total : turn ?? total;
    const a = Math.max(start, Math.min(d - windowKm / 2, end - windowKm));
    const b = Math.min(end, a + windowKm);
    const drop = elevAtKm(profile, a) - elevAtKm(profile, b);
    return { a, b, drop, slope: b > a ? drop / (b - a) : 0 };
  });
}

/** Locate runs of missing DEM samples, as km ranges covering each gap. */
export function elevationGaps(profile: ElevationProfile) {
  const ranges: [number, number][] = [];
  const halfStep = (profile.sampleStepM ?? 250) / 2000;
  let start = -1;
  const close = (end: number) => ranges.push([
    Math.max(0, profile.distKm[start] - halfStep),
    Math.min(profile.distKm[profile.distKm.length - 1], profile.distKm[end] + halfStep),
  ]);
  profile.raw.forEach((v, i) => {
    if (v == null) { if (start < 0) start = i; }
    else if (start >= 0) { close(i - 1); start = -1; }
  });
  if (start >= 0) close(profile.raw.length - 1);
  const missing = profile.raw.filter(v => v == null).length;
  return { missing, total: profile.raw.length, ranges };
}

/** A descriptive residual, not a statistical error bound on the gradient. */
export function slopeQuality(profile: ElevationProfile, a: number, b: number) {
  const raw = profile.raw;
  const residuals: number[] = [];
  let missing = 0;
  for (let i = 0; i < profile.distKm.length; i++) {
    if (profile.distKm[i] < a - 1e-8) continue;
    if (profile.distKm[i] > b + 1e-8) break;
    const value = raw[i];
    if (value == null) missing++;
    else residuals.push(Math.abs(value - profile.smooth[i]));
  }
  return { count: residuals.length, missing, deviation: residuals.length ? median(residuals) : null };
}

export type SlopeScale = 'absolute' | 'relative';

export const SLOPE_COLORS = ['#5b9cf5', '#4ade80', '#facc15', '#fb923c', '#f87171'];
export const SLOPE_BREAKS = [0.5, 1, 2, 5];

/** Band breakpoints (m/km): fixed absolute bands, or fractions of the river's own maximum slope. */
export function slopeBreaks(slopes: number[], scale: SlopeScale): number[] {
  if (scale === 'absolute') return SLOPE_BREAKS;
  const max = slopes.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
  return [0.2, 0.4, 0.6, 0.8].map((f) => f * max);
}

export function slopeBand(slope: number, breaks: number[]): number {
  let band = 0;
  while (band < breaks.length && Math.abs(slope) > breaks[band]) band++;
  return band;
}

export function elevAtKm(p: ElevationProfile, km: number): number {
  const d = p.distKm;
  if (km <= d[0]) return p.smooth[0];
  if (km >= d[d.length - 1]) return p.smooth[d.length - 1];
  let lo = 0, hi = d.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (d[m] <= km) lo = m; else hi = m; }
  const t = (km - d[lo]) / (d[hi] - d[lo] || 1);
  return p.smooth[lo] * (1 - t) + p.smooth[hi] * t;
}

/** Assign each point on the map to the closest chart station on its leg. */
export function slopeStretches(profile: ElevationProfile, windowKm: number) {
  const { distKm: d, upstreamFromKm: turn } = profile;
  return slopeWindows(profile, windowKm).map(({ slope }, i) => ({
    a: !i || d[i] === turn ? d[i] : (d[i - 1] + d[i]) / 2,
    b: i === d.length - 1 ? d[i] : d[i + 1] === turn ? d[i + 1] : (d[i] + d[i + 1]) / 2,
    slope,
  }));
}

/** Walk the original route once, preserving every bend between stations. */
export function slopeFeatures(
  line: Feature<LineString>,
  profile: ElevationProfile,
  windowKm: number,
  scale: SlopeScale
) {
  const stretches = slopeStretches(profile, windowKm);
  const breaks = slopeBreaks(stretches.map((s) => s.slope), scale);
  const km = chainage(line);
  const verts = line.geometry.coordinates;
  let vertex = 0;
  return featureCollection(stretches.map(({ a, b, slope }) => {
    const coords: number[][] = [pointAtKm(line, a)];
    while (vertex < km.length && km[vertex] < b) {
      if (km[vertex] > a) coords.push(verts[vertex]);
      vertex++;
    }
    coords.push(pointAtKm(line, b));
    return lineString(coords, { band: slopeBand(slope, breaks), slope });
  }));
}

export function metricsFor(
  line: Feature<LineString>,
  startKm: number,
  endKm: number,
  elevStart: number | null,
  elevEnd: number | null
): RouteMetrics {
  const seg = sliceKm(line, startKm, endKm);
  const coords = seg.geometry.coordinates;
  const lenKm = line.properties?.bho6 ? endKm - startKm : length(seg, { units: 'kilometers' });
  const sKm = straightKm(coords[0] as LonLat, coords[coords.length - 1] as LonLat);
  const drop = elevStart != null && elevEnd != null ? elevStart - elevEnd : NaN;
  return {
    lengthKm: lenKm,
    dropM: drop,
    avgSlopeMKm: lenKm > 0 && !Number.isNaN(drop) ? drop / lenKm : NaN,
    startElevM: elevStart,
    endElevM: elevEnd,
    straightKm: sKm,
    sinuosity: sKm > 0 ? lenKm / sKm : NaN,
  };
}
