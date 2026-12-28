import { create } from 'zustand';
import { httpsCallable } from 'firebase/functions';
import { doc, getDoc } from 'firebase/firestore';
import { lineString } from '@turf/helpers';
import { hydro, type Choice, type Candidate, type Queries } from './lib/hydro';
import type { Feature, LineString } from 'geojson';
import { db, fns } from './lib/firebase';
import { getProvider, listProviders } from './lib/basemaps';
import { parseTrackFile } from './lib/geoparse';
import { refineNewRoute } from './lib/refine';
import { lengthKm, resample, processProfile, breakCandidates, pixelPaths, profileDiagnosticsCsv,
  SAMPLE_STEP_M, PROFILE_ALGO_VERSION, type SlopeScale } from './lib/geo';
import { WAYPOINT_DEFAULT_COLOR } from './types';
import type { BreakSide, ChartMode, ElevationProfile, LonLat, RouteData, TelemetrySample, TelemetryStation, TelemetryStats, TrackImport, Waypoint } from './types';

const LAYER_KEY = 'river-planner:layers:v1';
const VIEW_KEY = 'river-planner:view:v1';
const SESSION_KEY = 'river-planner:session:v1';
export const SLOPE_WINDOWS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20];

function loadLayers() {
  const defaults = {
    providerId: getProvider().id, rivers: false, showLabels: false,
    slopeLayer: false, slopeScale: 'absolute' as SlopeScale, slopeWindowKm: 5,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(LAYER_KEY) ?? '{}');
    return {
      providerId: listProviders().find(p => p.id === saved.providerId)?.id ?? defaults.providerId,
      rivers: saved.rivers === true,
      showLabels: saved.showLabels === true,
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

function readSession(): SessionDoc | null {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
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
            obs: typeof w.obs === 'string' ? w.obs : undefined,
            color: typeof w.color === 'string' ? w.color : undefined }]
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
    const next = { ...JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}'), ...patch };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    } catch {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ ...next, profile: null }));
    }
  } catch { /* Keep the app usable when browser storage is blocked or full. */ }
}

interface AppState extends ReturnType<typeof loadLayers> {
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
  setSidebarOpen: (v: boolean) => void;
  setRoute: (r: RouteData | null) => void;
  setPutIn: (v: LonLat | null) => void;
  setTakeOut: (v: LonLat | null) => void;
  addWaypoint: (point: LonLat) => void;
  updateWaypoint: (id: string, patch: Partial<Omit<Waypoint, 'id'>>) => void;
  removeWaypoint: (id: string) => void;
  flyTo: (point: LonLat) => void;
  importTrack: (name: string, text: string) => void;
  loadImport: (imp: TrackImport) => void;
  fetchProfile: () => Promise<void>;
  setProfile: (p: ElevationProfile | null) => void;
  clearAll: () => void;
}

const idle = { candidates: null, choice: null, focusPoint: 0 as const, routing: null, routingError: null, pendingRoute: null, osmNotice: null };
const telemetryReset = { telemetryStations: null, telemetryLoading: false, telemetryError: null,
  stationCode: null, telemetrySeries: null, telemetryStats: null, statsStatus: 'idle' as const,
  seriesLoading: false, seriesError: null };
const seriesCache = new Map<string, TelemetrySample[]>();
const statsCache = new Map<string, TelemetryStats>();
let request = 0;
let refinement: AbortController | undefined;
function nextRequest() {
  refinement?.abort();
  refinement = undefined;
  return ++request;
}
const bootSession = loadSession();

export const useStore = create<AppState>((set, get) => ({
  ...idle,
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
  ...loadLayers(),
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
    set({ chartMode: v });
    if (v === 'telemetry' && !get().telemetryStations && !get().telemetryLoading) {
      void get().fetchStations();
    }
  },
  setChartOpen: (v) => set((s) => ({
    chartOpen: v,
    // Fechar o painel no modo telemetria sai do modo — some o marcador no mapa.
    chartMode: !v && s.chartMode === 'telemetry' ? 'elevation' : s.chartMode,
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
    nextRequest();
    set({ ...idle, putIn, takeOut, picking: null });
  },
  addWaypoint: (point) => set({
    waypoints: [...get().waypoints, { id: crypto.randomUUID(), point, note: '', color: WAYPOINT_DEFAULT_COLOR }],
  }),
  updateWaypoint: (id, patch) => set({
    waypoints: get().waypoints.map((w) => w.id === id ? { ...w, ...patch } : w),
  }),
  removeWaypoint: (id) => set({
    waypoints: get().waypoints.filter((w) => w.id !== id),
  }),
  flyTo: (point) => set({ mapTarget: { point, seq: (get().mapTarget?.seq ?? 0) + 1 } }),
  findRivers: async () => {
    const { putIn, takeOut } = get();
    if (!putIn || !takeOut) return;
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
    if (!choice) return;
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

  importTrack: (name, text) => get().loadImport(parseTrackFile(name, text)),

  loadImport: (imp) => {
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
    if (!route) return;
    set({ profileLoading: true, profileError: null });
    try {
      async function sample(points: LonLat[]) {
        if (!fns) throw new Error('Firebase unavailable');
        const call = httpsCallable<{ coords: LonLat[] }, {
          elevations: ElevationProfile['raw'];
          native?: ElevationProfile['native'];
          waterMask?: ElevationProfile['waterMask'];
        }>(fns, 'sample_elevation', { timeout: 300_000 });
        const values: ElevationProfile['raw'] = [];
        const native: NonNullable<ElevationProfile['native']> = [];
        const mask: NonNullable<ElevationProfile['waterMask']> = [];
        // The callable accepts at most 20,000 coordinates per request.
        for (let i = 0; i < points.length; i += 20_000) {
          const res = await call({ coords: points.slice(i, i + 20_000) });
          if (get().route !== route) throw new Error('Route changed');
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
        sampleStepM: SAMPLE_STEP_M, breakCells, algoVersion: PROFILE_ALGO_VERSION });
      set({ profile, profileLoading: false });
    } catch (e) {
      if (get().route !== route) return;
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
    });
  },
}));

useStore.subscribe((state, prev) => {
  const { providerId, rivers, showLabels, slopeLayer, slopeScale, slopeWindowKm } = state;
  if (providerId === prev.providerId && rivers === prev.rivers && showLabels === prev.showLabels &&
      slopeLayer === prev.slopeLayer && slopeScale === prev.slopeScale && slopeWindowKm === prev.slopeWindowKm) return;
  try {
    localStorage.setItem(LAYER_KEY, JSON.stringify({
      providerId, rivers, showLabels, slopeLayer, slopeScale, slopeWindowKm,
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

useStore.subscribe((state, prev) => {
  const keys = ['route', 'otherLines', 'comparison', 'putIn', 'takeOut', 'profile',
    'waypoints', 'stationCode', 'telemetryRange'] as const;
  if (keys.every(k => state[k] === prev[k])) return;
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
