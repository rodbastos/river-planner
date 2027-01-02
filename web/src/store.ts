import { create } from 'zustand';
import { httpsCallable } from 'firebase/functions';
import { doc, getDoc } from 'firebase/firestore';
import { lineString, point as tpoint } from '@turf/helpers';
import distance from '@turf/distance';
import nearestPointOnLine from '@turf/nearest-point-on-line';
import { hydro, type Choice, type Candidate, type Queries } from './lib/hydro';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import { auth, db, fns } from './lib/firebase';
import { getProvider, listProviders } from './lib/basemaps';
import { parseTrackFile } from './lib/geoparse';
import { refineNewRoute } from './lib/refine';
import { searchCommonsImages } from './lib/commons';
import { searchInatPhotos } from './lib/inat';
import { searchFlickrPhotos, flickrEnabled } from './lib/flickr';
import { deleteUserPhoto, importUserPhotos, searchUserPhotos, uploadUserPhotoAt } from './lib/userphotos';
import { lengthKm, resample, processProfile, breakCandidates, pixelPaths, profileDiagnosticsCsv,
  straightKm, distToLineM, pointAtKm, SAMPLE_STEP_M, PROFILE_ALGO_VERSION,
  type SlopeScale } from './lib/geo';
import type { BridgeCrossing } from './lib/bridges';
import type { ImageFilters, SharedExpedition } from './lib/expeditions';
import { WAYPOINT_DEFAULT_COLOR } from './types';
import type { BreakSide, ChartMode, ElevationProfile, GeoPhoto, LonLat, RouteData, TelemetrySample, TelemetryStation, TelemetryStats, TrackImport, Waypoint } from './types';

const LAYER_KEY = 'river-planner:layers:v1';
const VIEW_KEY = 'river-planner:view:v1';
const SESSION_KEY = 'river-planner:session:v1';
const LAST_UID_KEY = 'river-planner:last-uid:v1';
const HIDDEN_KEY = 'river-planner:hidden-images:v1';
const HIDDEN_BRIDGES_KEY = 'river-planner:hidden-bridges:v1';
const IMG_FILTER_KEY = 'river-planner:image-filters:v1';
export const SLOPE_WINDOWS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
/** Opções do seletor de raio do painel de imagens (metros). */
export const IMAGE_RADII = [500, 1000, 2000, 5000, 10000] as const;
/** Raio pedido a cada fonte por centro de busca (teto do geosearch Commons/iNat). */
const IMAGE_FETCH_RADIUS_M = 10_000;
/** Teto de centros amostrados na rota (cada um vira uma requisição por fonte). */
const IMAGE_MAX_CENTERS = 60;
/** Limite de resultados por centro no geosearch do Commons (máx. 500). */
const IMAGE_COMMONS_LIMIT = 250;
/** Foto só herda o ponto nomeado colada nele — mais longe fica "sem ponto". */
const IMAGE_POINT_LINK_M = 50;
const IMAGE_SOURCES: GeoPhoto['source'][] = ['commons', 'inat', 'flickr', 'user'];

function loadImageFilters() {
  const d = { points: new Set<string>(), sources: new Set<GeoPhoto['source']>(), radius: 500 };
  try {
    const v = JSON.parse(localStorage.getItem(IMG_FILTER_KEY) ?? '{}');
    for (const id of Array.isArray(v.p) ? v.p : []) {
      if (typeof id === 'string') d.points.add(id);
    }
    for (const s of Array.isArray(v.s) ? v.s : []) {
      // Flickr só conta se a chave existir neste build.
      if (IMAGE_SOURCES.includes(s) && (s !== 'flickr' || flickrEnabled)) d.sources.add(s);
    }
    if ((IMAGE_RADII as readonly number[]).includes(v.r)) d.radius = v.r;
  } catch { /* blocked or malformed storage */ }
  return d;
}

/** Filtros vindos do doc da expedição sobrepõem os do localStorage ao abrir a rota. */
function imageFiltersState(f: ImageFilters | null | undefined) {
  if (!f || typeof f !== 'object') return {};
  const sources = new Set((Array.isArray(f.sources) ? f.sources : [])
    .filter((s): s is GeoPhoto['source'] =>
      IMAGE_SOURCES.includes(s as GeoPhoto['source']) && (s !== 'flickr' || flickrEnabled)));
  return {
    imagePoints: new Set((Array.isArray(f.points) ? f.points : [])
      .filter(p => typeof p === 'string')),
    imageSources: sources,
    imageRadius: (IMAGE_RADII as readonly number[]).includes(f.radius as number)
      ? f.radius as number : 500,
  };
}

/** Ids filtráveis no painel de imagens: pontos nomeados + '' = fotos sem ponto. */
function namedPointIds(s: { putIn: LonLat | null; takeOut: LonLat | null; waypoints: Waypoint[];
  images?: GeoPhoto[] | null }) {
  const ids = new Set([...(s.putIn ? ['putin'] : []), ...s.waypoints.map(w => w.id),
    ...(s.takeOut ? ['takeout'] : [])]);
  if (s.images?.some(p => !p.wpid)) ids.add('');
  return ids;
}

/** Seleção do filtro de pontos, podada aos ids atuais; null = sem filtro (todos). */
export function activeImagePoints(
  s: { imagePoints: Set<string>; putIn: LonLat | null; takeOut: LonLat | null;
    waypoints: Waypoint[]; images?: GeoPhoto[] | null },
) {
  const valid = namedPointIds(s);
  const eff = new Set([...s.imagePoints].filter(id => valid.has(id)));
  return eff.size ? eff : null;
}

function loadHiddenSet(key: string) {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set<string>((Array.isArray(v) ? v : [])
      .filter(n => typeof n === 'string' || typeof n === 'number').map(String));
  } catch {
    return new Set<string>();
  }
}

function saveHiddenSet(key: string, hidden: Set<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...hidden].slice(-300)));
  } catch { /* Keep the app usable when browser storage is blocked or full. */ }
}

function loadLayers() {
  const defaults = {
    providerId: getProvider().id, rivers: false, showLabels: false,
    slopeLayer: false, slopeScale: 'absolute' as SlopeScale, slopeWindowKm: 5,
    markers: true,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(LAYER_KEY) ?? '{}');
    return {
      providerId: listProviders().find(p => p.id === saved.providerId)?.id ?? defaults.providerId,
      rivers: saved.rivers === true,
      showLabels: saved.showLabels === true,
      // Default ligado — só desliga com preferência salva explícita.
      markers: saved.markers !== false,
      slopeLayer: saved.slopeLayer === true,
      slopeScale: saved.slopeScale === 'relative' ? 'relative' as const : defaults.slopeScale,
      slopeWindowKm: SLOPE_WINDOWS.find(w => w === saved.slopeWindowKm) ?? defaults.slopeWindowKm,
    };
  } catch {
    return defaults;
  }
}

export interface SavedView {
  center: LonLat;
  zoom: number;
  bearing: number;
  pitch: number;
}

export function loadView(): SavedView | null {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
    if (Array.isArray(v?.c) && v.c.length === 2 && typeof v.z === 'number') {
      return { center: [v.c[0], v.c[1]], zoom: v.z, bearing: v.b ?? 0, pitch: v.p ?? 0 };
    }
  } catch { /* blocked storage */ }
  return null;
}

export function saveView(view: SavedView) {
  try {
    localStorage.setItem(VIEW_KEY,
      JSON.stringify({ c: view.center, z: view.zoom, b: view.bearing, p: view.pitch }));
  } catch { /* Keep the map usable when browser storage is blocked or full. */ }
}

export interface SessionDoc {
  route: RouteData;
  otherLines: Feature<LineString>[];
  putIn: LonLat | null;
  takeOut: LonLat | null;
  profile: ElevationProfile | null;
  comparison: RouteData | null;
  waypoints: Waypoint[];
  name: string;
  saved: { id: string; ownerId: string; name: string } | null;
  telemetryStation: string | null;
  telemetryRange: string;
}

// A sessão do editor é isolada por conta — a chave leva o uid da última
// conta autenticada neste navegador. Sem login, 'anon' (visitantes nunca
// gravam: persistSession só é chamada em modo de edição).
let sessionUid: string | null = (() => {
  try { return localStorage.getItem(LAST_UID_KEY) || null; } catch { return null; }
})();
export function setSessionUser(uid: string | null) {
  // Visitante sem conta não apaga a última conta autorizada — queda de
  // sessão remota não deve ser confundida com logout explícito (que usa
  // clearSessionUser) e a cópia offline continua resolvível pelo uid salvo.
  if (!uid) return;
  sessionUid = uid;
  try { localStorage.setItem(LAST_UID_KEY, uid); } catch { /* blocked */ }
}
export function clearSessionUser() {
  sessionUid = null;
  try { localStorage.removeItem(LAST_UID_KEY); } catch { /* blocked */ }
}
/** Última conta autenticada neste navegador — base do fallback offline. */
export function lastSessionUser() { return sessionUid; }
function sessionKey() { return `${SESSION_KEY}:${sessionUid ?? 'anon'}`; }

function readSession(): SessionDoc | null {
  try {
    const s = JSON.parse(
      localStorage.getItem(sessionKey()) ?? localStorage.getItem(SESSION_KEY) ?? 'null');
    if (s?.route?.line?.geometry?.type !== 'LineString') return null;
    return {
      route: s.route,
      otherLines: Array.isArray(s.otherLines) ? s.otherLines : [],
      putIn: s.putIn ?? null,
      takeOut: s.takeOut ?? null,
      profile: s.profile?.raw?.some((v: number | null) => v != null) ? processProfile(s.route.line, s.profile) : null,
      comparison: s.comparison ?? null,
      waypoints: Array.isArray(s.waypoints) ? s.waypoints.flatMap((w: Waypoint) =>
        typeof w?.id === 'string' && Array.isArray(w.point) && w.point.length === 2 &&
        w.point.every((n) => typeof n === 'number')
          ? [{ id: w.id, point: [w.point[0], w.point[1]] as LonLat,
            note: typeof w.note === 'string' ? w.note : '',
            ...(typeof w.obs === 'string' ? { obs: w.obs } : {}),
            ...(typeof w.color === 'string' ? { color: w.color } : {}),
            ...(w.origin === 'bridge' ? { origin: 'bridge' as const } : {}),
            ...(typeof w.ref === 'string' ? { ref: w.ref } : {}) }]
          : []) : [],
      name: typeof s.name === 'string' ? s.name : s.route.name ?? '',
      saved: s.saved?.id && s.saved?.ownerId
        ? { id: s.saved.id, ownerId: s.saved.ownerId, name: s.saved.name ?? '' }
        : null,
      telemetryStation: typeof s.telemetryStation === 'string' ? s.telemetryStation : null,
      telemetryRange: typeof s.telemetryRange === 'string' ? s.telemetryRange : 'MESES_12',
    };
  } catch {
    return null;
  }
}

let cachedSession: SessionDoc | null | undefined;
// Parsed once so the restored `saved` entry can reference the same objects as the store.
export function loadSession(): SessionDoc | null {
  return cachedSession ??= readSession();
}

export function persistSession(patch: { [K in keyof SessionDoc]?: SessionDoc[K] | null }) {
  try {
    const next = { ...JSON.parse(localStorage.getItem(sessionKey()) ?? '{}'), ...patch };
    try {
      localStorage.setItem(sessionKey(), JSON.stringify(next));
    } catch {
      localStorage.setItem(sessionKey(), JSON.stringify({ ...next, profile: null }));
    }
  } catch { /* Keep the app usable when browser storage is blocked or full. */ }
}

interface AppState extends ReturnType<typeof loadLayers> {
  /** true quando a expedição aberta não é da conta atual: edição bloqueada. */
  readOnly: boolean;
  /** Expedição aberta por /e/:id (ou vinculada ao editor após salvar). */
  expedition: { id: string; mine: boolean; name: string; updatedAtMs: number | null } | null;
  /** Hidrografia do corredor baixada (pacote offline) — semeia o source 'hydro'. */
  offlineHydro: FeatureCollection | null;
  route: RouteData | null;
  otherLines: Feature<LineString>[];
  putIn: LonLat | null;
  takeOut: LonLat | null;
  waypoints: Waypoint[];
  profile: ElevationProfile | null;
  profileLoading: boolean;
  profileError: string | null;
  hoverKm: number | null;
  selection: [number, number] | null;
  chartMode: ChartMode;
  chartOpen: boolean;
  telemetryStations: TelemetryStation[] | null;
  telemetryLoading: boolean;
  telemetryError: string | null;
  stationCode: string | null;
  telemetryRange: string;
  telemetrySeries: TelemetrySample[] | null;
  telemetryStats: TelemetryStats | null;
  statsStatus: 'idle' | 'loading' | 'ok' | 'empty' | 'error';
  seriesLoading: boolean;
  seriesError: string | null;
  /** Fotos do Commons próximas aos marcadores; null = nunca buscado. */
  images: GeoPhoto[] | null;
  imagesLoading: boolean;
  imagesError: string | null;
  /** Raio do corredor de busca ao longo da rota, em metros. */
  imageRadius: number;
  /** Filtro do painel por ponto: vazio = todos os pontos. */
  imagePoints: Set<string>;
  /** Filtro da busca/exibição por fonte: vazio = todas. */
  imageSources: Set<GeoPhoto['source']>;
  /** Fotos ocultadas pelo usuário (ids), persistidas em localStorage. */
  hiddenImages: Set<string>;
  /** Pontes ocultadas pelo usuário (ids das travessias), persistidas em localStorage. */
  hiddenBridges: Set<string>;
  /** Status do último upload de fotos ('Importando…' ou resultado); null = ocioso. */
  photoImport: string | null;
  /** Foto aberta no lightbox (clique no grid do painel ou no popup do marcador). */
  photoView: GeoPhoto | null;
  sidebarOpen: boolean;
  picking: 'putIn' | 'takeOut' | 'waypoint' | null;
  mapTarget: { point: LonLat; seq: number } | null;
  candidates: [Candidate[], Candidate[]] | null;
  choice: Choice | null;
  focusPoint: 0 | 1;
  routing: string | null;
  routingError: string | null;
  pendingRoute: Queries['trace']['output'] | null;
  comparison: RouteData | null;
  setPoints: (a: LonLat | null, b: LonLat | null) => void;
  findRivers: () => Promise<void>;
  calculateRoute: (allowUpstream?: boolean) => Promise<void>;
  retryOsm: () => Promise<void>;
  osmNotice: string | null;
  setHoverKm: (v: number | null) => void;
  setSelection: (v: [number, number] | null) => void;
  setSlopeWindowKm: (v: number) => void;
  setSlopeLayer: (v: boolean) => void;
  setSlopeScale: (v: SlopeScale) => void;
  setShowLabels: (v: boolean) => void;
  setChartMode: (v: ChartMode) => void;
  setChartOpen: (v: boolean) => void;
  fetchStations: () => Promise<void>;
  selectStation: (code: string | null) => void;
  setTelemetryRange: (r: string) => void;
  fetchTelemetry: () => Promise<void>;
  fetchStats: () => Promise<void>;
  fetchTelemetryAt: (code: string, day: string) =>
    Promise<{ date: string | null; cota: number | null; vazao: number | null } | null>;
  fetchImages: (force?: boolean) => Promise<void>;
  setPhotoView: (p: GeoPhoto | null) => void;
  importPhotos: (files: File[]) => Promise<void>;
  /** Foto anexada a um marcador: georreferenciada pela coordenada dele. */
  uploadWaypointPhoto: (w: Waypoint, file: File) => Promise<boolean>;
  deletePhoto: (p: GeoPhoto) => Promise<void>;
  setImageRadius: (m: number) => void;
  toggleImagePoint: (id: string) => void;
  toggleImageSource: (s: GeoPhoto['source']) => void;
  setSidebarOpen: (v: boolean) => void;
  setRoute: (r: RouteData | null) => void;
  setPutIn: (v: LonLat | null) => void;
  setTakeOut: (v: LonLat | null) => void;
  addWaypoint: (point: LonLat, init?: { note?: string; obs?: string; color?: string; icon?: Waypoint['icon'] }) => void;
  /** Converte travessias detectadas em marcadores (`origin: 'bridge'`), pulando
   *  refs já existentes, ocultadas ou muito próximas de marcadores do usuário. */
  addBridges: (crossings: BridgeCrossing[]) => void;
  hideImage: (id: string) => void;
  hideBridge: (id: string) => void;
  updateWaypoint: (id: string, patch: Partial<Omit<Waypoint, 'id'>>) => void;
  removeWaypoint: (id: string) => void;
  flyTo: (point: LonLat) => void;
  importTrack: (name: string, text: string) => void;
  loadImport: (imp: TrackImport) => void;
  fetchProfile: () => Promise<void>;
  setProfile: (p: ElevationProfile | null) => void;
  clearAll: () => void;
  /** Abre uma expedição salva/compartilhada/baixada no mapa único. */
  loadDoc: (exp: SharedExpedition, opts: {
    editable: boolean;
    hydro?: FeatureCollection | null;
    /** Fotos do painel salvas no pacote offline. */
    photos?: GeoPhoto[] | null;
  }) => void;
}

const idle = { candidates: null, choice: null, focusPoint: 0 as const, routing: null, routingError: null, pendingRoute: null, osmNotice: null };
const telemetryReset = { telemetryStations: null, telemetryLoading: false, telemetryError: null,
  stationCode: null, telemetrySeries: null, telemetryStats: null, statsStatus: 'idle' as const,
  seriesLoading: false, seriesError: null };
const seriesCache = new Map<string, TelemetrySample[]>();
const statsCache = new Map<string, TelemetryStats>();
const commonsCache = new Map<string, GeoPhoto[]>();
// Mesma chave do Commons (coordenada+raio) — iNaturalist e Flickr usam o raio do seletor.
const inatCache = new Map<string, GeoPhoto[]>();
const flickrCache = new Map<string, GeoPhoto[]>();
const userPhotosCache = new Map<string, GeoPhoto[]>();
let imagesReq = 0;
let profileReq = 0;
let request = 0;
let refinement: AbortController | undefined;
function nextRequest() {
  refinement?.abort();
  refinement = undefined;
  return ++request;
}
const bootSession = loadSession();
const bootLayers = loadLayers();
const bootImgFilters = loadImageFilters();

export const useStore = create<AppState>((set, get) => ({
  ...idle,
  readOnly: false,
  expedition: null,
  offlineHydro: null,
  comparison: bootSession?.comparison ?? null,
  route: bootSession?.route ?? null,
  otherLines: bootSession?.otherLines ?? [],
  putIn: bootSession?.putIn ?? null,
  takeOut: bootSession?.takeOut ?? null,
  waypoints: bootSession?.waypoints ?? [],
  mapTarget: null,
  profile: bootSession?.profile ?? null,
  profileLoading: false,
  profileError: null,
  hoverKm: null,
  selection: null,
  ...telemetryReset,
  stationCode: bootSession?.telemetryStation ?? null,
  telemetryRange: bootSession?.telemetryRange ?? 'MESES_12',
  images: null,
  imagesLoading: false,
  imagesError: null,
  imageRadius: bootImgFilters.radius,
  imagePoints: bootImgFilters.points,
  imageSources: bootImgFilters.sources,
  photoImport: null,
  photoView: null,
  hiddenImages: loadHiddenSet(HIDDEN_KEY),
  hiddenBridges: loadHiddenSet(HIDDEN_BRIDGES_KEY),
  ...bootLayers,
  chartMode: 'elevation',
  chartOpen: true,
  sidebarOpen: true,
  picking: null,

  setHoverKm: (v) => set({ hoverKm: v }),
  setSelection: (v) => set({ selection: v }),
  setSlopeWindowKm: (v) => set({ slopeWindowKm: v }),
  setSlopeLayer: (v) => set({ slopeLayer: v }),
  setSlopeScale: (v) => set({ slopeScale: v }),
  setShowLabels: (v) => set({ showLabels: v }),
  setChartMode: (v) => {
    // Telemetria é rede pura (callables → ANA) — offline nem entra no modo.
    if (v === 'telemetry' && !navigator.onLine) return;
    set({ chartMode: v });
    if (v === 'telemetry' && !get().telemetryStations && !get().telemetryLoading) {
      void get().fetchStations();
    }
    if (v === 'images' && !get().images && !get().imagesLoading) {
      void get().fetchImages();
    }
  },
  setChartOpen: (v) => set((s) => ({
    chartOpen: v,
    // Fechar o painel nos modos telemetria/imagens sai do modo — somem os
    // marcadores auxiliares no mapa (estação, posições das fotos).
    chartMode: !v && (s.chartMode === 'telemetry' || s.chartMode === 'images')
      ? 'elevation' : s.chartMode,
  })),
  setSidebarOpen: (v) => set({ sidebarOpen: v }),
  setRoute: (r) => set({ route: r, profile: null, selection: null, ...telemetryReset }),
  fetchStations: async () => {
    const { route } = get();
    if (!route) { set({ telemetryError: 'Trace uma rota para buscar estações.' }); return; }
    if (!fns) { set({ telemetryError: 'Firebase não configurado — sem acesso à telemetria.' }); return; }
    set({ telemetryLoading: true, telemetryError: null });
    // Com estação salva na sessão, a série já carrega enquanto a lista vem em background.
    if (get().stationCode) { void get().fetchTelemetry(); void get().fetchStats(); }
    try {
      const call = httpsCallable<{ coords: LonLat[] }, { stations: TelemetryStation[] }>(
        fns, 'telemetry_stations', { timeout: 180_000 });
      const res = await call({ coords: route.line.geometry.coordinates as LonLat[] });
      if (get().route !== route) return;
      const stations = res.data.stations ?? [];
      set({ telemetryStations: stations, telemetryLoading: false,
        telemetryError: stations.length ? null : 'Nenhuma estação telemétrica a menos de 200 km da rota.' });
      const first = stations.find(s => s.operating && s.kind === 'Fluviometrica') ?? stations[0];
      const saved = stations.find(s => s.code === get().stationCode);
      const pick = saved ?? first;
      // Estação salva presente na lista: a série já está carregando, só mantém.
      if (pick && pick.code !== get().stationCode) get().selectStation(pick.code);
    } catch (e) {
      if (get().route !== route) return;
      set({ telemetryLoading: false,
        telemetryError: e instanceof Error && 'code' in e && e.code === 'functions/unauthenticated'
          ? 'Entre com o Google para consultar a telemetria.'
          : 'Não foi possível consultar as estações da ANA.' });
    }
  },
  selectStation: (code) => {
    set({ stationCode: code, telemetrySeries: null, telemetryStats: null,
      statsStatus: 'idle', seriesError: null });
    if (code) { void get().fetchTelemetry(); void get().fetchStats(); }
  },
  setTelemetryRange: (r) => {
    set({ telemetryRange: r });
    void get().fetchTelemetry();
  },
  fetchTelemetry: async () => {
    const { stationCode: code, telemetryRange } = get();
    if (!code || !fns) return;
    const key = `${code}:${telemetryRange}`;
    const cached = seriesCache.get(key);
    if (cached) { set({ telemetrySeries: cached, seriesLoading: false }); return; }
    set({ seriesLoading: true, seriesError: null });
    try {
      const call = httpsCallable<{ codes: string[]; range: string },
        { series: Record<string, TelemetrySample[]> }>(fns, 'telemetry_series', { timeout: 175_000 });
      const res = await call({ codes: [code], range: telemetryRange });
      if (get().stationCode !== code || get().telemetryRange !== telemetryRange) return;
      const pts = res.data.series?.[code] ?? [];
      seriesCache.set(key, pts);
      set({ telemetrySeries: pts, seriesLoading: false });
    } catch {
      if (get().stationCode === code) {
        set({ seriesLoading: false, seriesError: 'Não foi possível obter a série da estação.' });
      }
    }
  },
  fetchStats: async () => {
    const { stationCode: code } = get();
    if (!code || !fns) return;
    const statusOf = (s: TelemetryStats) =>
      Object.keys(s.vars ?? {}).length ? 'ok' as const : 'empty' as const;
    const cached = statsCache.get(code);
    if (cached) { set({ telemetryStats: cached, statsStatus: statusOf(cached) }); return; }
    set({ statsStatus: 'loading' });
    try {
      const call = httpsCallable<{ code: string }, { stats: TelemetryStats }>(
        fns, 'telemetry_stats', { timeout: 300_000 });
      const res = await call({ code });
      if (get().stationCode !== code) return;
      statsCache.set(code, res.data.stats);
      set({ telemetryStats: res.data.stats, statsStatus: statusOf(res.data.stats) });
    } catch {
      if (get().stationCode === code) set({ statsStatus: 'error' });
    }
  },
  fetchTelemetryAt: async (code, day) => {
    // Cache-hit no Firestore é uma leitura direta do cliente — sem cold start
    // de function. Só em miss chama a callable, que busca na ANA e grava o doc.
    try {
      if (db) {
        const snap = await getDoc(doc(db, 'telemetry_cache', code, 'days', day));
        if (snap.exists()) {
          return snap.data() as { date: string | null; cota: number | null;
            vazao: number | null };
        }
      }
    } catch { /* cai para a callable */ }
    if (!fns) return null;
    try {
      const call = httpsCallable<{ code: string; date: string },
        { date: string | null; cota: number | null; vazao: number | null }>(
        fns, 'telemetry_at', { timeout: 60_000 });
      const res = await call({ code, date: day });
      return res.data;
    } catch {
      return null;
    }
  },
  setPutIn: (v) => get().setPoints(v, get().takeOut),
  setTakeOut: (v) => get().setPoints(get().putIn, v),
  setPoints: (putIn, takeOut) => {
    if (get().readOnly) return;
    nextRequest();
    set({ ...idle, putIn, takeOut, picking: null });
  },
  addWaypoint: (point, init) => {
    if (get().readOnly) return;
    set({
    waypoints: [...get().waypoints, { id: crypto.randomUUID(), point,
      note: init?.note ?? '', color: init?.color ?? WAYPOINT_DEFAULT_COLOR,
      ...(init?.obs ? { obs: init.obs } : {}),
      ...(init?.icon ? { icon: init.icon } : {}) }],
    });
  },
  hideImage: (id) => {
    const hiddenImages = new Set(get().hiddenImages).add(id);
    saveHiddenSet(HIDDEN_KEY, hiddenImages);
    set({ hiddenImages,
      images: get().images?.filter(p => p.id !== id) ?? null });
  },
  hideBridge: (id) => {
    const hiddenBridges = new Set(get().hiddenBridges).add(id);
    saveHiddenSet(HIDDEN_BRIDGES_KEY, hiddenBridges);
    set({ hiddenBridges });
  },
  addBridges: (crossings) => set((s) => {
    if (s.readOnly) return {};
    const known = new Set(s.waypoints.map(w => w.ref).filter(Boolean));
    const blocked = (c: BridgeCrossing) => known.has(c.id) || s.hiddenBridges.has(c.id) ||
      s.waypoints.some(w => straightKm(w.point, c.point) < 0.03);
    const add = crossings.filter(c => !blocked(c)).map(c => ({
      id: crypto.randomUUID(), point: c.point, note: c.name,
      color: WAYPOINT_DEFAULT_COLOR, icon: 'bridge' as const,
      origin: 'bridge' as const, ref: c.id }));
    return add.length ? { waypoints: [...s.waypoints, ...add] } : {};
  }),
  updateWaypoint: (id, patch) => {
    if (get().readOnly) return;
    set({ waypoints: get().waypoints.map((w) => w.id === id ? { ...w, ...patch } : w) });
  },
  removeWaypoint: (id) => {
    if (get().readOnly) return;
    const removed = get().waypoints.find(w => w.id === id);
    // Excluir um marcador de ponte registra o ref — o rescan não a recria.
    if (removed?.ref) get().hideBridge(removed.ref);
    set({
      waypoints: get().waypoints.filter((w) => w.id !== id),
    });
  },
  setImageRadius: (v) => set({ imageRadius: v }),
  toggleImagePoint: (id) => set((s) => {
    // Set vazia = todos; partir dela e desmarcar vira seleção explícita do resto.
    const valid = namedPointIds(s);
    const sel = new Set([...s.imagePoints].filter(i => valid.has(i)));
    if (!sel.size) for (const i of valid) sel.add(i);
    if (sel.has(id)) sel.delete(id); else sel.add(id);
    return { imagePoints: sel.size === valid.size ? new Set() : sel };
  }),
  toggleImageSource: (s) => set((st) => {
    const enabled = IMAGE_SOURCES.filter(x => x !== 'flickr' || flickrEnabled);
    const sel = st.imageSources.size ? new Set(st.imageSources) : new Set(enabled);
    if (sel.has(s)) sel.delete(s); else sel.add(s);
    return { imageSources: sel.size === enabled.length ? new Set() : sel };
  }),
  setPhotoView: (p) => set({ photoView: p }),
  fetchImages: async (force = false) => {
    // Sem rede as fontes externas não respondem — preserva as fotos do pacote.
    if (!navigator.onLine) {
      set({ imagesLoading: false, imagesError: get().images?.length
        ? 'Sem conexão — mostrando as fotos salvas no pacote offline.'
        : 'Sem conexão — a busca de fotos precisa de internet.' });
      return;
    }
    const { waypoints, putIn, takeOut, imageRadius, route, imageSources } = get();
    // Pontos nomeados: atribuição das fotos (wpid) e centros quando não há rota.
    const named = [
      ...(putIn ? [{ id: 'putin', point: putIn as LonLat }] : []),
      ...waypoints.map(w => ({ id: w.id, point: w.point as LonLat })),
      ...(takeOut ? [{ id: 'takeout', point: takeOut as LonLat }] : []),
    ];
    // Centros de busca amostrados ao longo do traçado: círculos de fetchR metros
    // cobrem o corredor de imageRadius com folga. Sem rota, busca nos pontos.
    const totalKm = route?.lengthKm ?? 0;
    const line = route && totalKm > 0 ? route.line : null;
    let centers: LonLat[];
    let fetchR = imageRadius;
    if (line) {
      // Espaçamento para cobrir o corredor com círculos de IMAGE_FETCH_RADIUS_M,
      // no dobro da folga mínima (sobreposição melhora o recall quando a fonte
      // trunca os resultados mais próximos ao centro).
      const spacingKm = Math.max(1.5,
        Math.sqrt(Math.max(IMAGE_FETCH_RADIUS_M ** 2 - imageRadius ** 2, 0)) / 1000);
      const n = Math.min(IMAGE_MAX_CENTERS, Math.max(1, Math.ceil(totalKm / spacingKm)));
      const stepKm = totalKm / n;
      centers = Array.from({ length: n + 1 }, (_, i) => pointAtKm(line, i * stepKm));
      fetchR = Math.min(IMAGE_FETCH_RADIUS_M,
        Math.hypot(stepKm * 500, imageRadius) + 250);
    } else {
      centers = named.map(c => c.point);
    }
    if (!centers.length) {
      set({ images: [], imagesLoading: false, imagesError: null });
      return;
    }
    const id = ++imagesReq;
    set({ imagesLoading: true, imagesError: null });
    // Fontes desmarcadas no filtro nem são consultadas.
    const want = (s: GeoPhoto['source']) => !imageSources.size || imageSources.has(s);
    let failed = 0, inatFailed = false, fDenied = false,
      flickrFailed = false, userFailed = false;
    const lists = await Promise.all(centers.map(async (pt) => {
      const key = `${pt[0]},${pt[1]}|${fetchR}`;
      // iNaturalist, Flickr e fotos de usuários em paralelo com catch próprio —
      // falha de uma fonte não derruba o centro.
      const cached = !force && inatCache.get(key);
      const inatP = !want('inat')
        ? Promise.resolve([] as GeoPhoto[])
        : cached
          ? Promise.resolve(cached)
          : searchInatPhotos(pt, fetchR)
              .then(r => { inatCache.set(key, r); return r; })
              .catch(() => { inatFailed = true; return [] as GeoPhoto[]; });
      const fCached = flickrEnabled && !force ? flickrCache.get(key) : undefined;
      const flickrP = !flickrEnabled || !want('flickr')
        ? Promise.resolve([] as GeoPhoto[])
        : fCached
          ? Promise.resolve(fCached)
          : searchFlickrPhotos(pt, fetchR)
              .then(r => { flickrCache.set(key, r); return r; })
              .catch(e => {
                if (/inválid/.test((e as Error).message)) fDenied = true; else flickrFailed = true;
                return [] as GeoPhoto[];
              });
      const uCached = !force && userPhotosCache.get(key);
      const userP = !want('user')
        ? Promise.resolve([] as GeoPhoto[])
        : uCached
          ? Promise.resolve(uCached)
          : searchUserPhotos(pt, fetchR)
              .then(r => { userPhotosCache.set(key, r); return r; })
              .catch(() => { userFailed = true; return [] as GeoPhoto[]; });
      try {
        let commons: GeoPhoto[] | undefined;
        if (want('commons')) {
          commons = (!force && commonsCache.get(key)) || undefined;
          if (!commons) {
            commons = await searchCommonsImages(pt, fetchR, IMAGE_COMMONS_LIMIT);
            commonsCache.set(key, commons);
          }
        }
        return [...(commons ?? []), ...await inatP, ...await flickrP, ...await userP];
      } catch { failed++; return [...await inatP, ...await flickrP, ...await userP]; }
    }));
    if (id !== imagesReq) return;
    const seen = new Set<string>();
    const hidden = get().hiddenImages;
    const merged = lists.flat()
      .filter(p => !seen.has(p.id) && !hidden.has(p.id) && seen.add(p.id));
    // O raio pedido é maior que o corredor — só ficam fotos a até imageRadius
    // metros do traçado.
    const inside = line
      ? merged.filter(p => distToLineM(line, p.point) <= imageRadius)
      : merged;
    const order = new Map(named.map((c, i) => [c.id, i]));
    // Só foto colada num ponto nomeado herda o rótulo dele; o resto fica "sem
    // ponto" (wpid '') e ordena pelo km ao longo do rio, depois dos grupos.
    const images = inside.map(p => {
      let wpid = '', dist = Infinity;
      for (const c of named) {
        const d = distance(tpoint(p.point), tpoint(c.point), { units: 'meters' });
        if (d < dist) { dist = d; wpid = c.id; }
      }
      if (dist > IMAGE_POINT_LINK_M) wpid = '';
      return { p: { ...p, wpid, dist: dist === Infinity ? 0 : dist },
        ord: order.get(wpid) ?? order.size,
        pos: wpid || !line ? dist
          : nearestPointOnLine(line, tpoint(p.point), { units: 'kilometers' })
              .properties?.location ?? dist };
    }).sort((a, b) => a.ord - b.ord || a.pos - b.pos).map(t => t.p);
    set({ images, imagesLoading: false,
      imagesError: [
        want('commons') && failed === centers.length
          ? 'Não foi possível consultar o Wikimedia Commons.'
          : failed ? `Sem resposta para ${failed} ${failed === 1 ? 'ponto' : 'pontos'}.` : null,
        inatFailed ? 'iNaturalist sem resposta.' : null,
        fDenied ? 'Flickr: verifique VITE_FLICKR_API_KEY.' : null,
        flickrFailed ? 'Flickr sem resposta.' : null,
        userFailed ? 'Fotos de usuários sem resposta.' : null,
      ].filter(Boolean).join(' ') || null });
  },
  importPhotos: async (files) => {
    const u = auth?.currentUser;
    if (!u || u.isAnonymous) {
      set({ photoImport: 'Entre com o Google para enviar fotos.' });
      return;
    }
    set({ photoImport: 'Importando fotos…' });
    try {
      const { added, skipped } = await importUserPhotos(files,
        { uid: u.uid, name: u.displayName ?? undefined },
        (done, total) => set({ photoImport: `Importando fotos… ${done}/${total}` }));
      userPhotosCache.clear();
      set({ photoImport: `${added} ${added === 1 ? 'foto adicionada' : 'fotos adicionadas'}` +
        (skipped ? ` · ${skipped} ${skipped === 1 ? 'ignorada' : 'ignoradas'} (sem GPS ou formato)` : '') });
      // Só as fotos de usuários mudaram — refetch sem force reusa os caches das
      // outras fontes.
      if (added && get().images) void get().fetchImages();
    } catch (e) {
      set({ photoImport: `Falha no envio: ${(e as Error).message}` });
    }
    setTimeout(() => { if (!get().photoImport?.startsWith('Importando')) set({ photoImport: null }); }, 10_000);
  },
  uploadWaypointPhoto: async (w, file) => {
    const u = auth?.currentUser;
    if (!u || u.isAnonymous) {
      set({ photoImport: 'Entre com o Google para enviar fotos.' });
      return false;
    }
    set({ photoImport: 'Enviando foto…' });
    try {
      await uploadUserPhotoAt(w.point, w.note, file,
        { uid: u.uid, name: u.displayName ?? undefined }, w.id);
      userPhotosCache.clear();
      set({ photoImport: 'Foto enviada.' });
      // Rebusca só se o painel já tiver resultados — o cache vazio nem precisa.
      if (get().images) void get().fetchImages();
      setTimeout(() => {
        if (get().photoImport === 'Foto enviada.') set({ photoImport: null });
      }, 10_000);
      return true;
    } catch (e) {
      set({ photoImport: `Falha no envio: ${(e as Error).message}` });
      return false;
    }
  },
  deletePhoto: async (p) => {
    const u = auth?.currentUser;
    if (!u || p.source !== 'user' || p.ownerId !== u.uid) return;
    try {
      await deleteUserPhoto(p);
      userPhotosCache.clear();
      set({ images: get().images?.filter(x => x.id !== p.id) ?? null });
    } catch (e) {
      set({ photoImport: `Falha ao apagar: ${(e as Error).message}` });
    }
  },
  flyTo: (point) => set({ mapTarget: { point, seq: (get().mapTarget?.seq ?? 0) + 1 } }),
  findRivers: async () => {
    const { putIn, takeOut } = get();
    if (!putIn || !takeOut || get().readOnly) return;
    const id = nextRequest();
    set({ ...idle, routing: 'Buscando rios…', picking: null });
    try {
      const [a, b] = await Promise.all([hydro('snap', putIn), hydro('snap', takeOut)]);
      if (id !== request) return;
      if (!a.length || !b.length) throw new Error(`Sem rio a 300 m do ${!a.length ? 'put-in' : 'take-out'}. Aproxime o ponto do eixo do rio.`);
      set({ candidates: [a, b], choice: [a[0], b[0]], routing: null });
    } catch (e) {
      if (id === request) set({ routing: null, routingError: (e as Error).message });
    }
  },
  calculateRoute: async (allowUpstream = false) => {
    const { choice, route, comparison, pendingRoute } = get();
    if (!choice || get().readOnly) return;
    const id = nextRequest();
    set({ routing: 'Seguindo o rio…', routingError: null });
    try {
      const result = pendingRoute ?? await hydro('trace', choice);
      if (id !== request) return;
      const { coords, info } = result;
      if (info.upstreamFromKm != null && !(pendingRoute && allowUpstream)) {
        set({ pendingRoute: result, routing: null });
        return;
      }
      set({ routing: 'Ajustando o traçado com OpenStreetMap…' });
      refinement = new AbortController();
      const line = await refineNewRoute(lineString(coords, { bho6: info }), refinement.signal);
      if (id !== request) return;
      refinement = undefined;
      const original = route?.source === 'imported' ? route : comparison;
      const name = [...new Set([choice[0].name, choice[1].name])].join(' → ');
      set({ ...idle, route: { line, name, source: 'bho6', lengthKm: lengthKm(line) },
        comparison: original, otherLines: original ? [original.line] : [],
        putIn: choice[0].point, takeOut: choice[1].point,
        hoverKm: null, selection: null, profile: null, profileLoading: false,
        profileError: null, chartOpen: true, picking: null });
      void get().fetchProfile();
    } catch (e) {
      if (id === request) set({ routing: null, routingError: (e as Error).message });
    }
  },
  retryOsm: async () => {
    const { route, routing, choice, profileLoading } = get();
    if (!route?.line.properties?.bho6 || routing || choice || profileLoading) return;
    const id = nextRequest();
    refinement = new AbortController();
    set({ routing: 'Atualizando traçado OSM…', osmNotice: null });
    const line = await refineNewRoute(route.line, refinement.signal, true);
    if (id !== request) return;
    refinement = undefined;
    if (get().route !== route) { set({ routing: null }); return; }
    if (line === route.line || line.properties?.osmUnavailable) {
      set({ routing: null, osmNotice: line !== route.line
        ? 'OSM indisponível. Traçado e perfil preservados.'
        : 'Nenhum novo trecho encontrado. Traçado e perfil preservados.' });
      return;
    }
    set({ routing: null, route: { ...route, line, lengthKm: lengthKm(line) },
      profile: null, profileError: null, selection: null, hoverKm: null,
      osmNotice: 'Traçado atualizado com o OpenStreetMap.' });
    await get().fetchProfile();
  },
  setProfile: (p) => set({ profile: p }),

  importTrack: (name, text) => {
    if (!get().readOnly) get().loadImport(parseTrackFile(name, text));
  },

  loadImport: (imp) => {
    if (get().readOnly) return;
    nextRequest();
    set({
      ...idle, comparison: null,
      route: imp.route,
      picking: null,
      hoverKm: null,
      chartOpen: true,
      otherLines: imp.otherLines,
      putIn: imp.putIn ? (imp.putIn.geometry.coordinates as LonLat) : null,
      takeOut: imp.takeOut ? (imp.takeOut.geometry.coordinates as LonLat) : null,
      waypoints: imp.waypoints.map((w) => ({ id: crypto.randomUUID(), color: WAYPOINT_DEFAULT_COLOR, ...w })),
      profile: null,
      selection: null,
      profileError: null,
    });
    void get().fetchProfile();
  },

  fetchProfile: async () => {
    const { route } = get();
    if (!route || get().readOnly) return;
    const req = ++profileReq;
    set({ profileLoading: true, profileError: null });
    try {
      let version: string | undefined;
      async function sample(points: LonLat[]) {
        if (!fns) throw new Error('Firebase unavailable');
        const call = httpsCallable<{ coords: LonLat[] }, {
          elevations: ElevationProfile['raw'];
          native?: ElevationProfile['native'];
          waterMask?: ElevationProfile['waterMask'];
          version?: string;
        }>(fns, 'sample_elevation', { timeout: 300_000 });
        const values: ElevationProfile['raw'] = [];
        const native: NonNullable<ElevationProfile['native']> = [];
        const mask: NonNullable<ElevationProfile['waterMask']> = [];
        // The callable accepts at most 20,000 coordinates per request.
        for (let i = 0; i < points.length; i += 20_000) {
          const res = await call({ coords: points.slice(i, i + 20_000) });
          if (get().route !== route) throw new Error('Route changed');
          version ??= res.data.version;
          values.push(...res.data.elevations);
          native.push(...(res.data.native ?? res.data.elevations));
          mask.push(...(res.data.waterMask ?? res.data.elevations.map(() => null)));
        }
        if (!values.some(v => v != null)) throw new Error('No DEM data');
        return { values, native, mask };
      }
      const { distKm, coords } = resample(route.line);
      const { values: raw, native, mask } = await sample(coords);
      if (get().route !== route) return;
      // Validate abrupt-break candidates against the native DEM cells.
      const turn = distKm.indexOf(route.line.properties?.bho6?.upstreamFromKm);
      const paths: LonLat[][] = [];
      const keys: number[] = [];
      for (const { index } of breakCandidates(raw, distKm, turn)) {
        paths.push(...pixelPaths(route.line, distKm, index));
        keys.push(index);
      }
      const breakCells: NonNullable<ElevationProfile['breakCells']> = {};
      if (paths.length && fns) {
        try {
          const call = httpsCallable<{ coords: LonLat[]; pixelPathLengths: number[] },
            { pixels?: (BreakSide | null)[] }>(fns, 'sample_elevation', { timeout: 60_000 });
          const res = await call({ coords: paths.flat(), pixelPathLengths: paths.map(p => p.length) });
          const pixels = res.data.pixels ?? [];
          // An old function build returns elevations here; only store real cells.
          if (pixels.length === paths.length) {
            keys.forEach((k, i) => breakCells[k] = [pixels[2 * i], pixels[2 * i + 1]]);
          }
        } catch { /* Candidates stay unvalidated and get normal smoothing. */ }
        if (get().route !== route) return;
      }
      const profile = processProfile(route.line, { distKm, coords, raw, native, waterMask: mask,
        sampleStepM: SAMPLE_STEP_M, breakCells, algoVersion: PROFILE_ALGO_VERSION,
        elevationSourceVersion: version });
      if (req !== profileReq || get().route !== route) return;
      set({ profile, profileLoading: false });
    } catch (e) {
      if (req !== profileReq || get().route !== route) return;
      set({
        profileLoading: false,
        profileError: !fns ? 'Firebase não configurado — sem acesso à função de elevação.'
          : e instanceof Error && 'code' in e && e.code === 'functions/unauthenticated'
          ? 'Entre com o Google para consultar a elevação.'
          : 'Não foi possível obter a elevação. Verifique a conexão e tente novamente.',
      });
    }
  },

  clearAll: () => {
    nextRequest();
    set({
      ...idle, comparison: null,
      picking: null,
      hoverKm: null,
      profileLoading: false,
      route: null,
      otherLines: [],
      putIn: null,
      takeOut: null,
      waypoints: [],
      profile: null,
      selection: null,
      profileError: null,
      images: null,
      imagesLoading: false,
      imagesError: null,
      readOnly: false,
      expedition: null,
      offlineHydro: null,
    });
  },

  loadDoc: (exp, { editable, hydro: hydroData, photos }) => {
    nextRequest();
    const profile = exp.profile?.raw?.some(v => v != null)
      ? processProfile(exp.route, exp.profile)
      : null;
    set({
      ...idle,
      comparison: null,
      picking: null,
      hoverKm: null,
      selection: null,
      // Toda abertura de /e/:id começa mapa-first — painéis abrem pela TopBar.
      chartOpen: false,
      sidebarOpen: false,
      route: {
        line: exp.route,
        name: exp.name,
        lengthKm: lengthKm(exp.route),
        source: exp.routeSource === 'bho6' || exp.routeSource === 'edited'
          ? exp.routeSource : 'imported',
      },
      otherLines: [],
      putIn: exp.putIn,
      takeOut: exp.takeOut,
      waypoints: exp.waypoints ?? [],
      profile,
      profileLoading: false,
      profileError: null,
      images: photos ?? null,
      imagesLoading: false,
      imagesError: null,
      ...imageFiltersState(exp.imageFilters),
      readOnly: !editable,
      expedition: {
        id: exp.id,
        mine: editable,
        name: exp.name,
        updatedAtMs: exp.updatedAtMs ?? exp.updatedAt?.toMillis() ?? null,
      },
      offlineHydro: hydroData ?? null,
    });
  },
}));

useStore.subscribe((state, prev) => {
  const { providerId, rivers, showLabels, slopeLayer, slopeScale, slopeWindowKm, markers } = state;
  if (providerId === prev.providerId && rivers === prev.rivers && showLabels === prev.showLabels &&
      slopeLayer === prev.slopeLayer && slopeScale === prev.slopeScale &&
      slopeWindowKm === prev.slopeWindowKm && markers === prev.markers) return;
  try {
    localStorage.setItem(LAYER_KEY, JSON.stringify({
      providerId, rivers, showLabels, slopeLayer, slopeScale, slopeWindowKm, markers,
    }));
  } catch {
    // Keep the controls usable when browser storage is blocked or full.
  }
});

// As estações pertencem à geometria da rota: troca de rota reseta e, se o painel
// de telemetria estiver aberto, já dispara a nova busca.
useStore.subscribe((state, prev) => {
  if (state.route === prev.route) return;
  if (state.telemetryStations || state.stationCode || state.telemetrySeries
      || state.telemetryError || state.seriesError) {
    useStore.setState(telemetryReset);
  }
  if (state.route && state.chartMode === 'telemetry' && !state.telemetryLoading) {
    void state.fetchStations();
  }
});

// Telemetria desabilitada offline: ao cair a conexão com o painel aberto, sai
// do modo — o marcador da estação some do mapa junto (applyTelemetry).
if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => {
    if (useStore.getState().chartMode === 'telemetry') {
      useStore.getState().setChartMode('elevation');
    }
  });
}

// As fotos pertencem à rota e aos pontos (marcadores + put-in/take-out):
// qualquer um alterado com o painel de imagens aberto dispara nova busca (o
// cache por coordenada+raio torna os centros intactos grátis).
useStore.subscribe((state, prev) => {
  if (state.chartMode !== 'images' || !state.chartOpen) return;
  if (state.waypoints !== prev.waypoints || state.putIn !== prev.putIn ||
      state.takeOut !== prev.takeOut || state.imageRadius !== prev.imageRadius ||
      state.route !== prev.route || state.imageSources !== prev.imageSources) {
    void state.fetchImages();
  }
});

// Filtro de pontos: ids que deixam de existir (marcador excluído, outra rota)
// são podados — seleção vazia significa "todos".
useStore.subscribe((state, prev) => {
  if (!state.imagePoints.size ||
      (state.waypoints === prev.waypoints && state.putIn === prev.putIn &&
       state.takeOut === prev.takeOut)) return;
  const valid = namedPointIds(state);
  if ([...state.imagePoints].every(id => valid.has(id))) return;
  useStore.setState({
    imagePoints: new Set([...state.imagePoints].filter(id => valid.has(id))),
  });
});

// Filtros do painel de imagens persistem no navegador e vão para o doc da
// expedição no salvamento da rota (RouteManager).
useStore.subscribe((state, prev) => {
  const { imagePoints, imageSources, imageRadius } = state;
  if (imagePoints === prev.imagePoints && imageSources === prev.imageSources &&
      imageRadius === prev.imageRadius) return;
  try {
    localStorage.setItem(IMG_FILTER_KEY, JSON.stringify({
      p: [...imagePoints], s: [...imageSources], r: imageRadius }));
  } catch {
    // Keep the controls usable when browser storage is blocked or full.
  }
});

useStore.subscribe((state, prev) => {
  const keys = ['route', 'otherLines', 'comparison', 'putIn', 'takeOut', 'profile',
    'waypoints', 'stationCode', 'telemetryRange'] as const;
  // Modo leitura (link de terceiros) nunca toca a sessão do editor.
  if (state.readOnly || keys.every(k => state[k] === prev[k])) return;
  persistSession({
    route: state.route,
    otherLines: state.otherLines,
    comparison: state.comparison,
    putIn: state.putIn,
    takeOut: state.takeOut,
    profile: state.profile,
    waypoints: state.waypoints,
    telemetryStation: state.stationCode,
    telemetryRange: state.telemetryRange,
  });
});

// Console diagnostics: window.__perfilCsv() exports the station table.
if (typeof window !== 'undefined') {
  (window as unknown as { __perfilCsv?: () => string }).__perfilCsv = () => {
    const p = useStore.getState().profile;
    return p ? profileDiagnosticsCsv(p) : 'sem perfil';
  };
}
