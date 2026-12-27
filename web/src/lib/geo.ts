import length from '@turf/length';
import distance from '@turf/distance';
import along from '@turf/along';
import lineSliceAlong from '@turf/line-slice-along';
import { point } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import type { ElevationProfile, LonLat, RouteMetrics } from '../types';

export const lengthKm = (line: Feature<LineString>) =>
  length(line, { units: 'kilometers' });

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
  for (let d = 0; d <= total; d += stepKm) {
    const p = along(line, d, { units: 'kilometers' });
    distKm.push(d);
    coords.push(p.geometry.coordinates as LonLat);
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
  return along(line, km, { units: 'kilometers' }).geometry.coordinates as LonLat;
}

export function sliceKm(
  line: Feature<LineString>,
  startKm: number,
  stopKm: number
): Feature<LineString> {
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
  const mono: number[] = sm.map((v, i) => (i === 0 ? v : Math.min(v, mono[i - 1])));
  return mono;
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
  const lenKm = lengthKm(seg);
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
