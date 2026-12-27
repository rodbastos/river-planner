import { useRef, useState, useEffect } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth } from '../lib/firebase';
import { useStore } from '../store';
import { parseCoordinates } from '../lib/geoparse';
import { metricsFor } from '../lib/geo';
import { listExpeditions, type ExpeditionDoc } from '../lib/expeditions';
import type { ElevationProfile, LonLat, RouteMetrics } from '../types';

function elevAtKm(p: ElevationProfile, km: number): number | null {
  const d = p.distKm;
  if (km <= d[0]) return p.smooth[0];
  if (km >= d[d.length - 1]) return p.smooth[d.length - 1];
  let lo = 0, hi = d.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (d[m] <= km) lo = m; else hi = m; }
  const t = (km - d[lo]) / (d[hi] - d[lo] || 1);
  return p.smooth[lo] * (1 - t) + p.smooth[hi] * t;
}

const WINDOWS = [0.5, 1, 2, 5, 10, 20];

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className="flex justify-between py-0.5">
      <span className="text-slate-400">{k}</span>
      <span className={strong ? 'font-semibold text-slate-100' : 'text-slate-200'}>{v}</span>
    </div>
  );
}

function fmt(v: number | null | undefined, digits = 1, suffix = ''): string {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toLocaleString('pt-BR', { maximumFractionDigits: digits }) + suffix;
}

export default function SidePanel() {
  const fileRef = useRef<HTMLInputElement>(null);
  const route = useStore((s) => s.route);
  const putIn = useStore((s) => s.putIn);
  const takeOut = useStore((s) => s.takeOut);
  const profile = useStore((s) => s.profile);
  const profileLoading = useStore((s) => s.profileLoading);
  const profileError = useStore((s) => s.profileError);
  const selection = useStore((s) => s.selection);
  const slopeWindowKm = useStore((s) => s.slopeWindowKm);
  const chartMode = useStore((s) => s.chartMode);
  const showLabels = useStore((s) => s.showLabels);
  const st = useStore.getState;
  const [coordText, setCoordText] = useState('');
  const [coordTarget, setCoordTarget] = useState<'putin' | 'takeout'>('putin');
  const [coordMsg, setCoordMsg] = useState<string | null>(null);
  const [saved, setSaved] = useState<ExpeditionDoc[]>([]);
  const [importErr, setImportErr] = useState<string | null>(null);

  const [user, setUser] = useState<User | null>(null);
  useEffect(() => (auth ? onAuthStateChanged(auth, setUser) : undefined), []);
  useEffect(() => {
    if (!user) { setSaved([]); return; }
    listExpeditions(user.uid).then(setSaved).catch(() => setSaved([]));
  }, [user?.uid]);

  const onFile = async (f: File) => {
    try {
      st().importTrack(f.name, await f.text());
      setImportErr(null);
    } catch (e) {
      setImportErr(e instanceof Error ? e.message : 'Falha ao importar.');
    }
  };

  const applyCoord = () => {
    const c = parseCoordinates(coordText);
    if (!c) { setCoordMsg('Formato não reconhecido.'); return; }
    if (coordTarget === 'putin') st().setPutIn(c); else st().setTakeOut(c);
    setCoordMsg(null);
    setCoordText('');
  };

  const metrics = (a: number, b: number): RouteMetrics | null => {
    if (!route) return null;
    const e0 = profile ? elevAtKm(profile, a) : null;
    const e1 = profile ? elevAtKm(profile, b) : null;
    return metricsFor(route.line, a, b, e0, e1);
  };

  const total = route ? metrics(0, route.lengthKm) : null;
  const sel = selection ? metrics(Math.min(...selection), Math.max(...selection)) : null;

  return (
    <aside className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-r border-slate-700 bg-slate-900 p-3 text-sm text-slate-200">
      <section>
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Percurso</h3>
        <button
          onClick={() => fileRef.current?.click()}
          className="w-full rounded bg-sky-600 px-3 py-2 text-sm font-medium text-white hover:bg-sky-500"
        >
          Importar KML / GPX
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".kml,.gpx"
          className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }}
        />
        {importErr && <p className="mt-1 text-xs text-red-400">{importErr}</p>}
        {route && (
          <p className="mt-1 text-xs text-slate-400">
            {route.name ?? 'percurso'} · {fmt(route.lengthKm, 1, ' km')} · origem: {route.source}
          </p>
        )}
      </section>

      <section>
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Pontos</h3>
        <div className="flex gap-1">
          <select
            value={coordTarget}
            onChange={(e) => setCoordTarget(e.target.value as 'putin' | 'takeout')}
            className="rounded border border-slate-600 bg-slate-800 px-1 text-xs"
          >
            <option value="putin">Put-in</option>
            <option value="takeout">Take-out</option>
          </select>
          <input
            value={coordText}
            onChange={(e) => setCoordText(e.target.value)}
            placeholder={`9°46'20.67"S 46°14'26.52"O`}
            className="min-w-0 flex-1 rounded border border-slate-600 bg-slate-800 px-2 py-1 text-xs focus:border-sky-500 focus:outline-none"
          />
          <button onClick={applyCoord} className="rounded bg-slate-700 px-2 text-xs hover:bg-slate-600">OK</button>
        </div>
        {coordMsg && <p className="mt-1 text-xs text-red-400">{coordMsg}</p>}
        <div className="mt-1 space-y-0.5 text-xs text-slate-400">
          <div>Put-in: {putIn ? `${putIn[1].toFixed(5)}, ${putIn[0].toFixed(5)}` : '—'}</div>
          <div>Take-out: {takeOut ? `${takeOut[1].toFixed(5)}, ${takeOut[0].toFixed(5)}` : '—'}</div>
        </div>
      </section>

      {total && (
        <section>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Percurso total</h3>
          <Row k="Extensão" v={fmt(total.lengthKm, 2, ' km')} strong />
          <Row k="Desnível estimado" v={fmt(total.dropM, 1, ' m')} strong />
          <Row k="Declividade média" v={fmt(total.avgSlopeMKm, 3, ' m/km')} />
          <Row k="Altitude put-in" v={fmt(total.startElevM, 1, ' m')} />
          <Row k="Altitude take-out" v={fmt(total.endElevM, 1, ' m')} />
          <Row k="Linha reta" v={fmt(total.straightKm, 1, ' km')} />
          <Row k="Sinuosidade" v={fmt(total.sinuosity, 2)} />
        </section>
      )}

      {sel && selection && (
        <section>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-300">
            Trecho {fmt(Math.min(...selection), 1)}–{fmt(Math.max(...selection), 1)} km
          </h3>
          <Row k="Distância" v={fmt(sel.lengthKm, 1, ' km')} />
          <Row k="Desnível" v={fmt(sel.dropM, 1, ' m')} />
          <Row k="Declividade média" v={fmt(sel.avgSlopeMKm, 2, ' m/km')} />
          <Row k="Altitude inicial" v={fmt(sel.startElevM, 1, ' m')} />
          <Row k="Altitude final" v={fmt(sel.endElevM, 1, ' m')} />
          <button
            onClick={() => st().setSelection(null)}
            className="mt-1 text-xs text-slate-400 underline hover:text-slate-200"
          >limpar seleção</button>
        </section>
      )}

      <section>
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Gráfico</h3>
        <div className="mb-2 flex gap-1">
          {(['elevation', 'slope'] as const).map((m) => (
            <button
              key={m}
              onClick={() => st().setChartMode(m)}
              className={`flex-1 rounded px-2 py-1 text-xs ${chartMode === m ? 'bg-sky-600 text-white' : 'bg-slate-700 text-slate-300 hover:bg-slate-600'}`}
            >
              {m === 'elevation' ? 'Elevação' : 'Declividade'}
            </button>
          ))}
        </div>
        {chartMode === 'slope' && (
          <label className="flex items-center justify-between text-xs text-slate-400">
            Janela
            <select
              value={slopeWindowKm}
              onChange={(e) => st().setSlopeWindowKm(Number(e.target.value))}
              className="rounded border border-slate-600 bg-slate-800 px-1 py-0.5"
            >
              {WINDOWS.map((w) => <option key={w} value={w}>{w} km</option>)}
            </select>
          </label>
        )}
        <label className="mt-2 flex items-center gap-2 text-xs text-slate-400">
          <input type="checkbox" checked={showLabels} onChange={(e) => st().setShowLabels(e.target.checked)} />
          Rótulos do mapa
        </label>
      </section>

      <section>
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Elevação</h3>
        {profileLoading && <p className="text-xs text-slate-400">Extraindo perfil do Copernicus DEM…</p>}
        {profileError && <p className="text-xs text-red-400">{profileError}</p>}
        {profile && !profileLoading && (
          <p className="text-xs text-slate-400">
            {profile.distKm.length} amostras · {fmt(profile.smooth[0], 0)} → {fmt(profile.smooth[profile.smooth.length - 1], 0)} m
          </p>
        )}
      </section>

      {saved.length > 0 && (
        <section>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Expedições salvas</h3>
          <ul className="space-y-1">
            {saved.map((s) => (
              <li key={s.id}>
                <button
                  className="w-full truncate rounded bg-slate-800 px-2 py-1 text-left text-xs hover:bg-slate-700"
                  onClick={() => {
                    st().setRoute({ line: s.route, lengthKm: s.metrics?.lengthKm ?? 0, name: s.name, source: 'imported' });
                    if (s.putIn) st().setPutIn(s.putIn as LonLat);
                    if (s.takeOut) st().setTakeOut(s.takeOut as LonLat);
                    if (s.profile) st().setProfile(s.profile);
                    st().setExpeditionName(s.name);
                  }}
                >{s.name}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
