import { create } from 'zustand';
import { httpsCallable } from 'firebase/functions';
import { lineString } from '@turf/helpers';
import { hydro, type Choice, type Candidate, type Queries } from './lib/hydro';
import type { Feature, LineString } from 'geojson';
import { fns } from './lib/firebase';
import { getProvider, listProviders } from './lib/basemaps';
import { parseTrackFile } from './lib/geoparse';
import { lengthKm, resample, processElevations, type SlopeScale } from './lib/geo';
import type { ElevationProfile, LonLat, RouteData, TrackImport } from './types';

const LAYER_KEY = 'river-planner:layers:v1';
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

interface AppState extends ReturnType<typeof loadLayers> {
  route: RouteData | null;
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
  fetchProfile: () => Promise<void>;
  setProfile: (p: ElevationProfile | null) => void;
  clearAll: () => void;
}

const idle = { candidates: null, choice: null, focusPoint: 0 as const, routing: null, routingError: null, pendingRoute: null };
let request = 0;

export const useStore = create<AppState>((set, get) => ({
  ...idle,
  comparison: null,
  route: null,
  otherLines: [],
  putIn: null,
  takeOut: null,
  profile: null,
  profileLoading: false,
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

  fetchProfile: async () => {
    const { route } = get();
    if (!route) return;
    if (!fns) {
      set({ profileError: 'Firebase não configurado — sem acesso à função de elevação.' });
      return;
    }
    set({ profileLoading: true, profileError: null });
    try {
      const { distKm, coords } = resample(route.line, 0.25);
      const call = httpsCallable<{ coords: LonLat[] }, { elevations: (number | null)[] }>(
        fns,
        'sample_elevation'
      );
      const res = await call({ coords });
      if (get().route !== route) return;
      const raw = res.data.elevations;
      const profile: ElevationProfile = {
        distKm,
        coords,
        raw,
        smooth: processElevations(raw, distKm.indexOf(route.line.properties?.bho6?.upstreamFromKm)),
      };
      set({ profile, profileLoading: false });
    } catch (e) {
      if (get().route !== route) return;
      set({
        profileLoading: false,
        profileError: e instanceof Error && 'code' in e && e.code === 'functions/unauthenticated'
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
