import { create } from 'zustand';
import { httpsCallable } from 'firebase/functions';
import type { Feature, LineString } from 'geojson';
import { fns } from './lib/firebase';
import { parseTrackFile } from './lib/geoparse';
import { resample, processElevations } from './lib/geo';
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
  showLabels: boolean;
  chartMode: 'elevation' | 'slope';
  chartOpen: boolean;
  sidebarOpen: boolean;
  picking: 'putIn' | 'takeOut' | null;

  setExpeditionName: (n: string) => void;
  setHoverKm: (v: number | null) => void;
  setSelection: (v: [number, number] | null) => void;
  setSlopeWindowKm: (v: number) => void;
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

export const useStore = create<AppState>((set, get) => ({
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
  showLabels: false,
  chartMode: 'elevation',
  chartOpen: true,
  sidebarOpen: true,
  picking: null,

  setExpeditionName: (n) => set({ expeditionName: n }),
  setHoverKm: (v) => set({ hoverKm: v }),
  setSelection: (v) => set({ selection: v }),
  setSlopeWindowKm: (v) => set({ slopeWindowKm: v }),
  setShowLabels: (v) => set({ showLabels: v }),
  setChartMode: (v) => set({ chartMode: v }),
  setChartOpen: (v) => set({ chartOpen: v }),
  setSidebarOpen: (v) => set({ sidebarOpen: v }),
  setRoute: (r) => set({ route: r, profile: null, selection: null }),
  setPutIn: (v) => set({ putIn: v }),
  setTakeOut: (v) => set({ takeOut: v }),
  setProfile: (p) => set({ profile: p }),

  importTrack: (name, text) => get().loadImport(parseTrackFile(name, text)),

  loadImport: (imp) => {
    set({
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
        profileError: e instanceof Error ? e.message : String(e),
      });
    }
  },

  clearAll: () =>
    set({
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
    }),
}));
