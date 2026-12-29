import { useState } from 'react';
import { useStore } from '../store';
import { parseCoordinates } from '../lib/geoparse';
import { ChartNoAxesCombined, Check, ChevronDown, Crosshair, Flag, LocateFixed, MapPin, Tag, Trash2, Waves, X } from 'lucide-react';
import nearestPointOnLine from '@turf/nearest-point-on-line';
import { point as tpoint } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { elevAtKm, elevationGaps, elevationSourceLabel, ELEVATION_SOURCES, hoverDistance, metricsFor } from '../lib/geo';
import RouteWarning from './RouteWarning';
import RouteManager from './RouteManager';
import type { Choice, HydroInfo } from '../lib/hydro';
import { nearbyNamed, type Poi } from '../lib/osm';
import { WAYPOINT_DEFAULT_COLOR, type ElevationSource, type LonLat, type Waypoint } from '../types';

function fmt(v: number | null | undefined, digits = 1, suffix = ''): string {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toLocaleString('pt-BR', { maximumFractionDigits: digits }) + suffix;
}

const MARKER_COLORS = ['#f59e0b', '#f87171', '#f472b6', '#a78bfa', '#38bdf8', '#52e2c0'];

function markerKm(line: Feature<LineString>, point: LonLat) {
  const np = nearestPointOnLine(line, tpoint(point), { units: 'kilometers' });
  if ((np.properties?.dist ?? Infinity) > 2) return null;
  return line.properties?.bho6
    ? hoverDistance(line, np.properties!.index, np.geometry.coordinates as LonLat)
    : np.properties!.location;
}

function RiverList({ info }: { info: HydroInfo }) {
  return <>
    {info.rivers.map(({ name, km, upstream }, i) => <div key={i}>
      <dt>{info.upstreamFromKm != null && (upstream ? 'Subida · ' : 'Descida · ')}{name}</dt>
      <dd>{km < 0.01 ? fmt(km * 1000, 1, ' m') : fmt(km, 2, ' km')}</dd>
    </div>)}
  </>;
}

export default function SidePanel() {
  const route = useStore((s) => s.route);
  const putIn = useStore((s) => s.putIn);
  const takeOut = useStore((s) => s.takeOut);
  const profile = useStore((s) => s.profile);
  const profileLoading = useStore((s) => s.profileLoading);
  const profileError = useStore((s) => s.profileError);
  const elevationSource = useStore((s) => s.elevationSource);
  const selection = useStore((s) => s.selection);
  const picking = useStore(s => s.picking);
  const candidates = useStore(s => s.candidates);
  const choice = useStore(s => s.choice);
  const routing = useStore(s => s.routing);
  const routingError = useStore(s => s.routingError);
  const pending = useStore(s => s.pendingRoute);
  const comparison = useStore(s => s.comparison);
  const waypoints = useStore(s => s.waypoints);
  const [pointsOpen, setPointsOpen] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [pois, setPois] = useState<Record<string, Poi[] | 'loading' | 'error' | 'empty'>>({});
  const [links, setLinks] = useState<Record<string, string>>({});
  const info = route?.line.properties?.bho6 as HydroInfo | undefined;
  const turn = info?.upstreamFromKm;
  const st = useStore.getState;

  async function searchNames(w: Waypoint) {
    setPois(v => ({ ...v, [w.id]: 'loading' }));
    try {
      const found = await nearbyNamed(w.point, 100, new AbortController().signal);
      setPois(v => ({ ...v, [w.id]: found.length ? found : 'empty' }));
      if (!w.note && found[0]) st().updateWaypoint(w.id, { note: found[0].name });
    } catch {
      setPois(v => ({ ...v, [w.id]: 'error' }));
    }
  }

  async function importLink(w: Waypoint, url: string) {
    setLinks(v => ({ ...v, [w.id]: 'loading' }));
    try {
      const n = await st().importLinkPhotos(w.id, url);
      setLinks(v => ({ ...v, [w.id]:
        n ? `${n} ${n === 1 ? 'foto adicionada' : 'fotos adicionadas'} — veja na galeria.` : 'Lugar sem fotos no Google.' }));
    } catch (e) {
      setLinks(v => ({ ...v, [w.id]: (e as Error).message || 'Falha ao importar.' }));
    }
  }

  function showMap() {
    if (window.matchMedia('(max-width: 760px)').matches) st().setSidebarOpen(false);
  }
  const a = selection ? Math.min(...selection) : 0;
  const b = selection ? Math.max(...selection) : route?.lengthKm ?? 0;
  const metrics = route && metricsFor(route.line, a, b,
    profile ? elevAtKm(profile, a) : null, profile ? elevAtKm(profile, b) : null);
  const low = profile && turn != null ? elevAtKm(profile, Math.max(a, Math.min(b, turn))) : null;

  return <aside>
    <div className="scroll">
      <RouteManager>

      {metrics && <section>
        <h2><ChartNoAxesCombined />{selection ? `Trecho ${fmt(a)}–${fmt(b)} km` : 'Resumo da rota'}
          {selection && <button className="icon ml-auto" title="Limpar seleção" onClick={() => st().setSelection(null)}><X /></button>}
        </h2>
        <dl>
          {Object.entries({
            'Extensão': fmt(metrics.lengthKm, 2, ' km'),
            ...(turn == null ? { 'Desnível estimado': fmt(metrics.dropM, 1, ' m') } : {
              'A favor da correnteza': fmt(Math.max(0, Math.min(turn, b) - a), 2, ' km'),
              'Contra a correnteza': fmt(Math.max(0, b - Math.max(turn, a)), 2, ' km'),
              'Perda de elevação': fmt(low == null ? null : metrics.startElevM! - low, 1, ' m'),
              'Ganho de elevação': fmt(low == null ? null : metrics.endElevM! - low, 1, ' m'),
            }),
            'Declividade média': fmt(metrics.avgSlopeMKm, 2, ' m/km'),
            'Altitude inicial': fmt(metrics.startElevM, 1, ' m'),
            'Altitude final': fmt(metrics.endElevM, 1, ' m'),
            'Linha reta': fmt(metrics.straightKm, 1, ' km'),
            'Sinuosidade': fmt(metrics.sinuosity, 2),
          }).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          {info && !selection && <>
            {info.rivers.length > 1 && <RiverList info={info} />}
            <div><dt>Área de drenagem</dt><dd>{fmt(info.areas[0], 0)} → {fmt(info.areas[1], 0)} km²</dd></div>
          </>}
        </dl>
        {info && <>
          <RouteWarning route={route!} />
          {turn != null && <p>O tracejado laranja indica subida. No gráfico, a declividade negativa indica subida.</p>}
          {comparison && <p>Importado (tracejado): {fmt(comparison.lengthKm, 2)} km · diferença de {fmt(route!.lengthKm - comparison.lengthKm, 2)} km</p>}
        </>}
        <label className="elev-source">Fonte de elevação
          <select value={elevationSource}
            onChange={e => st().setElevationSource(e.target.value as ElevationSource)}>
            {(Object.keys(ELEVATION_SOURCES) as ElevationSource[]).map(id =>
              <option key={id} value={id}>{ELEVATION_SOURCES[id].label}</option>)}
          </select>
        </label>
        {profileLoading && <p role="status">Extraindo perfil do {ELEVATION_SOURCES[elevationSource].label}…</p>}
        {profileError && <p role="alert">{profileError} <button className="underline" onClick={() => void st().fetchProfile()}>Tentar novamente</button></p>}
        {profile && <>
          <p>{elevationSourceLabel(profile)} · {profile.distKm.length} amostras · passo de {profile.sampleStepM ?? 250} m</p>
          {(() => {
            const gaps = elevationGaps(profile);
            if (!gaps.missing) return null;
            const pct = gaps.missing / gaps.total * 100;
            const ranges = gaps.ranges.map(([a, b]) =>
              b - a < 0.01 ? `km ${fmt(a)}` : `km ${fmt(a)}–${fmt(b)}`).join('; ');
            return <p role="alert">
              {gaps.missing} {gaps.missing === 1 ? 'amostra sem dado' : 'amostras sem dado'} ({fmt(pct)}%) —
              alturas interpoladas em {ranges}. A declividade nesses trechos é estimada.
            </p>;
          })()}
        </>}
      </section>}

      <section>
        <h2><MapPin />Pontos da rota
          <button className="icon ml-auto" title={pointsOpen ? 'Ocultar campos' : 'Mostrar campos'}
            aria-expanded={pointsOpen} onClick={() => setPointsOpen(v => !v)}><ChevronDown /></button>
        </h2>
        {pointsOpen && <>
        <div className="points">
          {(['putIn', 'takeOut'] as const).map(target => {
            const point = target === 'putIn' ? putIn : takeOut;
            const label = target === 'putIn' ? 'Put-in' : 'Take-out';
            return <form key={target} onSubmit={e => {
              e.preventDefault();
              const field = e.currentTarget.elements.namedItem('coord') as HTMLInputElement;
              const c = parseCoordinates(field.value);
              if (!c || Math.abs(c[1]) > 90 || Math.abs(c[0]) > 180) {
                field.setCustomValidity('Use latitude, longitude ou graus, minutos e segundos.');
                field.reportValidity();
                return;
              }
              if (target === 'putIn') st().setPutIn(c); else st().setTakeOut(c);
              field.blur();
            }}>
              <label htmlFor={target}>{label}</label>
              <div className="field">
                <input key={point?.join()} id={target} name="coord" placeholder="Latitude, longitude"
                  defaultValue={point ? [point[1], point[0]].map(n => n.toFixed(5)).join(', ') : undefined}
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
          <p>Confira os encaixes no mapa antes de traçar a rota.</p>
          {([0, 1] as const).map(i => {
            const label = i ? 'Take-out' : 'Put-in';
            function focus(index: number) {
              const next = [...choice!] as Choice;
              next[i] = candidates![i][index];
              useStore.setState({ choice: next, focusPoint: i, routingError: null, pendingRoute: null });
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
        {pending && <div role="alert" className="mt-4 border-l-2 border-amber-400 pl-3">
          <strong>Esta rota exige remar contra a correnteza.</strong>
          <dl><RiverList info={pending.info} /></dl>
          <p>Escolha outro desembarque ou confirme a subida.</p>
        </div>}
        <button className="primary mt-4 w-full" disabled={!putIn || !takeOut || !!routing}
          onClick={async () => {
            if (!choice) await st().findRivers();
            else {
              await st().calculateRoute(!!pending);
              if (!st().choice && st().route?.source === 'bho6') showMap();
            }
          }}>
          <Waves />{routing || (pending ? 'Permitir subida e traçar rota' : choice ? 'Confirmar e traçar rota' : 'Buscar rios na BHO6')}
        </button>
        {choice && <button className="btn mt-2 w-full" onClick={() => st().setPoints(putIn, takeOut)}>Cancelar</button>}
        </>}
      </section>

      <section>
        <h2><Flag />Marcadores
          <button className="icon ml-auto" title="Adicionar marcadores no mapa"
            aria-pressed={picking === 'waypoint'} onClick={() => {
              useStore.setState({ picking: picking === 'waypoint' ? null : 'waypoint' });
              showMap();
            }}><Crosshair /></button>
        </h2>
        <div className="markers">
          {waypoints.map((w, i) => {
            const km = route ? markerKm(route.line, w.point) : null;
            const open = !!expanded[w.id];
            const color = w.color ?? WAYPOINT_DEFAULT_COLOR;
            const found = pois[w.id];
            return <div className="marker" key={w.id}>
              <div className="marker-head">
                <button type="button" className="dot" style={{ background: color }} title="Mudar cor"
                  onClick={() => st().updateWaypoint(w.id, {
                    color: MARKER_COLORS[(MARKER_COLORS.indexOf(color) + 1) % MARKER_COLORS.length],
                  })} />
                <input className="marker-name" value={w.note} placeholder={`Marcador ${i + 1}`}
                  onChange={e => st().updateWaypoint(w.id, { note: e.target.value })} />
                {km != null && <span className="marker-km">{fmt(km)} km</span>}
                <button type="button" className="icon" title={open ? 'Ocultar detalhes' : 'Detalhes'}
                  aria-expanded={open}
                  onClick={() => setExpanded(v => ({ ...v, [w.id]: !v[w.id] }))}><ChevronDown /></button>
              </div>
              {open && <div className="marker-detail">
                <form onSubmit={e => {
                  e.preventDefault();
                  const field = e.currentTarget.elements.namedItem('coord') as HTMLInputElement;
                  const c = parseCoordinates(field.value);
                  if (!c || Math.abs(c[1]) > 90 || Math.abs(c[0]) > 180) {
                    field.setCustomValidity('Use latitude, longitude ou graus, minutos e segundos.');
                    field.reportValidity();
                    return;
                  }
                  st().updateWaypoint(w.id, { point: c });
                  field.blur();
                }}>
                  <div className="field">
                    <input key={w.point.join()} name="coord" aria-label="Coordenadas do marcador"
                      placeholder="Latitude, longitude"
                      defaultValue={[w.point[1], w.point[0]].map(n => n.toFixed(5)).join(', ')}
                      onInput={e => e.currentTarget.setCustomValidity('')} />
                    <button className="icon confirm" title="Aplicar coordenadas"><Check /></button>
                  </div>
                </form>
                <form onSubmit={e => {
                  e.preventDefault();
                  const field = e.currentTarget.elements.namedItem('glink') as HTMLInputElement;
                  const url = field.value.trim();
                  if (url) void importLink(w, url);
                }}>
                  <div className="field">
                    <input name="glink" aria-label="Link do Google Maps"
                      placeholder="Link do Maps (maps.app.goo.gl…) — puxar fotos" />
                    <button className="icon confirm" title="Importar fotos do link"
                      disabled={links[w.id] === 'loading'}><Check /></button>
                  </div>
                </form>
                {links[w.id] === 'loading' && <p>Importando fotos…</p>}
                {links[w.id] && links[w.id] !== 'loading' && <p>{links[w.id]}</p>}
                <textarea className="marker-obs" value={w.obs ?? ''} rows={2}
                  placeholder="Observações…" aria-label="Observações do marcador"
                  onChange={e => st().updateWaypoint(w.id, { obs: e.target.value })} />
                <div className="marker-colors" role="group" aria-label="Cor do marcador">
                  {MARKER_COLORS.map(c => <button key={c} type="button" className="swatch"
                    style={{ background: c }} title={c} aria-pressed={c === color}
                    onClick={() => st().updateWaypoint(w.id, { color: c })} />)}
                </div>
                <div className="marker-actions">
                  <button type="button" className="btn" onClick={() => {
                    st().flyTo(w.point);
                    showMap();
                  }}><LocateFixed />Ver no mapa</button>
                  <button type="button" className="btn" disabled={pois[w.id] === 'loading'}
                    onClick={() => void searchNames(w)}><Tag />Nomes · OSM</button>
                  <button type="button" className="btn" onClick={() => st().removeWaypoint(w.id)}>
                    <Trash2 />Excluir</button>
                </div>
                {found === 'loading' && <p>Buscando nomes no OSM…</p>}
                {found === 'error' && <p role="alert">OpenStreetMap indisponível.</p>}
                {found === 'empty' && <p>Nada com nome a menos de 100 m.</p>}
                {Array.isArray(found) && <div className="marker-pois">
                  {found.map(p => <button key={p.name} type="button" className="poi"
                    title={`${p.kind ? `${p.kind} · ` : ''}${Math.round(p.dist)} m — usar como rótulo`}
                    onClick={() => st().updateWaypoint(w.id, { note: p.name })}>{p.name}</button>)}
                </div>}
              </div>}
            </div>;
          })}
        </div>
        {!waypoints.length && <p>Use a mira e toque no mapa para anotar corredeiras, acampamentos e pontos de apoio.</p>}
      </section>
      </RouteManager>
    </div>
  </aside>;
}
