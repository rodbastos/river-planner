import type { Feature, LineString } from 'geojson';
import type { LonLat, Waypoint } from '../types';

export function exportKml(opts: {
  name: string;
  line: Feature<LineString>;
  putIn?: LonLat | null;
  takeOut?: LonLat | null;
  waypoints?: Waypoint[];
}): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const coords = opts.line.geometry.coordinates
    .map((c) => `${c[0]},${c[1]},0`)
    .join(' ');
  const pt = (n: string, c: LonLat, d?: string) =>
    `<Placemark><name>${n}</name>${d ? `<description>${esc(d)}</description>` : ''}<Point><coordinates>${c[0]},${c[1]},0</coordinates></Point></Placemark>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<name>${esc(opts.name)}</name>
${opts.line.properties?.osmRefined ? '<description>Traçado ajustado com dados © OpenStreetMap contributors (ODbL) https://www.openstreetmap.org/copyright</description>' : ''}
${opts.putIn ? pt('Put-in', opts.putIn) : ''}
${opts.takeOut ? pt('Take-out', opts.takeOut) : ''}
${(opts.waypoints ?? []).map((w, i) => pt(esc(w.note) || `Marcador ${i + 1}`, w.point, w.obs)).join('\n')}
<Placemark><name>${esc(opts.name)}</name>
<Style><LineStyle><color>ff00ffff</color><width>3</width></LineStyle></Style>
<LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString>
</Placemark></Document></kml>`;
}

export function downloadText(filename: string, text: string, mime = 'application/vnd.google-earth.kml+xml') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
