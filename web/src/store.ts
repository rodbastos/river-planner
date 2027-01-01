import { create } from 'zustand';
import { httpsCallable } from 'firebase/functions';
import { doc, getDoc } from 'firebase/firestore';
import { lineString, point as tpoint } from '@turf/helpers';
import distance from '@turf/distance';
import { hydro, type Choice, type Candidate, type Queries } from './lib/hydro';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import { auth, db, fns } from './lib/firebase';
import { getProvider, listProviders } from './lib/basemaps';
import { parseTrackFile } from './lib/geoparse';
import { refineNewRoute } from './lib/refine';
import { searchCommonsImages } from './lib/commons';
import { searchPlacesPhotos, gmapsEnabled } from './lib/gmaps';
import { searchInatPhotos } from './lib/inat';
import { searchFlickrPhotos, flickrEnabled } from './lib/flickr';
import { deleteUserPhoto, importUserPhotos, searchUserPhotos, uploadUserPhotoAt } from './lib/userphotos';
import { lengthKm, resample, processProfile, breakCandidates, pixelPaths, profileDiagnosticsCsv,
  straightKm, SAMPLE_STEP_M, PROFILE_ALGO_VERSION, type SlopeScale } from './lib/geo';
import type { BridgeCrossing } from './lib/bridges';
import type { SharedExpedition } from './lib/expeditions';
import { WAYPOINT_DEFAULT_COLOR } from './types';
import type { BreakSide, ChartMode, ElevationProfile, ElevationSource, GeoPhoto, LonLat, RouteData, TelemetrySample, TelemetryStation, TelemetryStats, TrackImport, Waypoint } from './types';

const LAYER_KEY = 'river-planner:layers:v1';
const VIEW_KEY = 'river-planner:view:v1';
const SESSION_KEY = 'river-planner:session:v1';
const LAST_UID_KEY = 'river-planner:last-uid:v1';
const HIDDEN_KEY = 'river-planner:hidden-images:v1';
const HIDDEN_BRIDGES_KEY = 'river-planner:hidden-bridges:v1';
export const SLOPE_WINDOWS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
// Limites com margem sob os free tiers por SKU (5.000 e 1.000/mês) — o
// Monitoring atrasa ~1-4 min, então pausar antes evita estourar pra área paga.
export const GMAPS_SEARCH_LIMIT = 4800;
export const GMAPS_MEDIA_LIMIT = 950;
// Places busca num raio fixo e pequeno — o seletor do painel vale só pro Commons.
const GMAPS_RADIUS_M = 250;

const ELEVATION_SOURCE_IDS: ElevationSource[] = ['COPERNICUS_GLO30', 'ALOS_AW3D30'];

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
    elevationSource: 'COPERNICUS_GLO30' as ElevationSource, markers: true,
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
      elevationSource: ELEVATION_SOURCE_IDS.includes(saved.elevationSource)
        ? saved.elevationSource as ElevationSource : defaults.elevationSource,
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
  /** Raio da busca, em metros (geosearch máx. 10 km). */
  imageRadius: number;
  /** Filtro do painel: null = todos os pontos. */
  imageWaypointId: string | null;
  /** Filtro do painel por fonte: null = todas. */
  imageSource: GeoPhoto['source'] | null;
  /** Fotos ocultadas pelo usuário (ids), persistidas em localStorage. */
  hiddenImages: Set<string>;
  /** Pontes ocultadas pelo usuário (ids das travessias), persistidas em localStorage. */
  hiddenBridges: Set<string>;
  /** Status do último upload de fotos ('Importando…' ou resultado); null = ocioso. */
  photoImport: string | null;
  /** Foto aberta no lightbox (clique no grid do painel ou no popup do marcador). */
  photoView: GeoPhoto | null;
  /** Chamadas Google no mês (Firestore api_usage/gmaps); null = não carregado. */
  gmapsUsage: { search: number; media: number } | null;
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
  setElevationSource: (v: ElevationSource) => void;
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
  setImageWaypoint: (id: string | null) => void;
  setImageSource: (s: GeoPhoto['source'] | null) => void;
  loadGmapsUsage: () => Promise<void>;
  setSidebarOpen: (v: boolean) => void;
  setRoute: (r: RouteData | null) => void;
  setPutIn: (v: LonLat | null) => void;
  setTakeOut: (v: LonLat | null) => void;
  addWaypoint: (point: LonLat, init?: { note?: string; obs?: string; color?: string }) => void;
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
// Google separado: chave sem raio (GMAPS_RADIUS_M é fixo) — trocar o raio do
// seletor refaz só a busca do Commons, não gasta a cota do Places.
// Guarda a Promise in-flight: fetchImages concorrente compartilha a mesma
// chamada em vez de disparar um segundo searchNearby.
const gmapsCache = new Map<string, Promise<GeoPhoto[]>>();
// ~11 m de precisão: re-snap/reimport do mesmo ponto reusa o cache.
const gmapsKey = (p: LonLat) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
// Perfis por provider para a mesma geometria — alternar a fonte não repete a consulta.
const profileCache = new WeakMap<Feature<LineString>, Map<ElevationSource, ElevationProfile>>();
function cacheProfile(line: Feature<LineString>, source: ElevationSource, p: ElevationProfile) {
  let m = profileCache.get(line);
  if (!m) profileCache.set(line, m = new Map());
  m.set(source, p);
}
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
  imageRadius: 5000,
  imageWaypointId: null,
  imageSource: null,
  photoImport: null,
  photoView: null,
  hiddenImages: loadHiddenSet(HIDDEN_KEY),
  hiddenBridges: loadHiddenSet(HIDDEN_BRIDGES_KEY),
  gmapsUsage: null,
  ...bootLayers,
  // O provider do perfil restaurado manda; sem perfil, a última fonte usada.
  elevationSource: bootSession?.profile?.elevationSource ?? bootLayers.elevationSource,
  chartMode: 'elevation',
  chartOpen: true,
  sidebarOpen: true,
  picking: null,

  setHoverKm: (v) => set({ hoverKm: v }),
  setSelection: (v) => set({ selection: v }),
  setSlopeWindowKm: (v) => set({ slopeWindowKm: v }),
  setSlopeLayer: (v) => set({ slopeLayer: v }),
  setSlopeScale: (v) => set({ slopeScale: v }),
  setElevationSource: (v) => {
    if (v === get().elevationSource) return;
    const { route, profile } = get();
    // Guarda o perfil atual antes de trocar — voltar à fonte não refaz a consulta.
    if (route && profile) {
      cacheProfile(route.line, profile.elevationSource ?? 'COPERNICUS_GLO30', profile);
    }
    const cached = route ? profileCache.get(route.line)?.get(v) ?? null : null;
    // Invalida fetches em andamento de outra fonte; com cache o spinner some já.
    profileReq++;
    set({ elevationSource: v, profileError: null,
      profileLoading: !!(route && !cached), ...(route ? { profile: cached } : {}) });
    if (route && !cached) void get().fetchProfile();
  },
  setShowLabels: (v) => set({ showLabels: v }),
  setChartMode: (v) => {
    set({ chartMode: v });
    if (v === 'telemetry' && !get().telemetryStations && !get().telemetryLoading) {
      void get().fetchStations();
    }
    if (v === 'images') {
      void get().loadGmapsUsage();
      if (!get().images && !get().imagesLoading) void get().fetchImages();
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
    const f = get().imageWaypointId;
    set({ ...idle, putIn, takeOut, picking: null,
      imageWaypointId: (f === 'putin' && !putIn) || (f === 'takeout' && !takeOut) ? null : f });
  },
  addWaypoint: (point, init) => {
    if (get().readOnly) return;
    set({
    waypoints: [...get().waypoints, { id: crypto.randomUUID(), point,
      note: init?.note ?? '', color: init?.color ?? WAYPOINT_DEFAULT_COLOR,
      ...(init?.obs ? { obs: init.obs } : {}) }],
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
      color: WAYPOINT_DEFAULT_COLOR, origin: 'bridge' as const, ref: c.id }));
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
      imageWaypointId: get().imageWaypointId === id ? null : get().imageWaypointId,
    });
  },
  setImageRadius: (v) => set({ imageRadius: v }),
  setImageWaypoint: (id) => set({ imageWaypointId: id }),
  setImageSource: (v) => set({ imageSource: v }),
  setPhotoView: (p) => set({ photoView: p }),
  loadGmapsUsage: async () => {
    if (!fns) return;
    try {
      const call = httpsCallable<unknown, { search?: number; media?: number }>(
        fns, 'gmaps_usage');
      const { data } = await call({});
      set({ gmapsUsage: { search: data.search ?? 0, media: data.media ?? 0 } });
    } catch { /* Function/Monitoring indisponível — não bloqueia. */ }
  },
  fetchImages: async (force = false) => {
    const { waypoints, putIn, takeOut, imageRadius } = get();
    // Put-in e take-out entram como centros de busca com ids sintéticos.
    const centers = [
      ...(putIn ? [{ id: 'putin', point: putIn as LonLat }] : []),
      ...waypoints.map(w => ({ id: w.id, point: w.point as LonLat })),
      ...(takeOut ? [{ id: 'takeout', point: takeOut as LonLat }] : []),
    ];
    if (!centers.length) {
      set({ images: [], imagesLoading: false, imagesError: null });
      return;
    }
    const id = ++imagesReq;
    set({ imagesLoading: true, imagesError: null });
    if (gmapsEnabled && get().gmapsUsage == null) await get().loadGmapsUsage();
    if (id !== imagesReq) return;
    const u = get().gmapsUsage;
    const gBlocked = gmapsEnabled && u != null &&
      (u.search >= GMAPS_SEARCH_LIMIT || u.media >= GMAPS_MEDIA_LIMIT);
    const gOk = gmapsEnabled && !gBlocked;
    let failed = 0, gDenied = false, inatFailed = false, fDenied = false,
      flickrFailed = false, userFailed = false;
    const lists = await Promise.all(centers.map(async (c) => {
      const key = `${c.point[0]},${c.point[1]}|${imageRadius}`;
      // iNaturalist, Flickr e fotos de usuários em paralelo com catch próprio —
      // falha de uma fonte não derruba o ponto.
      const cached = !force && inatCache.get(key);
      const inatP = cached
        ? Promise.resolve(cached)
        : searchInatPhotos(c.point, imageRadius)
            .then(r => { inatCache.set(key, r); return r; })
            .catch(() => { inatFailed = true; return [] as GeoPhoto[]; });
      const fCached = flickrEnabled && !force ? flickrCache.get(key) : undefined;
      const flickrP = !flickrEnabled
        ? Promise.resolve([] as GeoPhoto[])
        : fCached
          ? Promise.resolve(fCached)
          : searchFlickrPhotos(c.point, imageRadius)
              .then(r => { flickrCache.set(key, r); return r; })
              .catch(e => {
                if (/inválid/.test((e as Error).message)) fDenied = true; else flickrFailed = true;
                return [] as GeoPhoto[];
              });
      const uCached = !force && userPhotosCache.get(key);
      const userP = uCached
        ? Promise.resolve(uCached)
        : searchUserPhotos(c.point, imageRadius)
            .then(r => { userPhotosCache.set(key, r); return r; })
            .catch(() => { userFailed = true; return [] as GeoPhoto[]; });
      try {
        const gkey = gmapsKey(c.point);
        // Places ignora o force: o resultado da mesma coordenada é estável e cada
        // searchNearby é tarifado — o botão refresh refaz só as fontes gratuitas.
        let gReq = gOk ? gmapsCache.get(gkey) : undefined;
        if (gOk && !gReq) {
          gReq = searchPlacesPhotos(c.point, GMAPS_RADIUS_M);
          gmapsCache.set(gkey, gReq);
        }
        // Falha sai do cache — a próxima busca retenta em vez de reter o erro.
        const gPhotos = gReq && await gReq.catch(e => {
          gDenied ||= /inválid/.test((e as Error).message);
          if (gmapsCache.get(gkey) === gReq) gmapsCache.delete(gkey);
          return [] as GeoPhoto[];
        });
        let commons = !force && commonsCache.get(key);
        if (!commons) {
          commons = await searchCommonsImages(c.point, imageRadius);
          commonsCache.set(key, commons);
        }
        return [...(gPhotos ?? []), ...commons,
          ...await inatP, ...await flickrP, ...await userP];
      } catch { failed++; return [...await inatP, ...await flickrP, ...await userP]; }
    }));
    if (id !== imagesReq) return;
    const seen = new Set<string>();
    const hidden = get().hiddenImages;
    const merged = lists.flat()
      .filter(p => !seen.has(p.id) && !hidden.has(p.id) && seen.add(p.id));
    const order = new Map(centers.map((c, i) => [c.id, i]));
    // Cada foto fica atribuída ao ponto mais próximo dela.
    const images = merged.map(p => {
      let wpid = '', dist = Infinity;
      for (const c of centers) {
        const d = distance(tpoint(p.point), tpoint(c.point), { units: 'meters' });
        if (d < dist) { dist = d; wpid = c.id; }
      }
      return { ...p, wpid, dist };
    }).sort((a, b) => (order.get(a.wpid) ?? 0) - (order.get(b.wpid) ?? 0) || a.dist - b.dist);
    set({ images, imagesLoading: false,
      imagesError: [
        failed === centers.length
          ? 'Não foi possível consultar o Wikimedia Commons.'
          : failed ? `Sem resposta para ${failed} ${failed === 1 ? 'ponto' : 'pontos'}.` : null,
        gDenied ? 'Google Places: verifique a chave (API ativada e billing).' : null,
        gBlocked ? 'Google Places pausado: limite mensal gratuito atingido.' : null,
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
      // outras fontes (em especial o Places, que é tarifado).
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
  setProfile: (p) => {
    const { route } = get();
    if (route && p) cacheProfile(route.line, p.elevationSource ?? 'COPERNICUS_GLO30', p);
    set({ profile: p, ...(p ? { elevationSource: p.elevationSource ?? get().elevationSource } : {}) });
  },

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
    const { route, elevationSource } = get();
    if (!route || get().readOnly) return;
    const source = elevationSource;
    const req = ++profileReq;
    set({ profileLoading: true, profileError: null });
    try {
      let version: string | undefined;
      async function sample(points: LonLat[]) {
        if (!fns) throw new Error('Firebase unavailable');
        const call = httpsCallable<{ coords: LonLat[]; source: ElevationSource }, {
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
          const res = await call({ coords: points.slice(i, i + 20_000), source });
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
          const call = httpsCallable<{ coords: LonLat[]; pixelPathLengths: number[]; source: ElevationSource },
            { pixels?: (BreakSide | null)[] }>(fns, 'sample_elevation', { timeout: 60_000 });
          const res = await call({ coords: paths.flat(), pixelPathLengths: paths.map(p => p.length), source });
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
        elevationSource: source, elevationSourceVersion: version });
      cacheProfile(route.line, source, profile);
      // Uma resposta tardia fica no cache, mas não vira o perfil ativo.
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
      imageWaypointId: null,
      imageSource: null,
      readOnly: false,
      expedition: null,
      offlineHydro: null,
    });
  },

  loadDoc: (exp, { editable, hydro: hydroData }) => {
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
      chartOpen: true,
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
      images: null,
      imagesLoading: false,
      imagesError: null,
      imageWaypointId: null,
      imageSource: null,
      readOnly: !editable,
      expedition: {
        id: exp.id,
        mine: editable,
        name: exp.name,
        updatedAtMs: exp.updatedAtMs ?? exp.updatedAt?.toMillis() ?? null,
      },
      offlineHydro: hydroData ?? null,
      ...(profile ? { elevationSource: profile.elevationSource ?? 'COPERNICUS_GLO30' } : {}),
    });
  },
}));

useStore.subscribe((state, prev) => {
  const { providerId, rivers, showLabels, slopeLayer, slopeScale, slopeWindowKm, elevationSource, markers } = state;
  if (providerId === prev.providerId && rivers === prev.rivers && showLabels === prev.showLabels &&
      slopeLayer === prev.slopeLayer && slopeScale === prev.slopeScale &&
      slopeWindowKm === prev.slopeWindowKm && elevationSource === prev.elevationSource &&
      markers === prev.markers) return;
  try {
    localStorage.setItem(LAYER_KEY, JSON.stringify({
      providerId, rivers, showLabels, slopeLayer, slopeScale, slopeWindowKm, elevationSource, markers,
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

// As fotos pertencem aos pontos (marcadores + put-in/take-out): qualquer um
// alterado com o painel de imagens aberto dispara nova busca (o cache por
// coordenada+raio torna os pontos intactos grátis).
useStore.subscribe((state, prev) => {
  if (state.chartMode !== 'images' || !state.chartOpen) return;
  if (state.waypoints !== prev.waypoints || state.putIn !== prev.putIn ||
      state.takeOut !== prev.takeOut || state.imageRadius !== prev.imageRadius) {
    void state.fetchImages();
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
