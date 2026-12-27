import { create } from 'zustand';
import { httpsCallable } from 'firebase/functions';
import { lineString } from '@turf/helpers';
import { hydro, type Choice, type Candidate } from './lib/hydro';
import type { Feature, LineString } from 'geojson';
import { fns } from './lib/firebase';
import { parseTrackFile } from './lib/geoparse';
import { lengthKm, resample, processElevations, type SlopeScale } from './lib/geo';
import type { ElevationProfile, LonLat, RouteData, TrackImport } from './types';

interface AppState {
  expeditionName: string;
  route: RouteData | null;
  otherLines: Feature<LineString>[];
  putIn: LonLat | null;
  takeOut: LonLat | null;
  profile: ElevationProfile | null;
  profileLoading: boolean;
  profileError: string | null;
  hoverKm: number | null;
  selection: [number, number] | null;
  slopeWindowKm: number;
  slopeLayer: boolean;
  slopeScale: SlopeScale;
  showLabels: boolean;
  chartMode: 'elevation' | 'slope';
  chartOpen: boolean;
  sidebarOpen: boolean;
  picking: 'putIn' | 'takeOut' | null;
  candidates: [Candidate[], Candidate[]] | null;
  choice: Choice | null;
  focusPoint: 0 | 1;
  routing: string | null;
  routingError: string | null;
  comparison: RouteData | null;
  setPoints: (a: LonLat | null, b: LonLat | null) => void;
  findRivers: () => Promise<void>;
  calculateRoute: () => Promise<void>;

  setExpeditionName: (n: string) => void;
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

const idle = { candidates: null, choice: null, focusPoint: 0 as const, routing: null, routingError: null };
let request = 0;

export const useStore = create<AppState>((set, get) => ({
  ...idle,
  comparison: null,
  expeditionName: 'Nova expedição',
  route: null,
  otherLines: [],
  putIn: null,
  takeOut: null,
  profile: null,
  profileLoading: false,
  profileError: null,
  hoverKm: null,
  selection: null,
  slopeWindowKm: 5,
  slopeLayer: false,
  slopeScale: 'absolute',
  showLabels: false,
  chartMode: 'elevation',
  chartOpen: true,
  sidebarOpen: true,
  picking: null,

  setExpeditionName: (n) => set({ expeditionName: n }),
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
  calculateRoute: async () => {
    const { choice, route, comparison } = get();
    if (!choice) return;
    const id = ++request;
    set({ routing: 'Seguindo o rio…', routingError: null });
    try {
      const { coords, info } = await hydro('trace', choice);
      if (id !== request) return;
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
    if (imp.route.name) set({ expeditionName: imp.route.name });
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
        smooth: processElevations(raw),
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
