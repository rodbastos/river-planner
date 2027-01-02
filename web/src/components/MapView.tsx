import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Crosshair, Expand, Layers, Locate, LocateFixed, LocateOff, MapPin, Navigation, WifiOff, X, ChevronDown, Type, Waves, ChartNoAxesCombined } from 'lucide-react';
import maplibregl from 'maplibre-gl';
import nearestPointOnLine from '@turf/nearest-point-on-line';
import { featureCollection, lineString, multiLineString, point as tpoint } from '@turf/helpers';
import { activeImagePoints, loadView, saveView, SLOPE_WINDOWS, useStore } from '../store';
import { useOnline } from '../lib/online';
import { esriCaptureDate, getProvider, listProviders, offlineProvider } from '../lib/basemaps';
import { hoverDistance, pointAtKm, sliceKm, slopeBreaks, slopeFeatures, slopeStretches, SLOPE_BREAKS, SLOPE_COLORS } from '../lib/geo';
import { hydro } from '../lib/hydro';
import { searchBridges } from '../lib/bridges';
import { MAP_ICONS, markerImageId, waypointIcon, type MapIconId } from '../lib/markerIcons';
import type { LonLat, TelemetryStation, Waypoint } from '../types';
import WaypointPopup from './WaypointPopup';
import type { Feature, Point } from 'geojson';

const fmt = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 2 });

// Polígono aproximado do círculo de precisão do GPS (64 pontos).
function accuracyCircle(center: LonLat, radiusM: number) {
  const lat = center[1] * Math.PI / 180;
  const ring: LonLat[] = [];
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * 2 * Math.PI;
    ring.push([
      center[0] + (radiusM * Math.sin(a)) / (111320 * Math.cos(lat)),
      center[1] + (radiusM * Math.cos(a)) / 110574,
    ]);
  }
  return { type: 'Polygon' as const, coordinates: [ring] };
}

const EMPTY = featureCollection([]);
// Glifos locais existem só nas faixas 0-511 e 8192-8447. Um caractere fora
// delas (emoji, →, etc.) pede um .pbf que o servidor responde com o
// index.html — o parser falha e derruba o tile inteiro do source no worker.
const glyphSafe = (s: string) => s.replace(/[^\u0000-\u01FF\u2000-\u20FF]/gu, '·');
// Meandros do Juruá, próximo a Carauari (AM).
const home: LonLat = [-66.802, -4.83];
const zoom = 11.65;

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
  else map.fitBounds(bounds, {
    padding: Math.min(78, map.getContainer().clientHeight / 4),
    maxZoom: 15, linear: true, duration: 550,
  });
}

function riverColor(providerId: string) {
  // Fundo escuro (satélite ou offline) pede rio claro; rasters claros pedem azul.
  return providerId === 'osm' || providerId === 'opentopo' ? '#0065ad' : '#8ee6ff';
}

// Cor compartilhada pelos círculos (sem ícone) e pelos ícones SDF.
const pointColor = ['match', ['get', 'role'], 'putin', '#52e2c0', 'takeout', '#ffbc71',
  ['coalesce', ['get', 'color'], '#f59e0b']] as maplibregl.ExpressionSpecification;

// Cada ícone do lucide é renderizado a SVG, rasterizado em canvas (com margem
// para o halo) e registrado como imagem SDF — `icon-color` tinge pela cor do
// marcador, como o círculo fazia.
async function registerMarkerIcons(map: maplibregl.Map) {
  const px = 64, pad = 10;
  await Promise.all(Object.entries(MAP_ICONS).map(async ([id, { Icon }]) => {
    const name = markerImageId(id as MapIconId);
    if (map.hasImage(name)) return;
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => root.render(<Icon size={px} color="#fff" strokeWidth={2.6} />));
    const svg = host.querySelector('svg')!.outerHTML;
    root.unmount();
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, pad, pad, px - pad * 2, px - pad * 2);
    map.addImage(name, ctx.getImageData(0, 0, px, px), { sdf: true, pixelRatio: 2 });
  }));
}

function addAnalysisLayers(map: maplibregl.Map, providerId: string) {
  if (map.getSource('route')) return;
  map.addSource('hydro', { type: 'geojson', data: EMPTY, attribution: 'Hidrografia: ANA · BHO6' });
  // Layers nascem ocultas — refresh() só as exibe com feições carregadas, o que
  // também esconde o crédito "Hidrografia" quando não há rios na viewport.
  map.addLayer({ id: 'hydro', type: 'line', source: 'hydro',
    layout: { visibility: 'none' },
    paint: { 'line-color': riverColor(providerId), 'line-opacity': 0.85,
      'line-width': ['match', ['get', 'rank'], 2, 2.5, 1, 1.6, 0.9] } });
  map.addSource('candidate', { type: 'geojson', data: EMPTY });
  map.addSource('snap', { type: 'geojson', data: EMPTY });
  map.addSource('route', { type: 'geojson', data: EMPTY,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' });
  // tolerance: 0 — o geojson-vt descarta do tile qualquer LineString mais curta que
  // tolerance/(2^z·extent) (~29 km/2^z com os defaults). Fatias da rota (trechos de
  // declividade, seleção, upstream) têm dezenas de metros e sumiam em zoom aberto.
  map.addSource('upstream', { type: 'geojson', data: EMPTY, tolerance: 0 });
  map.addSource('slope', { type: 'geojson', data: EMPTY, tolerance: 0,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' });
  map.addSource('others', { type: 'geojson', data: EMPTY });
  map.addSource('selection', { type: 'geojson', data: EMPTY, tolerance: 0 });
  map.addSource('points', { type: 'geojson', data: EMPTY });
  map.addSource('hoverpt', { type: 'geojson', data: EMPTY });
  map.addSource('kmmarks', { type: 'geojson', data: EMPTY });
  map.addSource('telemetry', { type: 'geojson', data: EMPTY, tolerance: 0,
    attribution: 'Telemetria: ANA · Hidro' });
  // Sem crédito fixo de fotos — autor/licença de cada imagem já vão no popup e
  // no lightbox; o rodapé não deve citar dado que não está na tela.
  map.addSource('photos', { type: 'geojson', data: EMPTY, tolerance: 0 });
  map.addSource('gps', { type: 'geojson', data: EMPTY, tolerance: 0 });

  map.addLayer({ id: 'others', type: 'line', source: 'others',
    paint: { 'line-color': '#94a3b8', 'line-width': 2, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'route', type: 'line', source: 'route',
    paint: { 'line-color': '#38bdf8', 'line-width': 3.5 } });
  map.addLayer({ id: 'slope', type: 'line', source: 'slope',
    paint: { 'line-width': 5.5, 'line-color': ['match', ['get', 'band'],
      0, SLOPE_COLORS[0], 1, SLOPE_COLORS[1], 2, SLOPE_COLORS[2], 3, SLOPE_COLORS[3],
      SLOPE_COLORS[4]] as maplibregl.ExpressionSpecification } });
  map.addLayer({ id: 'upstream', type: 'line', source: 'upstream',
    paint: { 'line-color': '#ff9b32', 'line-width': 5, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'selection', type: 'line', source: 'selection',
    paint: { 'line-color': '#facc15', 'line-width': 7, 'line-opacity': 0.7 } });
  map.addLayer({ id: 'candidate', type: 'line', source: 'candidate',
    paint: { 'line-color': ['get', 'color'], 'line-width': 5 } });
  map.addLayer({ id: 'hydro-labels', type: 'symbol', source: 'hydro',
    filter: ['has', 'name'],
    layout: { visibility: 'none', 'symbol-placement': 'line', 'symbol-spacing': 300,
      'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'],
      'text-size': ['match', ['get', 'rank'], 2, 15, 1, 13, 11],
      'text-max-angle': 45, 'text-padding': 5 },
    paint: { 'text-color': '#cbf5ff', 'text-halo-color': '#062d40', 'text-halo-width': 1.8 } });
  map.addLayer({ id: 'flow', type: 'symbol', source: 'candidate',
    layout: { 'symbol-placement': 'line', 'symbol-spacing': 65, 'text-field': '›',
      'text-font': ['Noto Sans Regular'],
      'text-keep-upright': false, 'text-size': 22, 'text-allow-overlap': true },
    paint: { 'text-color': '#092b2b' } });
  map.addLayer({ id: 'offset', type: 'line', source: 'snap',
    filter: ['==', '$type', 'LineString'],
    paint: { 'line-color': '#fff', 'line-width': 2, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'snap', type: 'circle', source: 'snap',
    filter: ['==', '$type', 'Point'],
    paint: { 'circle-color': '#102733', 'circle-radius': 5, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'kmmarks', type: 'symbol', source: 'kmmarks',
    layout: { 'text-field': ['get', 'label'], 'text-size': 11,
      'text-font': ['Noto Sans Regular'],
      'text-offset': [0.6, 0], 'text-anchor': 'left' },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.2 } });
  map.addLayer({ id: 'kmmarkdots', type: 'circle', source: 'kmmarks',
    paint: { 'circle-radius': 3, 'circle-color': '#fff', 'circle-stroke-color': '#0ea5e9', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'points', type: 'circle', source: 'points',
    // Pontos com ícone são desenhados pela 'pointicons' — o círculo fica só
    // para marcadores sem ícone escolhido.
    filter: ['!', ['has', 'icon']],
    paint: {
      'circle-radius': 7, 'circle-stroke-width': 2, 'circle-stroke-color': '#fff',
      'circle-color': pointColor,
    } });
  map.addLayer({ id: 'pointicons', type: 'symbol', source: 'points',
    filter: ['has', 'icon'],
    layout: { 'icon-image': ['get', 'icon'], 'icon-size': 1,
      'icon-allow-overlap': true, 'icon-ignore-placement': true },
    paint: { 'icon-color': pointColor, 'icon-halo-color': '#102733', 'icon-halo-width': 1.4 } });
  map.addLayer({ id: 'pointlabels', type: 'symbol', source: 'points',
    layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-max-width': 9,
      'text-font': ['Noto Sans Regular'],
      'text-offset': [0, -1.7], 'text-anchor': 'bottom' },
    paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 1.2 } });
  map.addLayer({ id: 'hoverpt', type: 'circle', source: 'hoverpt',
    paint: { 'circle-radius': 6, 'circle-color': '#f472b6',
      'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  // Ligação tracejada da estação selecionada ao ponto mais próximo da rota.
  map.addLayer({ id: 'telemetry-link', type: 'line', source: 'telemetry',
    filter: ['==', '$type', 'LineString'],
    paint: { 'line-color': '#f0abfc', 'line-width': 2, 'line-dasharray': [2.5, 2],
      'line-opacity': 0.9 } });
  map.addLayer({ id: 'telemetry-link-label', type: 'symbol', source: 'telemetry',
    filter: ['==', '$type', 'LineString'],
    layout: { 'symbol-placement': 'line', 'text-field': ['get', 'label'], 'text-size': 12,
      'text-font': ['Noto Sans Regular'] },
    paint: { 'text-color': '#f5d0fe', 'text-halo-color': '#1f1530', 'text-halo-width': 1.4 } });
  map.addLayer({ id: 'telemetry-sel', type: 'circle', source: 'telemetry',
    filter: ['==', '$type', 'Point'],
    paint: { 'circle-radius': 12, 'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-color': '#f0abfc', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'telemetry', type: 'circle', source: 'telemetry',
    filter: ['==', '$type', 'Point'],
    paint: { 'circle-radius': 8, 'circle-color': '#f0abfc',
      'circle-stroke-color': '#fff', 'circle-stroke-width': 1.8 } });
  map.addLayer({ id: 'telemetry-labels', type: 'symbol', source: 'telemetry',
    filter: ['==', '$type', 'Point'],
    layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-max-width': 10,
      'text-font': ['Noto Sans Regular'],
      'text-offset': [0, 1.6], 'text-anchor': 'top', 'text-allow-overlap': true },
    paint: { 'text-color': '#f0abfc', 'text-halo-color': '#1f1530', 'text-halo-width': 1.4 } });
  // Ícone de câmera (SDF, mesmo pipeline dos marcadores) no lugar do círculo —
  // o hit-test continua na layer 'photos'.
  map.addLayer({ id: 'photos', type: 'symbol', source: 'photos',
    layout: { 'icon-image': markerImageId('photo'), 'icon-size': 0.7,
      'icon-allow-overlap': true, 'icon-ignore-placement': true },
    paint: { 'icon-color': '#c4b5fd', 'icon-halo-color': '#102733', 'icon-halo-width': 1.4 } });
  map.addLayer({ id: 'gps-accuracy', type: 'fill', source: 'gps',
    filter: ['==', '$type', 'Polygon'],
    paint: { 'fill-color': '#38bdf8', 'fill-opacity': 0.15 } });
  map.addLayer({ id: 'gps', type: 'circle', source: 'gps',
    filter: ['==', '$type', 'Point'],
    paint: { 'circle-radius': 8, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5,
      'circle-color': ['case', ['get', 'stale'], '#94a3b8', '#0284c7'] } });
}

export default function MapView({ mapRef }: { mapRef: React.MutableRefObject<maplibregl.Map | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const route = useStore((s) => s.route);
  const showLabels = useStore((s) => s.showLabels);
  const profile = useStore((s) => s.profile);
  const slopeLayer = useStore((s) => s.slopeLayer);
  const markers = useStore((s) => s.markers);
  const picking = useStore(s => s.picking);
  const notice = useStore(s => !s.sidebarOpen && (s.profileLoading ? 'Extraindo perfil…' : s.profileError));
  const providerId = useStore(s => s.providerId);
  const readOnly = useStore(s => s.readOnly);
  const offlineMap = useStore(s => !!s.offlineHydro);
  const provider = offlineMap ? offlineProvider : getProvider(providerId);
  const basemaps = listProviders();
  const lastProvider = useRef(provider);
  const [layers, setLayers] = useState(false);
  const rivers = useStore(s => s.rivers);
  const [layerStatus, setLayerStatus] = useState('');
  const [layerError, setLayerError] = useState('');
  const online = useOnline();
  const [offlineTip, setOfflineTip] = useState(false);
  const coords = useRef<HTMLSpanElement>(null);
  const [captureDate, setCaptureDate] = useState<{ label: string;
    hydro?: { cota: number | null; vazao: number | null } | null } | null>(null);
  const [dateUnknown, setDateUnknown] = useState(false);
  const [gps, setGps] = useState<'off' | 'on' | 'denied' | 'unavailable'>('off');
  const [gpsStale, setGpsStale] = useState(false);
  const [gpsFollow, setGpsFollow] = useState(true);
  const [gpsMenu, setGpsMenu] = useState(false);
  const following = useRef(true);
  // moveend disparado por um recentrar do "seguir" não vira visão persistida.
  const followEase = useRef(false);
  const watch = useRef<number | null>(null);
  const staleTimer = useRef<number | null>(null);
  const gpsPos = useRef<LonLat | null>(null);

  // GPS: watchPosition com botão de ligar/desligar. Posição e precisão vão
  // para o source 'gps'; arrastar o mapa sai do modo acompanhar sem desligar.
  // Nada é gravado ou enviado — a posição só existe na tela.
  const releaseFollow = () => { following.current = false; setGpsFollow(false); };

  function stopGps() {
    const map = mapRef.current;
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
    watch.current = null;
    if (staleTimer.current != null) window.clearInterval(staleTimer.current);
    staleTimer.current = null;
    gpsPos.current = null;
    following.current = false;
    followEase.current = false;
    (map?.getSource('gps') as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY);
    setGps('off');
    setGpsStale(false);
    setGpsFollow(false);
    setGpsMenu(false);
  }

  // follow=true: a câmera acompanha a posição; false: só mostra o ponto.
  // Com o GPS já ligado, troca o modo sem reiniciar o watch.
  function startGps(follow: boolean) {
    const map = mapRef.current;
    if (!map) return;
    if (watch.current != null) {
      if (follow) {
        following.current = true;
        setGpsFollow(true);
        if (gpsPos.current) {
          followEase.current = true;
          map.easeTo({ center: gpsPos.current, zoom: Math.max(map.getZoom(), 14.5) });
        }
      } else releaseFollow();
      return;
    }
    if (!('geolocation' in navigator) || !window.isSecureContext) {
      setGps('unavailable');
      return;
    }
    let lastFix = 0;
    let firstFix = true;
    following.current = follow;
    setGpsFollow(follow);
    const paint = (stale: boolean) => {
      const p = gpsPos.current;
      const src = map.getSource('gps') as maplibregl.GeoJSONSource | undefined;
      src?.setData(featureCollection<GeoJSON.Geometry>(p ? [
        { type: 'Feature', geometry: accuracyCircle(p, lastAcc.current), properties: {} },
        tpoint(p, { stale }),
      ] : []));
    };
    const lastAcc = { current: 0 };
    watch.current = navigator.geolocation.watchPosition(pos => {
      lastFix = pos.timestamp;
      lastAcc.current = pos.coords.accuracy ?? 0;
      gpsPos.current = [pos.coords.longitude, pos.coords.latitude];
      paint(false);
      setGps('on');
      setGpsStale(false);
      if (following.current) {
        if (firstFix) {
          followEase.current = true;
          map.easeTo({ center: gpsPos.current, zoom: Math.max(map.getZoom(), 14.5) });
        } else {
          // Só recentra quando a posição se afasta do centro — parado, o jitter
          // do GPS não fica "respirando" na câmera nem disparando recargas.
          // O zoom nunca entra no easeTo: o do usuário é preservado.
          const el = map.getContainer();
          const p = map.project(gpsPos.current);
          if (Math.abs(p.x - el.clientWidth / 2) > el.clientWidth * 0.15 ||
              Math.abs(p.y - el.clientHeight / 2) > el.clientHeight * 0.15) {
            followEase.current = true;
            map.easeTo({ center: gpsPos.current });
          }
        }
      }
      firstFix = false;
    }, err => {
      setGps(err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable');
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
    // Leitura parou de chegar (túnel, GPS em espera) → ponto fica cinza.
    staleTimer.current = window.setInterval(() => {
      if (lastFix && Date.now() - lastFix > 20000) { paint(true); setGpsStale(true); }
    }, 5000);
  }

  // Encerra o GPS ao desmontar ou trocar de expedição.
  useEffect(() => stopGps, [route]);

  // Arrastar o mapa sai do "acompanhar" até o usuário recentralizar.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const off = () => releaseFollow();
    map.on('dragstart', off);
    return () => { map.off('dragstart', off); };
  }, []);

  // init map once
  useEffect(() => {
    if (!ref.current || mapRef.current) return;
    // Expedição aberta por link (/e/:id) ignora a visão persistida — ela é da
    // sessão anterior. Sem savedView o primeiro resize enquadra o traçado.
    const savedView = useStore.getState().expedition ? null : loadView();
    const map = new maplibregl.Map({
      container: ref.current,
      style: provider.style(),
      center: savedView?.center ?? home,
      zoom: savedView?.zoom ?? zoom,
      bearing: savedView?.bearing ?? 0,
      pitch: savedView?.pitch ?? 0,
      locale: { 'NavigationControl.ZoomIn': 'Aproximar', 'NavigationControl.ZoomOut': 'Afastar', 'NavigationControl.ResetBearing': 'Orientar para o norte' },
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

    const applySlope = () => {
      const st = useStore.getState();
      const on = st.slopeLayer && st.route && st.profile;
      (map.getSource('slope') as maplibregl.GeoJSONSource | undefined)?.setData(
        on ? slopeFeatures(st.route!.line, st.profile!, st.slopeWindowKm, st.slopeScale) : EMPTY);
      // O MapLibre só exibe o crédito de um source com layer visível — esconder
      // as vazias evita atribuir dado que não está na tela.
      if (map.getLayer('slope')) map.setLayoutProperty('slope', 'visibility', on ? 'visible' : 'none');
      if (map.getLayer('route')) map.setLayoutProperty('route', 'visibility', st.route && !on ? 'visible' : 'none');
    };
    const applyData = () => {
      const st = useStore.getState();
      const src = (id: string) => map.getSource(id) as maplibregl.GeoJSONSource | undefined;
      src('route')?.setData(st.route?.line ?? EMPTY);
      const turn = st.route?.line.properties?.bho6?.upstreamFromKm;
      src('upstream')?.setData(st.route && turn != null ? sliceKm(st.route.line, turn, st.route.lengthKm) : EMPTY);
      src('others')?.setData(featureCollection(st.otherLines));
      const choice = st.choice ?? [];
      src('candidate')?.setData(featureCollection(choice.map((c, i) =>
        lineString(c.line, { color: i ? '#ffbc71' : '#52e2c0' }))));
      src('snap')?.setData({ type: 'FeatureCollection', features: choice.flatMap((c, i) =>
        [tpoint(c.point), lineString([i ? st.takeOut! : st.putIn!, c.point])]) });
      const pts = [];
      if (st.putIn) pts.push(tpoint(st.putIn,
        { role: 'putin', label: 'Put-in', icon: markerImageId('putin') }));
      if (st.takeOut) pts.push(tpoint(st.takeOut,
        { role: 'takeout', label: 'Take-out', icon: markerImageId('takeout') }));
      if (st.markers) st.waypoints.forEach((w, i) => {
        const icon = waypointIcon(w);
        pts.push(tpoint(w.point, { role: 'waypoint', label: glyphSafe(w.note || `${i + 1}`),
          wpid: w.id, color: w.color, ...(icon ? { icon: markerImageId(icon) } : {}) }));
      });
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
      applyTelemetry();
      applyImages();
      applySlope();
    };
    const applyTelemetry = () => {
      const st = useStore.getState();
      const feats: Feature[] = [];
      const s = st.chartMode === 'telemetry'
        ? st.telemetryStations?.find(s => s.code === st.stationCode)
        : undefined;
      if (s) {
        feats.push(tpoint(s.point, { code: s.code, sel: true, label: glyphSafe(s.name) }));
        if (st.route) {
          feats.push(lineString(
            [s.point, pointAtKm(st.route.line, Math.min(s.routeKm, st.route.lengthKm))],
            { label: `${s.distKm.toLocaleString('pt-BR')} km` }));
        }
      }
      (map.getSource('telemetry') as maplibregl.GeoJSONSource | undefined)?.setData(featureCollection(feats));
      // Crédito "Telemetria: ANA · Hidro" só com a estação desenhada no mapa.
      const vis = feats.length ? 'visible' : 'none';
      for (const id of ['telemetry', 'telemetry-sel', 'telemetry-labels', 'telemetry-link', 'telemetry-link-label'])
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
    };
    const applyImages = () => {
      const st = useStore.getState();
      const feats: Feature[] = [];
      if (st.chartMode === 'images' && st.chartOpen && st.images) {
        const wids = new Set(st.waypoints.map(w => w.id));
        const pointFilter = activeImagePoints(st);
        for (const p of st.images) {
          if (pointFilter && !pointFilter.has(p.wpid ?? '')) continue;
          if (st.imageSources.size && !st.imageSources.has(p.source)) continue;
          // Foto na coordenada de um marcador: sem ponto próprio — o thumbnail
          // aparece no popup do marcador em vez de um dot sobreposto.
          if (p.wpid && wids.has(p.wpid) && p.dist < 15) continue;
          const wlabel = p.wpid === 'putin' ? 'Put-in'
            : p.wpid === 'takeout' ? 'Take-out'
            : st.waypoints.find(w => w.id === p.wpid)?.note ?? '';
          feats.push(tpoint(p.point, {
            wlabel, name: p.name, thumb: p.thumb, page: p.page, date: p.date ?? '',
            dist: Math.round(p.dist), license: p.license ?? '', artist: p.artist ?? '' }));
        }
      }
      (map.getSource('photos') as maplibregl.GeoJSONSource | undefined)?.setData(featureCollection(feats));
    };
    map.on('style.load', () => {
      void registerMarkerIcons(map);
      addAnalysisLayers(map, lastProvider.current.id);
      applyData();
    });
    const sub = useStore.subscribe((s, prev) => {
      if (!map.getSource('route')) return;
      if (s.mapTarget && s.mapTarget !== prev.mapTarget) {
        releaseFollow();
        map.easeTo({ center: s.mapTarget.point, zoom: Math.max(map.getZoom(), 14), duration: 550 });
      }
      if (s.choice !== prev.choice || s.route !== prev.route || s.putIn !== prev.putIn || s.takeOut !== prev.takeOut || s.selection !== prev.selection || s.waypoints !== prev.waypoints || s.markers !== prev.markers) {
        applyData();
        if (s.choice && s.choice !== prev.choice) {
          releaseFollow();
          map.easeTo({ center: s.choice[s.focusPoint].point, zoom: 15 });
        } else if (s.route !== prev.route || s.selection !== prev.selection || (s.waypoints === prev.waypoints && !prev.picking)) {
          releaseFollow();
          frame(map);
        }
      } else if (s.hoverKm !== prev.hoverKm) {
        (map.getSource('hoverpt') as maplibregl.GeoJSONSource).setData(
          s.route && s.hoverKm != null ? tpoint(pointAtKm(s.route.line, s.hoverKm)) : EMPTY
        );
      }
      if (s.picking !== prev.picking) {
        (map.getSource('hoverpt') as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY);
      }
      if (s.profile !== prev.profile || s.slopeLayer !== prev.slopeLayer ||
          s.slopeScale !== prev.slopeScale || s.slopeWindowKm !== prev.slopeWindowKm) applySlope();
      if (s.telemetryStations !== prev.telemetryStations || s.stationCode !== prev.stationCode ||
          s.chartMode !== prev.chartMode) applyTelemetry();
      if (s.images !== prev.images || s.imagePoints !== prev.imagePoints ||
          s.imageSources !== prev.imageSources ||
          s.chartMode !== prev.chartMode || s.chartOpen !== prev.chartOpen ||
          s.waypoints !== prev.waypoints) applyImages();
    });
    const waypointAt = (p: maplibregl.PointLike) => {
      const hit = map.getLayer('points') &&
        map.queryRenderedFeatures(p, { layers: ['points', 'pointicons'] })
        .find(f => f.properties?.role === 'waypoint');
      return hit && useStore.getState().waypoints.find(x => x.id === hit.properties?.wpid);
    };
    const openWaypointPopup = (w: Waypoint) => {
      const el = document.createElement('div');
      const pop = new maplibregl.Popup({ closeButton: false, className: 'marker-pop', offset: 18, maxWidth: '300px' })
        .setLngLat(w.point).setDOMContent(el).addTo(map);
      const root = createRoot(el);
      root.render(<WaypointPopup wpid={w.id} close={() => pop.remove()} />);
      pop.on('close', () => window.setTimeout(() => root.unmount()));
    };
    map.on('click', e => {
      setLayers(false);
      setGpsMenu(false);
      const st = useStore.getState();
      const target = st.picking;
      if (target && !st.readOnly) {
        const point = e.lngLat.wrap().toArray() as LonLat;
        if (target === 'putIn') st.setPutIn(point);
        else if (target === 'takeOut') st.setTakeOut(point);
        else {
          st.addWaypoint(point);
          // Abre o mini-editor no marcador recém-criado — nome, cor e ícone
          // já na hora. A inserção segue ativa para novos pontos.
          const ws = useStore.getState().waypoints;
          const w = ws[ws.length - 1];
          if (w) openWaypointPopup(w);
        }
        if (target !== 'waypoint' && window.matchMedia('(max-width: 760px)').matches) st.setSidebarOpen(true);
        return;
      }
      const photo = map.getLayer('photos') &&
        map.queryRenderedFeatures(e.point, { layers: ['photos'] })[0];
      if (photo) {
        const p = photo.properties!;
        const esc = (s: unknown) => String(s ?? '')
          .replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
        const dist = p.dist >= 950 ? `${(p.dist / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`
          : `${p.dist} m`;
        const date = p.date ? (p.date.length === 4 ? p.date : p.date.split('-').reverse().join('/')) : '';
        new maplibregl.Popup({ closeButton: false, className: 'marker-pop photo-pop', offset: 14, maxWidth: '280px' })
          .setLngLat((photo.geometry as Point).coordinates as LonLat)
          .setHTML(`<a href="${esc(p.page)}" target="_blank" rel="noopener noreferrer">` +
            `<img src="${esc(p.thumb)}" alt="" loading="lazy"/></a><b>${esc(p.name)}</b><br/>` +
            [p.wlabel && `Ponto: ${esc(p.wlabel)}`, dist, date && `Foto: ${date}`,
              p.license && esc(p.license)].filter(Boolean).join(' · '))
          .addTo(map);
        return;
      }
      const tel = map.getLayer('telemetry') &&
        map.queryRenderedFeatures(e.point, { layers: ['telemetry'] })[0]?.properties?.code;
      if (tel) {
        st.setChartMode('telemetry');
        st.setChartOpen(true);
        st.selectStation(tel);
        return;
      }
      const w = waypointAt(e.point);
      if (w) openWaypointPopup(w);
    });
    // Botão direito num marcador abre o mesmo popup do clique — no modo de
    // inserção o botão esquerdo só cria pontos novos.
    map.on('contextmenu', e => {
      const w = waypointAt(e.point);
      if (!w) return;
      e.preventDefault();
      openWaypointPopup(w);
    });
    const readout = ({ lat, lng }: maplibregl.LngLat) => {
      if (coords.current) coords.current.textContent = `${Math.abs(lat).toFixed(5)}° ${lat < 0 ? 'S' : 'N'}   ${Math.abs(lng).toFixed(5)}° ${lng < 0 ? 'O' : 'L'}`;
    };
    readout(map.getCenter());
    map.on('move', () => readout(map.getCenter().wrap()));
    map.on('moveend', () => {
      if (followEase.current) { followEase.current = false; return; }
      saveView({
        center: map.getCenter().wrap().toArray() as LonLat,
        zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(),
      });
    });
    map.on('mouseout', () => {
      useStore.getState().setHoverKm(null);
      (map.getSource('hoverpt') as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY);
    });

    // map → chart sync
    map.on('mousemove', (e) => {
      readout(e.lngLat.wrap());
      const st = useStore.getState();
      const overMarker = !st.picking && (
        (!!map.getLayer('points') &&
          map.queryRenderedFeatures(e.point, { layers: ['points', 'pointicons'] })
          .some(f => f.properties?.role === 'waypoint')) ||
        (!!map.getLayer('telemetry') &&
          map.queryRenderedFeatures(e.point, { layers: ['telemetry'] }).length > 0) ||
        (!!map.getLayer('photos') &&
          map.queryRenderedFeatures(e.point, { layers: ['photos'] }).length > 0));
      map.getCanvas().style.cursor = overMarker ? 'pointer' : '';
      // Inserção de ponto: o clique cria no cursor — o ponto guia acompanha o
      // mouse (mesma coordenada do clique, com wrap) em vez de travar na rota.
      if (st.picking) {
        (map.getSource('hoverpt') as maplibregl.GeoJSONSource | undefined)
          ?.setData(tpoint(e.lngLat.wrap().toArray() as LonLat));
        if (st.hoverKm !== null) st.setHoverKm(null);
        return;
      }
      if (!st.route) return;
      const np = nearestPointOnLine(
        st.route.line,
        tpoint([e.lngLat.lng, e.lngLat.lat]),
        { units: 'kilometers' }
      );
      if ((np.properties?.dist ?? Infinity) < 2) {
        st.setHoverKm(st.route.line.properties?.bho6
          ? hoverDistance(st.route.line, np.properties!.index, np.geometry.coordinates as LonLat)
          : np.properties!.location);
      } else if (st.hoverKm !== null) {
        st.setHoverKm(null);
      }
    });

    mapRef.current = map;
    let firstResize = true;
    const ro = new ResizeObserver(() => {
      map.resize();
      // Só a notificação inicial enquadra a rota restaurada (sem savedView);
      // resizes seguintes (abrir/fechar painéis, janela) mantêm a visão.
      if (!firstResize) return;
      firstResize = false;
      if (savedView == null && useStore.getState().route) frame(map);
    });
    ro.observe(ref.current);
    return () => { ro.disconnect(); sub(); map.remove(); mapRef.current = null; };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || provider.id !== 'esri') return;
    let timer: number;
    let request: AbortController | undefined;
    const cancel = () => {
      window.clearTimeout(timer);
      request?.abort();
      setCaptureDate(null);
      setDateUnknown(false);
    };
    // No movestart só aborta a busca pendente — a última data fica na tela até
    // a nova chegar; apagar antes fazia o texto piscar a cada recentrar do GPS.
    const abort = () => {
      window.clearTimeout(timer);
      request?.abort();
    };
    const refresh = () => {
      cancel();
      timer = window.setTimeout(async () => {
        request = new AbortController();
        const { signal } = request;
        const { lng, lat } = map.getCenter().wrap();
        const date = await esriCaptureDate(lng, lat, map.getZoom(), signal).catch(() => null);
        if (signal.aborted) return;
        if (!date) { setCaptureDate(null); setDateUnknown(true); return; }
        setDateUnknown(false);
        // Vazão/cota do dia: estação selecionada ou a mais próxima do centro.
        const st = useStore.getState();
        let code = st.stationCode;
        if (!code && st.telemetryStations?.length) {
          let best: TelemetryStation | null = null, bd = Infinity;
          for (const s of st.telemetryStations) {
            const dd = (s.point[0] - lng) ** 2 + (s.point[1] - lat) ** 2;
            if (dd < bd) { bd = dd; best = s; }
          }
          code = best?.code ?? null;
        }
        const hydro = code ? await st.fetchTelemetryAt(code, date.iso) : null;
        if (!signal.aborted) setCaptureDate({ label: date.label, hydro });
      }, 350);
    };
    map.on('movestart', abort);
    map.on('moveend', refresh);
    refresh();
    return () => {
      map.off('movestart', abort);
      map.off('moveend', refresh);
      cancel();
    };
  }, [mapRef, provider.id]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = () => map.getSource('hydro') as maplibregl.GeoJSONSource | undefined;
    let serial = 0;
    let statusTimer: number | undefined;
    const refresh = async () => {
      const id = ++serial;
      window.clearTimeout(statusTimer);
      const st = useStore.getState();
      // Pacote offline: a hidrografia do corredor baixada é a base do mapa —
      // sempre visível, sem chamada de rede.
      if (st.offlineHydro) {
        const has = st.offlineHydro.features.length > 0 ? 'visible' : 'none';
        if (map.getLayer('hydro')) map.setLayoutProperty('hydro', 'visibility', has);
        if (map.getLayer('hydro-labels')) map.setLayoutProperty('hydro-labels', 'visibility', has);
        source()?.setData(st.offlineHydro);
        setLayerStatus('');
        return;
      }
      if (map.getLayer('hydro')) map.setLayoutProperty('hydro', 'visibility', rivers ? 'visible' : 'none');
      if (map.getLayer('hydro-labels')) map.setLayoutProperty('hydro-labels', 'visibility', showLabels ? 'visible' : 'none');
      if (!rivers && !showLabels) {
        source()?.setData(EMPTY);
        setLayerStatus('');
        return;
      }
      const b = map.getBounds();
      // Só mostra "Carregando rios…" se a busca demorar — carregamento rápido
      // fazia o texto piscar a cada moveend (seguir-GPS recentra sem parar).
      statusTimer = window.setTimeout(() => {
        if (id === serial) setLayerStatus('Carregando rios…');
      }, 600);
      try {
        const { named, unnamed } = await hydro('view', {
          bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], zoom: map.getZoom(), labelsOnly: !rivers,
        });
        if (id !== serial) return;
        // Separate features let MapLibre join adjacent reaches with the same label.
        const fc = { type: 'FeatureCollection' as const, features: [
          ...named.map(({ line, name, rank }) => lineString(line, { name: glyphSafe(name), rank })),
          ...unnamed.flatMap((lines, rank) => lines.length ? [multiLineString(lines, { rank })] : []),
        ] };
        source()?.setData(fc);
        // Sem feições na viewport as layers ficam ocultas — o crédito
        // "Hidrografia: ANA · BHO6" sai junto (source não é "used").
        if (map.getLayer('hydro'))
          map.setLayoutProperty('hydro', 'visibility', rivers && fc.features.length ? 'visible' : 'none');
        if (map.getLayer('hydro-labels'))
          map.setLayoutProperty('hydro-labels', 'visibility', showLabels && fc.features.length ? 'visible' : 'none');
        window.clearTimeout(statusTimer);
        setLayerStatus('');
      } catch {
        window.clearTimeout(statusTimer);
        if (id === serial) setLayerStatus('Rede BHO6 indisponível');
      }
    };
    map.on('moveend', refresh);
    map.on('style.load', refresh);
    if (source()) void refresh();
    return () => {
      serial++;
      window.clearTimeout(statusTimer);
      map.off('moveend', refresh);
      map.off('style.load', refresh);
    };
  }, [rivers, showLabels]);

  // Pontes sobre a rota (OSM): detecção automática — travessias viram
  // marcadores comuns (origin 'bridge'); o dedupe por ref evita duplicatas.
  useEffect(() => {
    let serial = 0;
    let ctrl: AbortController | undefined;
    let retry = 0;
    const refresh = async (attempt = 0) => {
      const id = ++serial;
      ctrl?.abort();
      const st = useStore.getState();
      // Visitante pelo link: nunca dispara buscas/edições automáticas.
      if (!st.route || st.readOnly) return;
      ctrl = new AbortController();
      setLayerStatus('Buscando pontes no OSM…');
      try {
        const found = await searchBridges(st.route.line, ctrl.signal);
        if (id !== serial) return;
        st.addBridges(found);
        setLayerStatus('');
        setLayerError('');
      } catch {
        if (id !== serial) return;
        // Mirrors públicos respondem "too busy" sob carga — uma nova
        // tentativa em ~20 s recupera a maioria das falhas transitórias.
        if (!attempt) {
          setLayerStatus('OSM ocupado — nova tentativa em instantes…');
          retry = window.setTimeout(() => void refresh(1), 20_000);
        } else {
          setLayerStatus('');
          setLayerError('OpenStreetMap indisponível — pontes não foram detectadas.');
        }
      }
    };
    void refresh();
    return () => { serial++; ctrl?.abort(); window.clearTimeout(retry); };
  }, [route]);

  useEffect(() => {
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setLayers(false);
      setGpsMenu(false);
      useStore.setState({ picking: null });
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);

  // Swap only the background, keeping BHO6 data and labels in place.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const prev = lastProvider.current;
    if (prev === provider) return;
    const swap = () => {
      const previous = prev.style();
      const next = provider.style();
      for (const layer of previous.layers) if (map.getLayer(layer.id)) map.removeLayer(layer.id);
      for (const id of Object.keys(previous.sources)) if (map.getSource(id)) map.removeSource(id);
      for (const [id, source] of Object.entries(next.sources)) map.addSource(id, source);
      for (const layer of next.layers) map.addLayer(layer, 'hydro');
      map.setPaintProperty('hydro', 'line-color', riverColor(provider.id));
      lastProvider.current = provider;
    };
    if (map.getLayer('hydro')) swap();
    else map.once('style.load', swap);
    return () => { map.off('style.load', swap); };
  }, [provider]);

  return <div className="map" data-picking={!!picking}>
    <div ref={ref} className="h-full w-full" />
    <div className="layers floating" data-open={layers}>
      <button onClick={() => setLayers(!layers)} aria-expanded={layers}><Layers />Camadas<ChevronDown /></button>
      {layers && <div className="layer-panel">
        {offlineMap
          ? <p className="layer-row">Mapa offline — hidrografia BHO6 do corredor baixada.</p>
          : <label className="layers-base">Mapa base
            <select value={providerId} onChange={e => useStore.setState({ providerId: e.target.value })}>
              {basemaps.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>}
        <label className="layer-row"><Type />Nomes dos rios · BHO6
          <input type="checkbox" role="switch" checked={showLabels}
            onChange={e => useStore.getState().setShowLabels(e.target.checked)} />
        </label>
        {!offlineMap && <label className="layer-row"><Waves />Rios · BHO6
          <input type="checkbox" role="switch" checked={rivers}
            onChange={e => useStore.setState({ rivers: e.target.checked })} />
        </label>}
        <label className="layer-row"><MapPin />Marcadores
          <input type="checkbox" role="switch" checked={markers}
            onChange={e => useStore.setState({ markers: e.target.checked })} />
        </label>
        <label className="layer-row"><ChartNoAxesCombined />Rio por declividade
          <input type="checkbox" role="switch" checked={slopeLayer}
            onChange={e => useStore.getState().setSlopeLayer(e.target.checked)} />
        </label>
        {slopeLayer && (route && profile ? <SlopeLegend /> :
          <p>A cor do rio será exibida quando houver um perfil de elevação.</p>)}
      </div>}
      {layerStatus && <p role="status">{layerStatus}</p>}
    </div>
    <button className="floating locate" title={route ? 'Enquadrar rota' : 'Centralizar mapa'}
      onClick={() => { releaseFollow(); if (mapRef.current) frame(mapRef.current); }}><Expand /></button>
    {!readOnly && <button
      className={`floating gps ${gps === 'on' ? (gpsFollow ? 'follow' : 'show') : ''} ${gpsStale ? 'stale' : ''}`}
      title={gps === 'on'
        ? (gpsStale ? 'GPS ligado — leitura desatualizada'
          : gpsFollow ? 'GPS ligado — seguindo sua posição'
          : 'GPS ligado — só mostrando no mapa')
        : gps === 'denied' ? 'GPS: acesso negado nas permissões do navegador'
        : 'GPS — mostra sua posição no mapa'}
      aria-pressed={gps === 'on'} aria-expanded={gpsMenu} aria-label="GPS"
      onClick={() => setGpsMenu(v => !v)}>
      {gps === 'denied' ? <LocateOff /> : gps !== 'on' ? <Locate />
        : gpsFollow ? <Navigation /> : <LocateFixed />}
    </button>}
    {gpsMenu && <div className="floating gps-panel">
      <button className={gps === 'on' && gpsFollow ? 'on' : ''}
        onClick={() => { setGpsMenu(false); startGps(true); }}>
        <Navigation />Seguir posição
      </button>
      <button className={gps === 'on' && !gpsFollow ? 'on' : ''}
        onClick={() => { setGpsMenu(false); startGps(false); }}>
        <LocateFixed />Só mostrar no mapa
      </button>
      {gps === 'on' && <button onClick={() => { setGpsMenu(false); stopGps(); }}>
        <LocateOff />Desligar GPS</button>}
    </div>}
    {gps === 'denied' && <button className="toast" onClick={() => setGps('off')}>
      Localização negada — libere nas permissões do navegador.<X /></button>}
    {gps === 'unavailable' && <button className="toast" onClick={() => setGps('off')}>
      Geolocalização indisponível neste aparelho/contexto.<X /></button>}
    {/* Ícone discreto de offline no canto do mapa (o header já é cheio no celular). */}
    {!online && <span className="offline-mark">
      <button className="floating offline-dot"
        title="Sem internet — telemetria, fotos novas e recálculos remotos indisponíveis"
        aria-label="Sem internet" aria-expanded={offlineTip}
        onClick={() => setOfflineTip(v => !v)}><WifiOff /></button>
      {offlineTip && <p className="offline-tip" role="status">
        Sem internet — telemetria ao vivo, fotos novas e recálculos remotos
        ficam indisponíveis até a conexão voltar.</p>}
    </span>}
    {layerError && <button className="toast upper" onClick={() => setLayerError('')}>
      {layerError}<X /></button>}
    {picking && <button className="toast" onClick={() => useStore.setState({ picking: null })}>
      {picking === 'waypoint' ? 'Toque no mapa para adicionar marcadores' :
        `Toque no mapa para marcar o ${picking === 'putIn' ? 'put-in' : 'take-out'}`}<X /></button>}
    {!picking && notice && <button className="toast" onClick={() => useStore.getState().setSidebarOpen(true)}>
      {notice}<ChevronDown /></button>}
    <div className="floating coords"><Crosshair /><span ref={coords} /></div>
    {provider.id === 'esri' && (captureDate || dateUnknown) && <div className="imagery-date"
      title="Data de captura informada pela Esri para o centro do mapa neste zoom; cota/vazão médias do dia na estação ANA selecionada">
      Esri · Imagem no centro: {captureDate?.label ?? 'Data indisponível'}
      {captureDate?.hydro?.cota != null && ` · ${fmt(captureDate.hydro.cota)} cm`}
      {captureDate?.hydro?.vazao != null && ` · ${fmt(captureDate.hydro.vazao)} m³/s`}
    </div>}
  </div>;
}

function SlopeLegend() {
  const profile = useStore((s) => s.profile);
  const slopeScale = useStore((s) => s.slopeScale);
  const slopeWindowKm = useStore((s) => s.slopeWindowKm);
  const st = useStore.getState;
  const breaks = profile
    ? slopeBreaks(slopeStretches(profile, slopeWindowKm).map((s) => s.slope), slopeScale)
    : SLOPE_BREAKS;
  const labels = breaks.map((b, i) =>
    i === 0 ? `≤ ${fmt(b)}` : `${fmt(breaks[i - 1])}–${fmt(b)}`).concat(`> ${fmt(breaks[3])}`);
  return <div className="slope-legend">
    <div>
      <select aria-label="Escala de cores" value={slopeScale}
        onChange={e => st().setSlopeScale(e.target.value as 'absolute' | 'relative')}>
        <option value="absolute">Absoluta</option>
        <option value="relative">Relativa ao rio</option>
      </select>
      <select aria-label="Janela da declividade" value={slopeWindowKm}
        onChange={e => st().setSlopeWindowKm(Number(e.target.value))}>
        {SLOPE_WINDOWS.map(w => <option key={w} value={w}>{w.toLocaleString('pt-BR')} km</option>)}
      </select>
    </div>
    <div className="bands">{labels.map((l, i) =>
      <span key={i}><i style={{ background: SLOPE_COLORS[i] }} />{l}</span>)}
      <span>m/km</span></div>
  </div>;
}
