import { useStore } from '../store';
import { parseCoordinates } from '../lib/geoparse';
import { ArrowUpDown, ChartNoAxesCombined, Check, Crosshair, MapPin, Waves, X } from 'lucide-react';
import { elevAtKm, elevationGaps, metricsFor } from '../lib/geo';
import RouteWarning from './RouteWarning';
import RouteManager from './RouteManager';
import type { Choice, HydroInfo } from '../lib/hydro';

function fmt(v: number | null | undefined, digits = 1, suffix = ''): string {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toLocaleString('pt-BR', { maximumFractionDigits: digits }) + suffix;
}

function RiverList({ info }: { info: HydroInfo }) {
  return <dl>
    {info.rivers.map(({ name, km, upstream }, i) => <div key={i}>
      <dt>{info.upstreamFromKm != null && (upstream ? 'Subida · ' : 'Descida · ')}{name}</dt>
      <dd>{km < 0.01 ? fmt(km * 1000, 1, ' m') : fmt(km, 2, ' km')}</dd>
    </div>)}
  </dl>;
}

export default function SidePanel() {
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
  const pending = useStore(s => s.pendingRoute);
  const comparison = useStore(s => s.comparison);
  const info = route?.line.properties?.bho6 as HydroInfo | undefined;
  const turn = info?.upstreamFromKm;
  const st = useStore.getState;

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
            'Declividade média': fmt(metrics.avgSlopeMKm, 3, ' m/km'),
            'Altitude inicial': fmt(metrics.startElevM, 1, ' m'),
            'Altitude final': fmt(metrics.endElevM, 1, ' m'),
            'Linha reta': fmt(metrics.straightKm, 1, ' km'),
            'Sinuosidade': fmt(metrics.sinuosity, 2),
          }).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
        {profileLoading && <p role="status">Extraindo perfil do Copernicus DEM…</p>}
        {profileError && <p role="alert">{profileError} <button className="underline" onClick={() => void st().fetchProfile()}>Tentar novamente</button></p>}
        {profile && <>
          <p>Copernicus DEM GLO-30 · {profile.distKm.length} amostras · passo de {profile.sampleStepM ?? 250} m</p>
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

      {info && route && <section>
        <h2><Waves />BHO6 · {info.reaches} trechos</h2>
        <RouteWarning route={route} />
        <RiverList info={info} />
        {turn != null && <p>O tracejado laranja indica subida. No gráfico, a declividade negativa indica subida.</p>}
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
          <RiverList info={pending.info} />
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
      </section>
      </RouteManager>
    </div>
  </aside>;
}
