import { kml, gpx } from '@tmcw/togeojson';
import length from '@turf/length';
import type { Feature, FeatureCollection, LineString, MultiLineString, Point } from 'geojson';
import type { LonLat, TrackImport, RouteData } from '../types';

export function parseTrackFile(name: string, text: string): TrackImport {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  const err = doc.querySelector('parsererror');
  if (err) throw new Error('Arquivo inválido: não é XML/KML/GPX válido.');

  const lower = name.toLowerCase();
  let fc: FeatureCollection;
  if (lower.endsWith('.gpx') || doc.documentElement.localName === 'gpx') {
    fc = gpx(doc) as FeatureCollection;
  } else {
    fc = kml(doc) as FeatureCollection;
  }

  const lines: Feature<LineString>[] = [];
  const points: Feature<Point>[] = [];

  for (const f of fc.features ?? []) {
    const g = f.geometry;
    if (!g) continue;
    if (g.type === 'LineString') {
      lines.push(f as Feature<LineString>);
    } else if (g.type === 'MultiLineString') {
      // Explode into individual LineStrings
      for (const coords of (g as MultiLineString).coordinates) {
        lines.push({
          type: 'Feature',
          properties: f.properties ?? {},
          geometry: { type: 'LineString', coordinates: coords },
        });
      }
    } else if (g.type === 'Point') {
      points.push(f as Feature<Point>);
    }
  }

  if (!lines.length) throw new Error('Nenhuma linha encontrada no arquivo.');

  // Route = longest line in the file
  const sorted = [...lines].sort(
    (a, b) => length(b, { units: 'kilometers' }) - length(a, { units: 'kilometers' })
  );
  const main = sorted[0];
  const lenKm = length(main, { units: 'kilometers' });

  const route: RouteData = {
    line: main,
    lengthKm: lenKm,
    name: (main.properties?.name as string) ?? undefined,
    source: 'imported',
  };

  // Put-in / take-out heuristics: point names containing embarque/desembarque
  // (or first/last point when exactly two exist).
  const findBy = (re: RegExp) =>
    points.find((p) => re.test(String(p.properties?.name ?? ''))) ?? null;

  let putIn = findBy(/\bembarque|put.?in|in[ií]cio|start/i);
  let takeOut = findBy(/desembarque|take.?out|fim|end/i);
  if (!putIn && !takeOut && points.length === 2) {
    [putIn, takeOut] = points;
  }

  const waypoints = points
    .filter((p) => p !== putIn && p !== takeOut)
    .map((p) => ({
      point: p.geometry.coordinates.slice(0, 2) as LonLat,
      note: String(p.properties?.name ?? ''),
      ...(p.properties?.description ? { obs: String(p.properties.description) } : {}),
    }));

  return { route, putIn, takeOut, otherLines: sorted.slice(1), waypoints };
}

export function parseCoordinates(text: string): [number, number] | null {
  const t = text.trim();
  // Decimal: "lon, lat" / "lat lon" — ambiguous; try "-46.24, -9.77" order-insensitive
  const dec = t.match(/(-?\d+(?:[.,]\d+)?)[ ,;]+(-?\d+(?:[.,]\d+)?)/);
  // DMS: 9°46'20.67"S 46°14'26.52"O  (also N/E/W)
  const dms = [...t.matchAll(/(\d+)[°\s]+(\d+)['\s]+([\d.,]+)["\s]*([NSEWOnsewo])/g)];
  if (dms.length >= 2) {
    const vals = dms.map((m) => {
      const v = parseFloat(m[1]) + parseFloat(m[2]) / 60 + parseFloat(m[3].replace(',', '.')) / 3600;
      return { v: /[SOso]/.test(m[4]) ? -v : v, axis: /[NSns]/.test(m[4]) ? 'lat' : 'lon' };
    });
    const lat = vals.find((v) => v.axis === 'lat')?.v;
    const lon = vals.find((v) => v.axis === 'lon')?.v;
    if (lat != null && lon != null) return [lon, lat];
  }
  if (dec) {
    const a = parseFloat(dec[1].replace(',', '.'));
    const b = parseFloat(dec[2].replace(',', '.'));
    // Brazil heuristic: lon is the more negative / larger magnitude one.
    if (Math.abs(a) > 90 && Math.abs(b) <= 90) return [a, b];
    if (Math.abs(b) > 90 && Math.abs(a) <= 90) return [b, a];
    return [a, b];
  }
  return null;
}
