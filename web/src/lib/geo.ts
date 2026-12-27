import length from '@turf/length';
import distance from '@turf/distance';
import lineSliceAlong from '@turf/line-slice-along';
import { lineString, point } from '@turf/helpers';
import { Geodesic } from 'geographiclib-geodesic';
import type { Feature, LineString } from 'geojson';
import type { ElevationProfile, LonLat, RouteMetrics } from '../types';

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
  for (let d = 0; d < total; d += stepKm) {
    distKm.push(d);
    coords.push(pointAtKm(line, d));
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

/** Fill nulls by nearest-neighbor then enforce a non-increasing trend. */
export function processElevations(raw: (number | null)[]): number[] {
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
  const win = 7;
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
