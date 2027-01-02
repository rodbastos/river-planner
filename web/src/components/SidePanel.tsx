import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { parseCoordinates } from '../lib/geoparse';
import { ChartNoAxesCombined, Check, ChevronDown, Crosshair, Flag, ImagePlus, LocateFixed, MapPin, Tag, Trash2, Waves, X } from 'lucide-react';
import { elevAtKm, elevationGaps, elevationSourceLabel, metricsFor } from '../lib/geo';
import { markerKm } from '../lib/markerKm';
import RouteWarning from './RouteWarning';
import RouteManager from './RouteManager';
import type { Choice, HydroInfo } from '../lib/hydro';
import { nearbyNamed, type Poi } from '../lib/osm';
import { MARKER_ICONS, waypointIcon } from '../lib/markerIcons';
import MarkerIconPicker from './MarkerIconPicker';
import { MARKER_COLORS, WAYPOINT_DEFAULT_COLOR, type LonLat, type Waypoint } from '../types';

function fmt(v: number | null | undefined, digits = 1, suffix = ''): string {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toLocaleString('pt-BR', { maximumFractionDigits: digits }) + suffix;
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
  const readOnly = useStore((s) => s.readOnly);
  const selection = useStore((s) => s.selection);
  const picking = useStore(s => s.picking);
  const candidates = useStore(s => s.candidates);
  const choice = useStore(s => s.choice);
  const routing = useStore(s => s.routing);
  const routingError = useStore(s => s.routingError);
  const pending = useStore(s => s.pendingRoute);
  const comparison = useStore(s => s.comparison);
  const waypoints = useStore(s => s.waypoints);
  // Sem rota os pontos são o caminho principal de criação → seção aberta; com
  // rota eles servem só para retraçar início/fim → recolhida por padrão.
  const [pointsOpen, setPointsOpen] = useState(() => !useStore.getState().route);
  const [summaryOpen, setSummaryOpen] = useState(true);
  useEffect(() => { setPointsOpen(!route); }, [route]);
  // Selecionar um trecho no gráfico sempre revela o resumo com as métricas dele.
  useEffect(() => { if (selection) setSummaryOpen(true); }, [selection]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [pois, setPois] = useState<Record<string, Poi[] | 'loading' | 'error' | 'empty'>>({});
  const [uploads, setUploads] = useState<Record<string, 'loading' | 'ok' | 'error'>>({});
  const photoFor = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const nameInputs = useRef<Record<string, HTMLInputElement | null>>({});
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

  function showMap() {
    if (window.matchMedia('(max-width: 760px)').matches) st().setSidebarOpen(false);
  }
  const a = selection ? Math.min(...selection) : 0;
  const b = selection ? Math.max(...selection) : route?.lengthKm ?? 0;
  const metrics = route && metricsFor(route.line, a, b,
    profile ? elevAtKm(profile, a) : null, profile ? elevAtKm(profile, b) : null);
  const low = profile && turn != null ? elevAtKm(profile, Math.max(a, Math.min(b, turn))) : null;

  const pointsHint = route
    ? 'Mude a entrada ou a saída e busque os rios de novo para retraçar o caminho entre eles.'
    : 'Cole as coordenadas ou use a mira para marcar os pontos no mapa. Buscaremos rios em até 300 m.';
  const points = <section>
    <h2><MapPin />Início e fim da rota
      <button className="icon ml-auto" title={pointsOpen ? 'Ocultar campos' : 'Mostrar campos'}
        aria-expanded={pointsOpen} onClick={() => setPointsOpen(v => !v)}><ChevronDown /></button>
    </h2>
    {!pointsOpen && <p>{pointsHint}</p>}
    {pointsOpen && <>
    <div className="points">
      {(['putIn', 'takeOut'] as const).map(target => {
        const point = target === 'putIn' ? putIn : takeOut;
        const label = target === 'putIn' ? 'Put-in (entrada)' : 'Take-out (saída)';
        const short = target === 'putIn' ? 'put-in' : 'take-out';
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
            <button type="button" className="icon" title={`Marcar ${short} no mapa`}
              aria-pressed={picking === target} onClick={() => {
                useStore.setState({ picking: picking === target ? null : target });
                showMap();
              }}><Crosshair /></button>
          </div>
        </form>;
      })}
    </div>
    {!choice && <p>{pointsHint}</p>}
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
  </section>;

  return <aside>
    <input ref={fileInput} type="file" accept="image/jpeg,.jpg,.jpeg" hidden
      onChange={async e => {
        const file = e.target.files?.[0];
        const id = photoFor.current;
        e.target.value = '';
        if (!file || !id) return;
        const w = st().waypoints.find(x => x.id === id);
        if (!w) return;
        setUploads(v => ({ ...v, [id]: 'loading' }));
        const ok = await st().uploadWaypointPhoto(w, file);
        setUploads(v => ({ ...v, [id]: ok ? 'ok' : 'error' }));
      }} />
    <div className="scroll">
      <RouteManager creation={points}>

      {metrics && <section>
        <h2><ChartNoAxesCombined />{selection ? `Trecho ${fmt(a)}–${fmt(b)} km` : 'Resumo da rota'}
          {selection && <button className="icon" title="Limpar seleção" onClick={() => st().setSelection(null)}><X /></button>}
          <button className="icon ml-auto" title={summaryOpen ? 'Ocultar resumo' : 'Mostrar resumo'}
            aria-expanded={summaryOpen} onClick={() => setSummaryOpen(v => !v)}><ChevronDown /></button>
        </h2>
        {summaryOpen && <>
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
        {profileLoading && <p role="status">Extraindo perfil do {elevationSourceLabel()}…</p>}
        {profileError && <p role="alert">{profileError} <button className="underline" onClick={() => void st().fetchProfile()}>Tentar novamente</button></p>}
        {!profile && !profileLoading && !profileError && !readOnly &&
          <p role="status">Perfil não calculado. <button className="underline" onClick={() => void st().fetchProfile()}>Calcular</button></p>}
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
        </>}
      </section>}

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
            const wIcon = waypointIcon(w);
            const Glyph = wIcon && MARKER_ICONS[wIcon].Icon;
            return <div className="marker" key={w.id}>
              <div className="marker-head">
                <button type="button" className="dot" style={{ background: color }} title="Mudar cor"
                  onClick={() => st().updateWaypoint(w.id, {
                    color: MARKER_COLORS[(MARKER_COLORS.indexOf(color) + 1) % MARKER_COLORS.length],
                  })} />
                {Glyph && <Glyph className="marker-glyph" />}
                <input ref={el => { nameInputs.current[w.id] = el; }}
                  className="marker-name" value={w.note} placeholder={`Marcador ${i + 1}`}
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
                <textarea className="marker-obs" value={w.obs ?? ''} rows={2}
                  placeholder="Observações…" aria-label="Observações do marcador"
                  onChange={e => st().updateWaypoint(w.id, { obs: e.target.value })} />
                <div className="marker-colors" role="group" aria-label="Cor do marcador">
                  {MARKER_COLORS.map(c => <button key={c} type="button" className="swatch"
                    style={{ background: c }} title={c} aria-pressed={c === color}
                    onClick={() => st().updateWaypoint(w.id, { color: c })} />)}
                </div>
                <MarkerIconPicker w={w} nameRef={{ current: nameInputs.current[w.id] }}
                  onPick={patch => st().updateWaypoint(w.id, patch)} />
                <div className="marker-actions">
                  <button type="button" className="btn" onClick={() => {
                    st().flyTo(w.point);
                    showMap();
                  }}><LocateFixed />Ver no mapa</button>
                  <button type="button" className="btn" disabled={pois[w.id] === 'loading'}
                    onClick={() => void searchNames(w)}><Tag />Nomes · OSM</button>
                  <button type="button" className="btn" disabled={uploads[w.id] === 'loading'}
                    onClick={() => { photoFor.current = w.id; fileInput.current?.click(); }}>
                    <ImagePlus />Foto</button>
                  <button type="button" className="btn" onClick={() => st().removeWaypoint(w.id)}>
                    <Trash2 />Excluir</button>
                </div>
                {uploads[w.id] === 'loading' && <p>Enviando foto…</p>}
                {uploads[w.id] === 'ok' && <p>Foto enviada — aparece no painel de imagens.</p>}
                {uploads[w.id] === 'error' && <p role="alert">Falha no envio (JPEG até 20 MB; login Google exigido).</p>}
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
        {!waypoints.length && <p>Use a mira e toque no mapa para anotar corredeiras, paradas e pontos de apoio.</p>}
      </section>

      {route && points}
      </RouteManager>
    </div>
  </aside>;
}
