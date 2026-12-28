import { create } from 'zustand';
import { httpsCallable } from 'firebase/functions';
import { lineString } from '@turf/helpers';
import { hydro, type Choice, type Candidate, type Queries } from './lib/hydro';
import type { Feature, LineString } from 'geojson';
import { fns } from './lib/firebase';
import { getProvider, listProviders } from './lib/basemaps';
import { parseTrackFile } from './lib/geoparse';
import { lateralSamples, lengthKm, PROFILE_RADII, resample, processElevations, sectionMinima, type SlopeScale } from './lib/geo';
import type { ElevationProfile, LonLat, RouteData, TrackImport } from './types';

const LAYER_KEY = 'river-planner:layers:v1';
const VIEW_KEY = 'river-planner:view:v1';
const SESSION_KEY = 'river-planner:session:v1';
export const SLOPE_WINDOWS = [0.5, 1, 2, 5, 10, 20];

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
  name: string;
  saved: { id: string; ownerId: string; name: string } | null;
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
      profile: s.profile ?? null,
      comparison: s.comparison ?? null,
      name: typeof s.name === 'string' ? s.name : s.route.name ?? '',
      saved: s.saved?.id && s.saved?.ownerId
        ? { id: s.saved.id, ownerId: s.saved.ownerId, name: s.saved.name ?? '' }
        : null,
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
  editing: boolean;
  applyEdit: (line: Feature<LineString>) => void;
  otherLines: Feature<LineString>[];
  putIn: LonLat | null;
  takeOut: LonLat | null;
  profile: ElevationProfile | null;
  profileLoading: boolean;
  profileError: string | null;
  hoverKm: number | null;
  selection: [number, number] | null;
  chartMode: 'elevation' | 'slope';
  chartOpen: boolean;
  sidebarOpen: boolean;
  picking: 'putIn' | 'takeOut' | null;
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

  setHoverKm: (v: number | null) => void;
  setSelection: (v: [number, number] | null) => void;
  setSlopeWindowKm: (v: number) => void;
  setSlopeLayer: (v: boolean) => void;
  setSlopeScale: (v: SlopeScale) => void;
  setShowLabels: (v: boolean) => void;
  setChartMode: (v: 'elevation' | 'slope') => void;
  setChartOpen: (v: boolean) => void;
  setSidebarOpen: (v: boolean) => void;
  setRoute: (r: RouteData | null) => void;
  setPutIn: (v: LonLat | null) => void;
  setTakeOut: (v: LonLat | null) => void;
  importTrack: (name: string, text: string) => void;
  loadImport: (imp: TrackImport) => void;
  fetchProfile: (radiusM?: number) => Promise<void>;
  requestedRadiusM: number;
  setProfile: (p: ElevationProfile | null) => void;
  clearAll: () => void;
}

const idle = { candidates: null, choice: null, focusPoint: 0 as const, routing: null, routingError: null, pendingRoute: null };
let request = 0;
// Keep alternate profiles in memory only so saved routes don't grow with every comparison.
const minimaCache = new WeakMap<ElevationProfile['raw'], Map<number, ElevationProfile['raw']>>();
const bootSession = loadSession();

export const useStore = create<AppState>((set, get) => ({
  ...idle,
  comparison: bootSession?.comparison ?? null,
  editing: false,
  applyEdit: (line) => {
    const { route, editing } = get();
    if (!editing || !route) return;
    set({ ...idle, editing: false, route: { ...route, line, source: 'edited', lengthKm: lengthKm(line) },
      profile: null, selection: null, hoverKm: null, profileError: null, chartOpen: true });
    void get().fetchProfile();
  },
  route: bootSession?.route ?? null,
  otherLines: bootSession?.otherLines ?? [],
  putIn: bootSession?.putIn ?? null,
  takeOut: bootSession?.takeOut ?? null,
  profile: bootSession?.profile ?? null,
  profileLoading: false,
  requestedRadiusM: 0,
  profileError: null,
  hoverKm: null,
  selection: null,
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
  setChartMode: (v) => set({ chartMode: v }),
  setChartOpen: (v) => set({ chartOpen: v }),
  setSidebarOpen: (v) => set({ sidebarOpen: v }),
  setRoute: (r) => set({ route: r, profile: null, selection: null }),
  setPutIn: (v) => get().setPoints(v, get().takeOut),
  setTakeOut: (v) => get().setPoints(get().putIn, v),
  setPoints: (putIn, takeOut) => {
    request++;
    set({ ...idle, putIn, takeOut, picking: null });
  },
  findRivers: async () => {
    const { putIn, takeOut } = get();
    if (!putIn || !takeOut) return;
    const id = ++request;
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
    const id = ++request;
    set({ routing: 'Seguindo o rio…', routingError: null });
    try {
      const result = pendingRoute ?? await hydro('trace', choice);
      if (id !== request) return;
      const { coords, info } = result;
      if (info.upstreamFromKm != null && !(pendingRoute && allowUpstream)) {
        set({ pendingRoute: result, routing: null });
        return;
      }
      const line = lineString(coords, { bho6: info });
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
  setProfile: (p) => set({ profile: p }),

  importTrack: (name, text) => get().loadImport(parseTrackFile(name, text)),

  loadImport: (imp) => {
    request++;
    set({
      ...idle, comparison: null,
      route: imp.route,
      picking: null,
      hoverKm: null,
      chartOpen: true,
      otherLines: imp.otherLines,
      putIn: imp.putIn ? (imp.putIn.geometry.coordinates as LonLat) : null,
      takeOut: imp.takeOut ? (imp.takeOut.geometry.coordinates as LonLat) : null,
      profile: null,
      selection: null,
      profileError: null,
    });
    void get().fetchProfile();
  },

  fetchProfile: async (radiusM = 0) => {
    const { route, profile: current } = get();
    if (!route || (radiusM !== 0 && !PROFILE_RADII.includes(radiusM))) return;
    set({ profileLoading: true, profileError: null, requestedRadiusM: radiusM });
    try {
      async function sample(points: LonLat[]) {
        if (!fns) throw new Error('Firebase unavailable');
        const call = httpsCallable<{ coords: LonLat[] }, { elevations: ElevationProfile['raw'] }>(
          fns, 'sample_elevation', { timeout: 300_000 }
        );
        const values: ElevationProfile['raw'] = [];
        // The callable accepts at most 20,000 coordinates per request.
        for (let i = 0; i < points.length; i += 20_000) {
          const res = await call({ coords: points.slice(i, i + 20_000) });
          if (get().route !== route) throw new Error('Route changed');
          values.push(...res.data.elevations);
        }
        if (!values.some(v => v != null)) throw new Error('No DEM data');
        return values;
      }
      const { distKm, coords } = current ?? resample(route.line, 0.25);
      const raw = current?.raw ?? await sample(coords);
      const cache = minimaCache.get(raw) ?? new Map<number, ElevationProfile['raw']>();
      minimaCache.set(raw, cache);
      if (current?.radiusM && current.minima) cache.set(current.radiusM, current.minima);
      if (radiusM && !cache.has(radiusM)) {
        const fromM = Math.max(0, ...PROFILE_RADII.filter(m => m < radiusM && cache.has(m)));
        const sides = await sample(lateralSamples(route.line, { distKm, coords }, radiusM, fromM));
        const results = sectionMinima(cache.get(fromM) ?? raw, sides, radiusM, fromM);
        results.forEach((values, m) => cache.set(m, values));
      }
      if (get().route !== route) return;
      const minima = cache.get(radiusM);
      const smooth = processElevations(minima ?? raw,
        distKm.indexOf(route.line.properties?.bho6?.upstreamFromKm));
      const profile = { distKm, coords, raw, radiusM, minima, smooth };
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
    request++;
    set({
      ...idle, comparison: null,
      picking: null,
      hoverKm: null,
      profileLoading: false,
      route: null,
      otherLines: [],
      putIn: null,
      takeOut: null,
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

useStore.subscribe((state, prev) => {
  const keys = ['route', 'otherLines', 'comparison', 'putIn', 'takeOut', 'profile'] as const;
  if (keys.every(k => state[k] === prev[k])) return;
  persistSession({
    route: state.route,
    otherLines: state.otherLines,
    comparison: state.comparison,
    putIn: state.putIn,
    takeOut: state.takeOut,
    profile: state.profile,
  });
});
