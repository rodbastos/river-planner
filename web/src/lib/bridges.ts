import nearestPointOnLine from '@turf/nearest-point-on-line';
import { point as tpoint } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import type { LonLat } from '../types';
import { corridorBoxes, onlineBridges, type Bounds, type Way } from './osm';
import { hoverDistance, straightKm } from './geo';

export interface BridgeCrossing {
  /** Estável entre buscas: id da way OSM (+ sufixo quando a mesma way cruza 2×). */
  id: string;
  point: LonLat;
  name: string;
  routeKm: number;
}

export async function searchBridges(line: Feature<LineString>, signal: AbortSignal): Promise<BridgeCrossing[]> {
  const ways = await onlineBridges(corridorBoxes(line.geometry.coordinates as LonLat[]), signal);
  return crossings(line, ways);
}

function segHit(a: LonLat, b: LonLat, c: LonLat, d: LonLat): LonLat | null {
  const d1x = b[0] - a[0], d1y = b[1] - a[1], d2x = d[0] - c[0], d2y = d[1] - c[1];
  const den = d1x * d2y - d1y * d2x;
  if (!den) return null;
  const t = ((c[0] - a[0]) * d2y - (c[1] - a[1]) * d2x) / den;
  const u = ((c[0] - a[0]) * d1y - (c[1] - a[1]) * d1x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [a[0] + t * d1x, a[1] + t * d1y];
}

export function crossings(line: Feature<LineString>, ways: Way[]): BridgeCrossing[] {
  const coords = line.geometry.coordinates as LonLat[];
  const segBox = new Array<Bounds>(coords.length - 1);
  for (let i = 1; i < coords.length; i++) {
    const [x1, y1] = coords[i - 1], [x2, y2] = coords[i];
    segBox[i - 1] = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  }
  const bho6 = !!line.properties?.bho6;
  const found: BridgeCrossing[] = [];
  for (const way of ways) {
    const pts = way.geometry.filter((n): n is { lon: number; lat: number } => !!n)
      .map(n => [n.lon, n.lat] as LonLat);
    if (pts.length < 2) continue;
    const wb: Bounds = [
      Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])),
      Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
    const hits: LonLat[] = [];
    for (let i = 0; i < segBox.length; i++) {
      const [w, s, e, n] = segBox[i];
      if (w > wb[2] || e < wb[0] || s > wb[3] || n < wb[1]) continue;
      for (let j = 1; j < pts.length; j++) {
        const hit = segHit(coords[i], coords[i + 1], pts[j - 1], pts[j]);
        if (hit && !hits.some(h => straightKm(h, hit) < 0.03)) hits.push(hit);
      }
    }
    const name = way.tags.name?.trim() || 'Ponte';
    hits.forEach((point, j) => {
      const id = way.id != null
        ? `w${way.id}${hits.length > 1 ? `.${j}` : ''}`
        : `p${point[0].toFixed(5)},${point[1].toFixed(5)}`;
      const np = nearestPointOnLine(line, tpoint(point), { units: 'kilometers' });
      const routeKm = bho6
        ? hoverDistance(line, np.properties!.index, np.geometry.coordinates as LonLat)
        : np.properties!.location;
      const near = found.find(f => straightKm(f.point, point) < 0.03);
      // Travessias sobrepostas (pistas duplas, way repetido): fica a nomeada.
      if (near) {
        if (near.name === 'Ponte' && name !== 'Ponte') { near.name = name; near.id = id; }
        return;
      }
      found.push({ id, point, name, routeKm });
    });
  }
  return found.sort((a, b) => a.routeKm - b.routeKm);
}
