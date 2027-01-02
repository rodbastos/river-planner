import length from '@turf/length';
import distance from '@turf/distance';
import lineSliceAlong from '@turf/line-slice-along';
import { featureCollection, lineString, point } from '@turf/helpers';
import { Geodesic } from 'geographiclib-geodesic';
import type { Feature, LineString } from 'geojson';
import type { BreakSide, ElevationProfile, LonLat, RouteMetrics } from '../types';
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

/** Menor distância (m) do ponto ao traçado — equiretangular por segmento. */
export function distToLineM(line: Feature<LineString>, pt: LonLat) {
  const c = line.geometry.coordinates as LonLat[];
  if (!c.length) return Infinity;
  const kx = 111320 * Math.cos((pt[1] * Math.PI) / 180);
  const px = pt[0] * kx, py = pt[1] * 110574;
  let best = Infinity;
  for (let i = 0; i < c.length; i++) {
    const ax = c[i][0] * kx, ay = c[i][1] * 110574;
    const j = Math.min(i + 1, c.length - 1);
    const dx = c[j][0] * kx - ax, dy = c[j][1] * 110574 - ay;
    const t = dx || dy
      ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
      : 0;
    const ex = px - (ax + t * dx), ey = py - (ay + t * dy);
    const d2 = ex * ex + ey * ey;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

export const SAMPLE_STEP_M = 30;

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

export const MIN_MEDIAN_DROP_M = 3;
export const MIN_PIXEL_GAP_M = 2;
/** Version of the conditioning pipeline; stale profiles are resampled. */
export const PROFILE_ALGO_VERSION = 3;

export const ELEVATION_SOURCE = { label: 'ALOS AW3D30', version: 'v3.2' };

export function elevationSourceLabel(p?: Pick<ElevationProfile, 'elevationSourceVersion'> | null) {
  return `${ELEVATION_SOURCE.label} ${p?.elevationSourceVersion ?? ELEVATION_SOURCE.version}`;
}

/** Surface class of a mask value: the ALOS MSK byte keeps it in the low 2 bits. */
function maskClass(v: number) {
  return v & 3;
}

/** Transitions between these surface classes flag a candidate as a possible
 * DEM edit artefact: MSK valid↔land-water. */
const MASK_ARTEFACT_CLASSES = [0, 2];

export interface BreakInfo {
  index: number;
  high: number;
  low: number;
  medianDrop: number;
  pixelGap: number | null;
  status: 'confirmed' | 'rejected';
  reason: string;
  artefact: boolean;
}

type IntervalInfo =
  | { ok: false; medianDrop: number | null; reason: string }
  | { ok: true; medianDrop: number; high: number; low: number };

/** Median comparison 30–150 m upstream/downstream of one station interval. */
function intervalInfo(raw: ElevationProfile['raw'], d: number[], i: number): IntervalInfo {
  const before = raw[i - 1], after = raw[i];
  if (before == null || after == null || before <= after) {
    return { ok: false, medianDrop: null, reason: 'sem queda' };
  }
  const centre = (d[i - 1] + d[i]) / 2;
  function side(start: number, step: number) {
    const samples: number[] = [];
    for (let j = start; j >= 0 && j < d.length; j += step) {
      const distance = Math.abs(d[j] - centre);
      if (distance > 0.150 + 1e-8) break;
      const value = raw[j];
      if (distance >= 0.030 - 1e-8 && value != null) samples.push(value);
    }
    return samples;
  }
  const up = side(i - 1, -1), down = side(i, 1);
  if (up.length < 3 || down.length < 3) {
    return { ok: false, medianDrop: null, reason: 'amostras insuficientes' };
  }
  const high = median(up), low = median(down), drop = high - low;
  if (drop < MIN_MEDIAN_DROP_M) return { ok: false, medianDrop: drop, reason: 'mediana < 3 m' };
  // A uniform ramp can also exceed 3 m. Require a concentrated change
  // with both adjacent readings consistent with their respective levels.
  if (before - after < 0.4 * drop) return { ok: false, medianDrop: drop, reason: 'queda difusa' };
  if (Math.abs(before - high) > drop / 2 || Math.abs(after - low) > drop / 2) {
    return { ok: false, medianDrop: drop, reason: 'adjacentes fora do patamar' };
  }
  const supported = (samples: number[], level: number) =>
    samples.filter(v => Math.abs(v - level) <= drop / 2).length >= 3;
  if (!supported(up, high) || !supported(down, low)) {
    return { ok: false, medianDrop: drop, reason: 'patamar sem suporte' };
  }
  return { ok: true, medianDrop: drop, high, low };
}

/** Test the interval between stations, not a synthetic location inside it. */
function levelBreaks(raw: ElevationProfile['raw'], d: number[]) {
  const breaks: { index: number; high: number; low: number; medianDrop: number }[] = [];
  for (let i = 1; i < raw.length; i++) {
    const info = intervalInfo(raw, d, i);
    if (info.ok) breaks.push({ index: i, high: info.high, low: info.low, medianDrop: info.medianDrop });
  }
  return breaks;
}

export function breakCandidates(raw: ElevationProfile['raw'], d: number[], turn = -1) {
  if (turn < 0) return levelBreaks(raw, d);
  const down = levelBreaks(raw.slice(0, turn + 1), d.slice(0, turn + 1));
  const up = levelBreaks(raw.slice(turn).reverse(), d.slice(turn).reverse());
  return down.concat(up.map(b => ({ ...b, index: raw.length - b.index })));
}

/** Follow the actual bends from 30 m outwards, stopping at the leg boundary. */
export function pixelPaths(line: Feature<LineString>, d: number[], index: number) {
  const centre = (d[index - 1] + d[index]) / 2;
  const turn = line.properties?.bho6?.upstreamFromKm;
  const reversed = turn != null && centre >= turn;
  const km = chainage(line);
  const path = (direction: number) => {
    const start = centre + direction * 0.030;
    const end = direction < 0 ? Math.max(reversed ? turn : 0, centre - 0.150)
      : Math.min(reversed ? km[km.length - 1] : turn ?? km[km.length - 1], centre + 0.150);
    const a = Math.min(start, end), b = Math.max(start, end);
    let lo = 0, hi = km.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (km[mid] <= a) lo = mid + 1; else hi = mid;
    }
    const points = [pointAtKm(line, a)];
    for (let j = lo; j < km.length && km[j] < b; j++) {
      points.push(line.geometry.coordinates[j] as LonLat);
    }
    points.push(pointAtKm(line, b));
    return direction < 0 ? points.reverse() : points;
  };
  return reversed ? [path(1), path(-1)] : [path(-1), path(1)];
}

/** First three traversed cells of each side, needed for every check. */
function sideCells(side: BreakSide | null | undefined) {
  if (!side?.elev || side.elev.length < 3 || !side.elev.slice(0, 3).every(Number.isFinite)) return null;
  return side;
}

/** Persistent surface class on one side: a run of >= 3 consecutive distinct
 * cells of the same class anywhere along the path. */
function sideClass(side: BreakSide | null | undefined) {
  const w = side?.wbm;
  if (!w) return null;
  for (let i = 0; i + 3 <= w.length; i++) {
    if (w[i] == null) continue;
    const cls = maskClass(w[i]!);
    if (w[i + 1] != null && maskClass(w[i + 1]!) === cls &&
        w[i + 2] != null && maskClass(w[i + 2]!) === cls) return cls;
  }
  return null;
}

export function validatedBreaks(raw: ElevationProfile['raw'], d: number[], turn: number,
  cells: ElevationProfile['breakCells']): BreakInfo[] {
  return breakCandidates(raw, d, turn).flatMap(({ index, high, low, medianDrop }): BreakInfo[] => {
    const [upSide, downSide] = cells?.[index] ?? [];
    const up = sideCells(upSide), down = sideCells(downSide);
    const upClass = sideClass(up), downClass = sideClass(down);
    const artefact = upClass != null && downClass != null && upClass !== downClass
      && MASK_ARTEFACT_CLASSES.includes(upClass)
      && MASK_ARTEFACT_CLASSES.includes(downClass);
    const base = { index, high, low, medianDrop, artefact };
    if (!up || !down) {
      return [{ ...base, pixelGap: null, status: 'rejected' as const, reason: 'pixels indisponíveis' }];
    }
    const pixelGap = Math.min(...up.elev!.slice(0, 3)) - Math.max(...down.elev!.slice(0, 3));
    return pixelGap >= MIN_PIXEL_GAP_M
      ? [{ ...base, pixelGap, status: 'confirmed' as const, reason: 'confirmada' }]
      : [{ ...base, pixelGap, status: 'rejected' as const, reason: 'vão < 2 m' }];
  });
}

/** Fit each leg in flow order. A local Theil-Sen line rejects isolated DEM
 * spikes without flattening the endpoints of a constant gradient. */
export function processElevations(raw: ElevationProfile['raw'], turn = -1,
  distances = raw.map((_, i) => i * SAMPLE_STEP_M / 1000), cells?: ElevationProfile['breakCells']): number[] {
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

  function segment(values: number[], d: number[]) {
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
  const confirmed = validatedBreaks(raw, distances, turn, cells).filter(b => b.status === 'confirmed');
  function leg(values: number[], d: number[], breaks: { index: number; high: number; low: number }[]) {
    if (!breaks.length) return segment(values, d);
    const result: number[] = [];
    let start = 0, ceiling = Infinity;
    for (const boundary of [...breaks, { index: values.length, high: -Infinity, low: -Infinity }]) {
      const end = boundary.index;
      const fit = segment(values.slice(start, end), d.slice(start, end));
      // Bound the isotonic fit by the confirmed levels so later rises cannot
      // erase the drop. Keep intermediate DEM readings on a split transition.
      for (let i = start; i < end; i++) {
        const upper = i === start && start > 0 ? Math.max(ceiling, values[i]) : ceiling;
        const lower = i === end - 1 ? Math.min(boundary.high, values[i]) : boundary.high;
        result.push(Math.min(result[i - 1] ?? Infinity, upper, Math.max(lower, fit[i - start])));
      }
      ceiling = boundary.low;
      start = end;
    }
    return result;
  }
  if (turn < 0) return leg(filled, distances, confirmed);
  const upstream = confirmed.filter(b => b.index > turn).map(b => ({ ...b, index: raw.length - b.index }));
  const up = leg(filled.slice(turn).reverse(), distances.slice(turn).reverse(), upstream).reverse();
  if (!turn) return up;
  const down = leg(filled.slice(0, turn + 1), distances.slice(0, turn + 1), confirmed.filter(b => b.index <= turn));
  down[turn] = Math.min(down[turn], up[0]);
  return down.concat(up.slice(1));
}

export function processProfile(line: Feature<LineString>, p: Omit<ElevationProfile, 'smooth'>): ElevationProfile {
  const upstreamFromKm = line.properties?.bho6?.upstreamFromKm;
  // Explicit fields discard legacy lateral minima when restoring a saved profile.
  const { distKm, coords, raw, native, waterMask, sampleStepM, breakCells, algoVersion,
    elevationSourceVersion } = p;
  const turn = distKm.indexOf(upstreamFromKm);
  const smooth = processElevations(raw, turn, distKm, breakCells);
  return { distKm, coords, raw, native, waterMask, sampleStepM, upstreamFromKm, smooth,
    breakCells, algoVersion, elevationSourceVersion };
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

/** Every interval that looked like a break candidate, with the verdict. */
export function breakDiagnostics(raw: ElevationProfile['raw'], d: number[], turn: number,
  cells: ElevationProfile['breakCells']): BreakInfo[] {
  const judged = new Map(validatedBreaks(raw, d, turn, cells).map(b => [b.index, b]));
  const slices = turn < 0
    ? [{ raw, d, flip: 1 }]
    : [{ raw: raw.slice(0, turn + 1), d: d.slice(0, turn + 1), flip: 1 },
       { raw: raw.slice(turn).reverse(), d: d.slice(turn).reverse(), flip: -1 }];
  const out: BreakInfo[] = [];
  for (const s of slices) {
    for (let i = 1; i < s.raw.length; i++) {
      const index = s.flip < 0 ? raw.length - i : i;
      const done = judged.get(index);
      if (done) { out.push(done); continue; }
      const info = intervalInfo(s.raw, s.d, i);
      if (info.ok) continue; // missing from judged should not happen
      if (info.medianDrop == null) continue;
      out.push({ index, high: NaN, low: NaN, medianDrop: info.medianDrop, pixelGap: null,
        status: 'rejected', reason: info.reason, artefact: false });
    }
  }
  return out;
}

/** One CSV row per station: raw/native/WBM values, break verdict and final
 * slope for each analysis window. For console export, not the UI. */
export function profileDiagnosticsCsv(profile: ElevationProfile,
  windows = [0.1, 0.2, 0.3, 0.5, 1, 2, 5, 10, 20]): string {
  const { distKm, coords, raw, native, waterMask, smooth, upstreamFromKm } = profile;
  const turn = upstreamFromKm == null ? -1 : distKm.indexOf(upstreamFromKm);
  const breaks = new Map(breakDiagnostics(raw, distKm, turn, profile.breakCells)
    .map(b => [b.index, b]));
  const slopes = windows.map(w => slopeWindows(profile, w).map(s => s.slope));
  const num = (v: number | null | undefined, digits = 2) =>
    v == null || Number.isNaN(v) ? '' : v.toFixed(digits);
  const header = ['distKm', 'lon', 'lat', 'native', 'elev', 'mask', 'medianDrop', 'pixelGap',
    'breakStatus', 'breakReason', 'artefact', 'smooth', ...windows.map(w => `slope${w}km`)];
  const rows = distKm.map((km, i) => {
    const b = breaks.get(i);
    return [
      num(km, 3), num(coords[i]?.[0], 6), num(coords[i]?.[1], 6), num(native?.[i]),
      num(raw[i]), num(waterMask?.[i] ?? null, 0), num(b?.medianDrop), num(b?.pixelGap),
      b?.status ?? '', b?.reason ?? '', b ? (b.artefact ? 'msk0-2' : '') : '',
      num(smooth[i]), ...slopes.map(s => num(s[i])),
    ].join(',');
  });
  return [header.join(','), ...rows].join('\n');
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
