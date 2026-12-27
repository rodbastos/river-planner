import { useEffect, useRef, useState } from 'react';
import { Crosshair, Layers, LocateFixed, X, ChevronDown } from 'lucide-react';
import maplibregl from 'maplibre-gl';
import nearestPointOnLine from '@turf/nearest-point-on-line';
import { featureCollection, point as tpoint } from '@turf/helpers';
import { useStore } from '../store';
import { getProvider } from '../lib/basemaps';
import { pointAtKm, sliceKm } from '../lib/geo';
import type { LonLat } from '../types';

const EMPTY = featureCollection([]);
const home: LonLat = [-59.88, -3.15];
const zoom = 10.5;

function frame(map: maplibregl.Map) {
  const { route, putIn, takeOut, selection } = useStore.getState();
  const bounds = new maplibregl.LngLatBounds();
  if (route) {
    const line = selection ? sliceKm(route.line, Math.min(...selection), Math.max(...selection)) : route.line;
    line.geometry.coordinates.forEach(c => bounds.extend(c as LonLat));
  }
  if (!selection) {
    if (putIn) bounds.extend(putIn);
    if (takeOut) bounds.extend(takeOut);
  }
  if (bounds.isEmpty()) map.easeTo({ center: home, zoom, bearing: 0, pitch: 0 });
  else map.fitBounds(bounds, { padding: Math.min(78, map.getContainer().clientHeight / 4), maxZoom: 15 });
}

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
  const picking = useStore(s => s.picking);
  const [layers, setLayers] = useState(false);
  const coords = useRef<HTMLSpanElement>(null);

  // init map once
  useEffect(() => {
    if (!ref.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: ref.current,
      style: getProvider().style({ labels: useStore.getState().showLabels }),
      center: home,
      zoom,
      locale: { 'NavigationControl.ZoomIn': 'Aproximar', 'NavigationControl.ZoomOut': 'Afastar', 'NavigationControl.ResetBearing': 'Orientar para o norte' },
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
      if (st.putIn) pts.push(tpoint(st.putIn, { role: 'putin', label: 'Embarque' }));
      if (st.takeOut) pts.push(tpoint(st.takeOut, { role: 'takeout', label: 'Desembarque' }));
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
    map.on('style.load', () => {
      addAnalysisLayers(map);
      applyData();
    });
    const sub = useStore.subscribe((s, prev) => {
      if (!map.getSource('route')) return;
      if (s.route !== prev.route || s.putIn !== prev.putIn || s.takeOut !== prev.takeOut || s.selection !== prev.selection) {
        applyData();
        if (s.route !== prev.route || s.selection !== prev.selection || !prev.picking) frame(map);
      } else if (s.hoverKm !== prev.hoverKm) {
        (map.getSource('hoverpt') as maplibregl.GeoJSONSource).setData(
          s.route && s.hoverKm != null ? tpoint(pointAtKm(s.route.line, s.hoverKm)) : EMPTY
        );
      }
    });
    map.on('click', e => {
      setLayers(false);
      const target = useStore.getState().picking;
      if (target) useStore.setState({ [target]: e.lngLat.wrap().toArray(), picking: null });
    });
    const readout = ({ lat, lng }: maplibregl.LngLat) => {
      if (coords.current) coords.current.textContent = `${Math.abs(lat).toFixed(5)}° ${lat < 0 ? 'S' : 'N'}   ${Math.abs(lng).toFixed(5)}° ${lng < 0 ? 'O' : 'L'}`;
    };
    readout(map.getCenter());
    map.on('move', () => readout(map.getCenter().wrap()));
    map.on('mouseout', () => useStore.getState().setHoverKm(null));

    // map → chart sync
    map.on('mousemove', (e) => {
      readout(e.lngLat.wrap());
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
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(ref.current);
    return () => { ro.disconnect(); sub(); map.remove(); mapRef.current = null; };
  }, []);

  useEffect(() => {
    const cancel = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setLayers(false); useStore.setState({ picking: null }); }
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);

  // basemap labels toggle → rebuild style keeping camera
  useEffect(() => {
    const map = mapRef.current;
    if (!map || Boolean(map.getLayer('rp-base-labels')) === showLabels) return;
    map.setStyle(getProvider().style({ labels: showLabels }), { diff: false });
  }, [showLabels]);

  return <div className="map" data-picking={!!picking}>
    <div ref={ref} className="h-full w-full" />
    <div className="layers">
      <button className="floating" onClick={() => setLayers(!layers)} aria-expanded={layers}><Layers />Satélite<ChevronDown /></button>
      {layers && <label className="floating"><input type="checkbox" checked={showLabels}
        onChange={e => useStore.getState().setShowLabels(e.target.checked)} />Rótulos do mapa</label>}
    </div>
    <button className="floating locate" title={route ? 'Enquadrar percurso' : 'Centralizar mapa'}
      onClick={() => mapRef.current && frame(mapRef.current)}><LocateFixed /></button>
    {picking && <button className="toast" onClick={() => useStore.setState({ picking: null })}>
      Toque no mapa para marcar o {picking === 'putIn' ? 'embarque' : 'desembarque'}<X /></button>}
    <div className="floating coords"><Crosshair /><span ref={coords} /></div>
  </div>;
}
