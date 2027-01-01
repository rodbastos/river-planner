import nearestPointOnLine from '@turf/nearest-point-on-line';
import { point as tpoint } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { hoverDistance } from './geo';
import type { LonLat } from '../types';

/** Posição do marcador ao longo da rota em km (null se a >2 km da linha). */
export function markerKm(line: Feature<LineString>, point: LonLat) {
  const np = nearestPointOnLine(line, tpoint(point), { units: 'kilometers' });
  if ((np.properties?.dist ?? Infinity) > 2) return null;
  return line.properties?.bho6
    ? hoverDistance(line, np.properties!.index, np.geometry.coordinates as LonLat)
    : np.properties!.location;
}
