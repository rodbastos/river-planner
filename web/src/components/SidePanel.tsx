import { useRef, useState, useEffect } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth } from '../lib/firebase';
import { useStore } from '../store';
import { parseCoordinates } from '../lib/geoparse';
import { ArrowUpFromLine, ArrowUpDown, Bookmark, ChartNoAxesCombined, Check, ChevronDown, Crosshair, FileUp, FolderOpen, MapPin, Route, Waves, X } from 'lucide-react';
import { lengthKm, metricsFor } from '../lib/geo';
import { listExpeditions, type Expedition } from '../lib/expeditions';
import type { ElevationProfile } from '../types';
import type { Choice, HydroInfo } from '../lib/hydro';

function elevAtKm(p: ElevationProfile, km: number): number | null {
  const d = p.distKm;
  if (km <= d[0]) return p.smooth[0];
  if (km >= d[d.length - 1]) return p.smooth[d.length - 1];
  let lo = 0, hi = d.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (d[m] <= km) lo = m; else hi = m; }
  const t = (km - d[lo]) / (d[hi] - d[lo] || 1);
  return p.smooth[lo] * (1 - t) + p.smooth[hi] * t;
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
  const picking = useStore(s => s.picking);
  const candidates = useStore(s => s.candidates);
  const choice = useStore(s => s.choice);
  const routing = useStore(s => s.routing);
  const routingError = useStore(s => s.routingError);
  const comparison = useStore(s => s.comparison);
  const info = route?.line.properties?.bho6 as HydroInfo | undefined;
  const st = useStore.getState;
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState('');
  const [library, setLibrary] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [saved, setSaved] = useState<Expedition[]>([]);
  const [status, setStatus] = useState('');
  useEffect(() => auth ? onAuthStateChanged(auth, setUser) : undefined, []);
  useEffect(() => {
    if (!library) return;
    setSaved([]);
    if (!user) { setStatus('Entre para ver suas expedições.'); return; }
    let active = true;
    setStatus('Buscando expedições…');
    listExpeditions(user.uid).then(items => {
      if (!active) return;
      setStatus(items.length ? '' : 'Nenhuma expedição salva.');
      setSaved(items);
    }).catch((e) => {
      const code = (e as { code?: string })?.code;
      if (active) setStatus(`Não foi possível carregar as expedições.${code ? ` (${code})` : ''}`);
    });
    return () => { active = false; };
  }, [library, user]);

  function showMap() {
    if (window.matchMedia('(max-width: 760px)').matches) st().setSidebarOpen(false);
  }
  async function onFile(f: File) {
    try {
      st().importTrack(f.name, await f.text());
      setError('');
      showMap();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao importar.');
    }
  }
  function openSaved(item: Expedition) {
    st().clearAll();
    useStore.setState({
      route: { line: item.route, lengthKm: lengthKm(item.route), name: item.name, source: item.routeSource === 'bho6' ? 'bho6' : 'imported' },
      putIn: item.putIn, takeOut: item.takeOut, profile: item.profile,
      expeditionName: item.name, chartOpen: true,
    });
    if (!item.profile) void st().fetchProfile();
    setError('');
    setLibrary(false);
    showMap();
  }
  const a = selection ? Math.min(...selection) : 0;
  const b = selection ? Math.max(...selection) : route?.lengthKm ?? 0;
  const metrics = route && metricsFor(route.line, a, b,
    profile ? elevAtKm(profile, a) : null, profile ? elevAtKm(profile, b) : null);

  return <aside>
    <div className="scroll">
      <section>
        <h2><Route />Rota de expedição</h2>
        <input hidden type="file" accept=".kml,.gpx" ref={fileRef}
          onChange={e => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }} />
        <div className={`drop ${drag ? 'drag' : ''} ${route ? 'loaded' : ''}`}
          onDragOver={e => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) void onFile(f); }}>
          {!route && <div className="landscape" />}
          {route && <b className="truncate">{route.name || 'Rota de expedição importada'}</b>}
          <button className={route ? 'icon' : 'primary'} onClick={() => fileRef.current?.click()} title="Importar rota de expedição">
            {route ? <FileUp /> : <><ArrowUpFromLine />Importar rota</>}
          </button>
          {!route && <p>ou arraste um arquivo KML ou GPX</p>}
        </div>
        {error && <p role="alert">{error}</p>}
      </section>

      {metrics && <section>
        <h2><ChartNoAxesCombined />{selection ? `Trecho ${fmt(a)}–${fmt(b)} km` : 'Rota de expedição total'}
          {selection && <button className="icon ml-auto" title="Limpar seleção" onClick={() => st().setSelection(null)}><X /></button>}
        </h2>
        <dl>
          {Object.entries({
            'Extensão': fmt(metrics.lengthKm, 2, ' km'),
            'Desnível estimado': fmt(metrics.dropM, 1, ' m'),
            'Declividade média': fmt(metrics.avgSlopeMKm, 3, ' m/km'),
            'Altitude inicial': fmt(metrics.startElevM, 1, ' m'),
            'Altitude final': fmt(metrics.endElevM, 1, ' m'),
            'Linha reta': fmt(metrics.straightKm, 1, ' km'),
            'Sinuosidade': fmt(metrics.sinuosity, 2),
          }).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
        {profileLoading && <p role="status">Extraindo perfil do Copernicus DEM…</p>}
        {profileError && <p role="alert">{profileError} <button className="underline" onClick={() => void st().fetchProfile()}>Tentar novamente</button></p>}
        {profile && <p>Copernicus DEM GLO-30 · {profile.distKm.length} amostras</p>}
      </section>}

      {info && <section>
        <h2><Waves />BHO6 · {info.reaches} trechos</h2>
        <dl>
          {info.rivers.map(({ name, km }, i) => <div key={i}><dt>{name}</dt><dd>{fmt(km, 2)} km</dd></div>)}
        </dl>
        <p>Área de drenagem · put-in → take-out</p>
        <strong>{fmt(info.areas[0], 0)} → {fmt(info.areas[1], 0)} km²</strong>
        {comparison && <p>Importado (tracejado): {fmt(comparison.lengthKm, 2)} km · diferença de {fmt(route!.lengthKm - comparison.lengthKm, 2)} km</p>}
      </section>}

      <section>
        <h2><MapPin />Pontos da rota
          <button className="icon ml-auto" disabled={!putIn || !takeOut} title="Inverter pontos"
            onClick={() => st().setPoints(takeOut, putIn)}><ArrowUpDown /></button>
        </h2>
        <div className="points">
          {(['putIn', 'takeOut'] as const).map(target => {
            const point = target === 'putIn' ? putIn : takeOut;
            const label = target === 'putIn' ? 'Put-in' : 'Take-out';
            return <form key={target} onSubmit={e => {
              e.preventDefault();
              const field = e.currentTarget.elements.namedItem('coord') as HTMLInputElement;
              const c = parseCoordinates(field.value);
              if (!c || Math.abs(c[1]) > 90 || Math.abs(c[0]) > 180) {
                field.setCustomValidity('Use longitude, latitude ou graus, minutos e segundos.');
                field.reportValidity();
                return;
              }
              if (target === 'putIn') st().setPutIn(c); else st().setTakeOut(c);
              field.blur();
            }}>
              <label htmlFor={target}>{label}</label>
              <div className="field">
                <input key={point?.join()} id={target} name="coord" placeholder="Longitude, latitude"
                  defaultValue={point?.map(n => n.toFixed(5)).join(', ')}
                  onInput={e => e.currentTarget.setCustomValidity('')} />
                <button className="icon confirm" title="Aplicar coordenadas"><Check /></button>
                <button type="button" className="icon" title={`Marcar ${label.toLowerCase()} no mapa`}
                  aria-pressed={picking === target} onClick={() => {
                    useStore.setState({ picking: picking === target ? null : target });
                    showMap();
                  }}><Crosshair /></button>
              </div>
            </form>;
          })}
        </div>
        {!choice && <p>Cole as coordenadas ou use a mira para marcar os pontos no mapa. Buscaremos rios em até 300 m.</p>}
        {choice && candidates && <div className="candidates">
          <p>Confira os encaixes no mapa antes de seguir a jusante.</p>
          {([0, 1] as const).map(i => {
            const label = i ? 'Take-out' : 'Put-in';
            function focus(index: number) {
              const next = [...choice!] as Choice;
              next[i] = candidates![i][index];
              useStore.setState({ choice: next, focusPoint: i, routingError: null });
            }
            return <div key={label}>
              <button disabled={!!routing} onClick={() => focus(candidates[i].indexOf(choice[i]))}>
                <Crosshair />{label} · {fmt(choice[i].meters, 0)} m do eixo
              </button>
              <select aria-label={`Rio de ${label.toLowerCase()}`} disabled={!!routing}
                value={candidates[i].indexOf(choice[i])} onChange={e => focus(Number(e.target.value))}>
                {candidates[i].map((c, j) => <option key={c.code} value={j}>
                  {c.name} · {fmt(c.meters, 0)} m · {fmt(c.area, 0)} km²
                </option>)}
              </select>
            </div>;
          })}
        </div>}
        {routingError && <p role="alert">{routingError}</p>}
        <button className="primary mt-4 w-full" disabled={!putIn || !takeOut || !!routing}
          onClick={async () => {
            if (!choice) await st().findRivers();
            else {
              await st().calculateRoute();
              if (!st().routingError && st().route?.source === 'bho6') showMap();
            }
          }}>
          <Waves />{routing || (choice ? 'Confirmar e traçar rota' : 'Buscar rios na BHO6')}
        </button>
        {choice && <button className="btn mt-2 w-full" onClick={() => st().setPoints(putIn, takeOut)}>Cancelar</button>}
      </section>
    </div>
    <div className="library">
      <button aria-expanded={library} onClick={() => setLibrary(!library)}><Bookmark />Expedições salvas<ChevronDown className="ml-auto" /></button>
      {library && <div>
        {status && <p role="status">{status}</p>}
        {saved.map(item => <button key={item.id} onClick={() => openSaved(item)}>
          <FolderOpen /><span className="truncate">{item.name}</span>
        </button>)}
      </div>}
    </div>
  </aside>;
}
