import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import nearestPointOnLine from '@turf/nearest-point-on-line';
import { featureCollection, point as tpoint } from '@turf/helpers';
import { useStore } from '../store';
import { getProvider } from '../lib/basemaps';
import { pointAtKm, sliceKm } from '../lib/geo';
import type { LonLat } from '../types';

const EMPTY = featureCollection([]);

function addAnalysisLayers(map: maplibregl.Map) {
  if (map.getSource('route')) return;
  map.addSource('route', { type: 'geojson', data: EMPTY });
  map.addSource('others', { type: 'geojson', data: EMPTY });
  map.addSource('selection', { type: 'geojson', data: EMPTY });
  map.addSource('points', { type: 'geojson', data: EMPTY });
  map.addSource('hoverpt', { type: 'geojson', data: EMPTY });
  map.addSource('kmmarks', { type: 'geojson', data: EMPTY });

  map.addLayer({ id: 'others', type: 'line', source: 'others',
    paint: { 'line-color': '#94a3b8', 'line-width': 2, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'route', type: 'line', source: 'route',
    paint: { 'line-color': '#38bdf8', 'line-width': 3.5 } });
  map.addLayer({ id: 'selection', type: 'line', source: 'selection',
    paint: { 'line-color': '#facc15', 'line-width': 7, 'line-opacity': 0.7 } });
  map.addLayer({ id: 'kmmarks', type: 'symbol', source: 'kmmarks',
    layout: { 'text-field': ['get', 'label'], 'text-size': 11,
      'text-offset': [0.6, 0], 'text-anchor': 'left' },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.2 } });
  map.addLayer({ id: 'kmmarkdots', type: 'circle', source: 'kmmarks',
    paint: { 'circle-radius': 3, 'circle-color': '#fff', 'circle-stroke-color': '#0ea5e9', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'points', type: 'circle', source: 'points',
    paint: {
      'circle-radius': 7, 'circle-stroke-width': 2, 'circle-stroke-color': '#fff',
      'circle-color': ['match', ['get', 'role'], 'putin', '#22c55e', 'takeout', '#ef4444', '#f59e0b'],
    } });
  map.addLayer({ id: 'pointlabels', type: 'symbol', source: 'points',
    layout: { 'text-field': ['get', 'label'], 'text-size': 12,
      'text-offset': [0, -1.2], 'text-anchor': 'bottom' },
    paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 1.2 } });
  map.addLayer({ id: 'hoverpt', type: 'circle', source: 'hoverpt',
    paint: { 'circle-radius': 6, 'circle-color': '#f472b6',
      'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
}

export default function MapView() {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const route = useStore((s) => s.route);
  const showLabels = useStore((s) => s.showLabels);
  const applyingRef = useRef<() => void>(() => {});

  // init map once
  useEffect(() => {
    if (!ref.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: ref.current,
      style: getProvider().style({ labels: useStore.getState().showLabels }),
      center: [-47.9, -15.8],
      zoom: 4,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

    const applyData = () => {
      const st = useStore.getState();
      const src = (id: string) => map.getSource(id) as maplibregl.GeoJSONSource | undefined;
      src('route')?.setData(st.route ? st.route.line : EMPTY);
      src('others')?.setData(featureCollection(st.otherLines));
      const pts = [];
      if (st.putIn) pts.push(tpoint(st.putIn, { role: 'putin', label: 'Put-in' }));
      if (st.takeOut) pts.push(tpoint(st.takeOut, { role: 'takeout', label: 'Take-out' }));
      src('points')?.setData(featureCollection(pts));
      src('selection')?.setData(
        st.route && st.selection
          ? sliceKm(st.route.line, Math.min(...st.selection), Math.max(...st.selection))
          : EMPTY
      );
      src('hoverpt')?.setData(
        st.route && st.hoverKm != null ? tpoint(pointAtKm(st.route.line, st.hoverKm)) : EMPTY
      );
      if (st.route) {
        const marks = [];
        for (let k = 10; k < st.route.lengthKm; k += 10) {
          marks.push(tpoint(pointAtKm(st.route.line, k), { label: `${k} km` }));
        }
        src('kmmarks')?.setData(featureCollection(marks));
      } else {
        src('kmmarks')?.setData(EMPTY);
      }
    };
    applyingRef.current = applyData;

    map.on('load', () => {
      addAnalysisLayers(map);
      applyData();
    });
    map.on('styledata', () => {
      addAnalysisLayers(map);
      applyData();
    });

    // map → chart sync
    map.on('mousemove', (e) => {
      const st = useStore.getState();
      if (!st.route) return;
      const np = nearestPointOnLine(
        st.route.line,
        tpoint([e.lngLat.lng, e.lngLat.lat]),
        { units: 'kilometers' }
      );
      if ((np.properties?.dist ?? Infinity) < 2) {
        st.setHoverKm(np.properties!.location);
      } else if (st.hoverKm !== null) {
        st.setHoverKm(null);
      }
    });

    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; };
  }, []);

  // keep map in sync with store changes
  useEffect(() => {
    const apply = () => {
      const map = mapRef.current;
      if (map && map.isStyleLoaded()) applyingRef.current();
    };
    const sub = useStore.subscribe(apply);
    apply();
    return sub;
  }, []);

  // basemap labels toggle → rebuild style keeping camera
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const center = map.getCenter();
    const zoom = map.getZoom();
    const bearing = map.getBearing();
    const pitch = map.getPitch();
    map.setStyle(getProvider().style({ labels: showLabels }), { diff: false });
    map.once('idle', () => map.jumpTo({ center, zoom, bearing, pitch }));
  }, [showLabels]);

  // fit bounds when route changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !route) return;
    const coords = route.line.geometry.coordinates as LonLat[];
    const b = new maplibregl.LngLatBounds();
    coords.forEach((c) => b.extend(c));
    map.fitBounds(b, { padding: 80, duration: 800 });
  }, [route]);

  return <div ref={ref} className="h-full w-full" />;
}
