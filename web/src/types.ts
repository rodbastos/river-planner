import type { Feature, LineString, Point } from 'geojson';

export type LonLat = [number, number];

export interface RouteData {
  /** The active route geometry (imported or computed). */
  line: Feature<LineString>;
  /** Total geodesic length in km. */
  lengthKm: number;
  /** Feature name from the source file, if any. */
  name?: string;
  /** Where the geometry came from. */
  source: 'imported' | 'bho6' | 'edited';
}

export interface ElevationProfile {
  /** Distance along the route in km, aligned with `coords`. */
  distKm: number[];
  /** Sampled coordinates along the route. */
  coords: LonLat[];
  /** Original centerline DEM samples, retained in both modes. */
  raw: (number | null)[];
  radiusM?: number;
  minima?: (number | null)[];
  /** Processed elevations (m) — monotonic trend, same length. */
  smooth: number[];
}

export interface RouteMetrics {
  lengthKm: number;
  dropM: number;
  avgSlopeMKm: number;
  startElevM: number | null;
  endElevM: number | null;
  straightKm: number;
  sinuosity: number;
}

export interface TrackImport {
  route: RouteData;
  putIn: Feature<Point> | null;
  takeOut: Feature<Point> | null;
  otherLines: Feature<LineString>[];
}
