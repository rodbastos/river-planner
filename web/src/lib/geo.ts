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
function chainage(line: Feature<LineString>) {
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

/** A drag starts at a vertex or at a new point inside the segment after it. */
export function prepareDrag(line: Feature<LineString>, index: number, fraction: number, radiusM: number) {
  const coords = line.geometry.coordinates as LonLat[];
  const km = chainage(line);
  const center = fraction ? km[index] + fraction * (km[index + 1] - km[index]) : km[index];
  const origin = pointAtKm(line, center);
  const weights = km.map((d, i) => {
    if (!i || i === km.length - 1) return 0;
    if (!radiusM) return !fraction && i === index ? 1 : 0;
    const t = Math.min(1, Math.abs(d - center) * 1000 / radiusM);
    return (1 + Math.cos(Math.PI * t)) / 2;
  });
  function preview(target: LonLat) {
    const moved = coords.map(([x, y], i): LonLat => weights[i] ? [
      x + weights[i] * (target[0] - origin[0]),
      y + weights[i] * (target[1] - origin[1]),
    ] : coords[i]);
    if (fraction) moved.splice(index + 1, 0, target);
    return moved;
  }
  function finish(target: LonLat) {
    const next = lineString(preview(target), { ...line.properties });
    const info = line.properties?.bho6 as HydroInfo | undefined;
    if (!info) return next;
    // River boundaries are vertices. Follow those same vertices after insertion and displacement.
    const distances = chainage(next);
    let vertex = 0, end = 0, start = 0;
    const updated = { ...info };
    updated.rivers = info.rivers.map((river, i) => {
      if (river.upstream && !info.rivers[i - 1]?.upstream) updated.upstreamFromKm = start;
      end += river.km;
      while (vertex < km.length - 1 && km[vertex] < end - 1e-7) vertex++;
      const stop = distances[vertex + (fraction && vertex > index ? 1 : 0)];
      const segment = { ...river, km: stop - start };
      start = stop;
      return segment;
    });
    next.properties.bho6 = updated;
    return next;
  }
  return { preview, finish };
}

export function hoverDistance(line: Feature<LineString>, index: number, pos: LonLat) {
  const km = chainage(line);
  const [x, y] = line.geometry.coordinates[index];
  return km[index] + ellipsoid.Inverse(y, x, pos[1], pos[0]).s12! / 1000;
}

export const straightKm = (a: LonLat, b: LonLat) =>
  distance(point(a), point(b), { units: 'kilometers' });

/** Resample the line every `stepKm` kilometers (plus endpoints). */
export function resample(line: Feature<LineString>, stepKm = 0.25): {
  distKm: number[];
  coords: LonLat[];
} {
  const total = lengthKm(line);
  const distKm: number[] = [];
  const coords: LonLat[] = [];
  const turn = line.properties?.bho6?.upstreamFromKm;
  for (let d = 0; d < total; d += stepKm) {
    distKm.push(d);
    coords.push(pointAtKm(line, d));
    if (turn > d && turn < d + stepKm && turn < total) {
      distKm.push(turn);
      coords.push(pointAtKm(line, turn));
    }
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

export const PROFILE_RADII = [25, 50, 100, 150, 200, 250, 300];
const lateralStepM = 25;

export function lateralSamples(line: Feature<LineString>, profile: Pick<ElevationProfile, 'coords' | 'distKm'>,
  radiusM: number, fromM = 0): LonLat[] {
  const offsetsM: number[] = [];
  for (let m = fromM + lateralStepM; m <= radiusM; m += lateralStepM) offsetsM.push(-m, m);
  return profile.coords.flatMap(([lon, lat], i) => {
    // Estimate the local tangent from the geometry, not the 250 m sample spacing.
    const km = profile.distKm[i];
    const a = pointAtKm(line, km - 0.025);
    const b = pointAtKm(line, km + 0.025);
    const normal = ellipsoid.Inverse(a[1], a[0], b[1], b[0]).azi1! + 90;
    return offsetsM.map((offset): LonLat => {
      const p = ellipsoid.Direct(lat, lon, normal, offset);
      return [p.lon2!, p.lat2!];
    });
  });
}

export function sectionMinima(raw: ElevationProfile['raw'], sides: ElevationProfile['raw'],
  radiusM: number, fromM = 0) {
  const n = 2 * (radiusM - fromM) / lateralStepM;
  if (sides.length !== raw.length * n) throw new Error('Incomplete cross sections');
  const results = new Map<number, ElevationProfile['raw']>();
  const minima = raw.slice();
  for (let j = 0; j < n; j += 2) {
    const distance = fromM + (j / 2 + 1) * lateralStepM;
    for (let i = 0; i < raw.length; i++) {
      const index = i * n + j;
      const min = Math.min(minima[i] ?? Infinity, sides[index] ?? Infinity, sides[index + 1] ?? Infinity);
      minima[i] = Number.isFinite(min) ? min : null;
    }
    if (PROFILE_RADII.includes(distance)) results.set(distance, minima.slice());
  }
  return results;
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

/** Process each leg in the direction of flow, sharing one elevation at the junction. */
export function processElevations(raw: (number | null)[], turn = -1): number[] {
  if (turn === 0) return processElevations([...raw].reverse()).reverse();
  if (turn > 0) {
    const down = processElevations(raw.slice(0, turn + 1));
    const up = processElevations(raw.slice(turn).reverse()).reverse();
    down[turn] = Math.min(down[turn], up[0]);
    return down.concat(up.slice(1));
  }
  const n = raw.length;
  const filled = raw.map((v) => (v == null ? NaN : v));
  // nearest fill
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(filled[i])) {
      let j = i - 1;
      while (j >= 0 && Number.isNaN(filled[j])) j--;
      let k = i + 1;
      while (k < n && Number.isNaN(filled[k])) k++;
      if (j >= 0 && k < n) filled[i] = filled[j]; // upstream value wins
      else if (j >= 0) filled[i] = filled[j];
      else if (k < n) filled[i] = filled[k];
      else filled[i] = 0;
    }
  }
  // isotonic (non-increasing downstream) via cumulative minimum of a smoothed series
  const win = Math.min(7, Math.floor((n - 1) / 2));
  const sm = filled.map((_, i) => {
    const a = Math.max(0, i - win), b = Math.min(n - 1, i + win);
    let s = 0;
    for (let j = a; j <= b; j++) s += filled[j];
    return s / (b - a + 1);
  });
  for (let i = 1; i < sm.length; i++) sm[i] = Math.min(sm[i], sm[i - 1]);
  return sm;
}

export function slopeSeries(profile: ElevationProfile, windowKm: number): number[] {
  const { distKm, smooth } = profile;
  return distKm.map((d, i) => {
    const a = Math.max(0, d - windowKm / 2);
    const b = Math.min(distKm[distKm.length - 1], d + windowKm / 2);
    if (b - a < 0.05) return 0;
    // find nearest indices
    let iA = i, iB = i;
    while (iA > 0 && distKm[iA] > a) iA--;
    while (iB < distKm.length - 1 && distKm[iB] < b) iB++;
    return ((smooth[iA] - smooth[iB]) / (distKm[iB] - distKm[iA])) ;
  });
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

/** Partition the route into contiguous windowKm stretches with their mean slope (m/km).
 *  A short final sliver (< half window) is merged into the last stretch. */
export function slopeStretches(profile: ElevationProfile, windowKm: number) {
  const { distKm } = profile;
  const total = distKm[distKm.length - 1];
  const spans: [number, number][] = [];
  for (let a = 0; a < total - 1e-9; a += windowKm) spans.push([a, Math.min(a + windowKm, total)]);
  const last = spans[spans.length - 1];
  if (spans.length > 1 && last[1] - last[0] < windowKm / 2) {
    spans[spans.length - 2][1] = last[1];
    spans.pop();
  }
  return spans.map(([a, b]) => ({ a, b, slope: (elevAtKm(profile, a) - elevAtKm(profile, b)) / (b - a) }));
}

/** One feature per windowKm stretch, sliced from the original line to keep its
 *  vertices (curves), tagged with the band of the stretch's mean slope. */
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
  return featureCollection(stretches.map(({ a, b, slope }) =>
    lineString([pointAtKm(line, a), ...verts.filter((_, j) => km[j] > a && km[j] < b), pointAtKm(line, b)],
      { band: slopeBand(slope, breaks) })));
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
