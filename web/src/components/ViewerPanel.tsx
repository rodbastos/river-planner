import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, ChevronDown, Copy, Flag, Link2, LocateFixed, MapPin, Share2, ChartNoAxesCombined, X } from 'lucide-react';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { auth } from '../lib/firebase';
import { useAccess } from '../lib/access';
import { duplicateExpedition } from '../lib/expeditions';
import { elevAtKm, metricsFor } from '../lib/geo';
import { markerKm } from '../lib/markerKm';
import { MARKER_ICONS, waypointIcon } from '../lib/markerIcons';
import { useStore } from '../store';
import type { HydroInfo } from '../lib/hydro';

function fmt(v: number | null | undefined, digits = 1, suffix = ''): string {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toLocaleString('pt-BR', { maximumFractionDigits: digits }) + suffix;
}

/** URL canônica da versão salva (origin atual + /e/{id}). */
function shareUrl(id: string) {
  return `${location.origin}/e/${id}`;
}

/**
 * Painel de leitura para quem abriu o link /e/:id sem ser o autor:
 * resumo, rios e marcadores sem controles de edição, com Compartilhar e
 * Duplicar (ou pedido de acesso) no lugar dos botões de salvar.
 */
export default function ViewerPanel() {
  const route = useStore(s => s.route);
  const profile = useStore(s => s.profile);
  const selection = useStore(s => s.selection);
  const waypoints = useStore(s => s.waypoints);
  const expedition = useStore(s => s.expedition);
  const st = useStore.getState;
  const { user, invite } = useAccess();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const info = route?.line.properties?.bho6 as HydroInfo | undefined;
  const turn = info?.upstreamFromKm;
  const a = selection ? Math.min(...selection) : 0;
  const b = selection ? Math.max(...selection) : route?.lengthKm ?? 0;
  const metrics = route && metricsFor(route.line, a, b,
    profile ? elevAtKm(profile, a) : null, profile ? elevAtKm(profile, b) : null);
  const low = profile && turn != null ? elevAtKm(profile, Math.max(a, Math.min(b, turn))) : null;
  const approved = !!user && invite === 'approved';

  async function share() {
    if (!expedition) return;
    const url = shareUrl(expedition.id);
    const data = { title: expedition.name, text: `Expedição “${expedition.name}” no Ygar.app`, url };
    try {
      if (navigator.share) { await navigator.share(data); return; }
      throw 'copy';
    } catch {
      try { await navigator.clipboard.writeText(url); setCopied(true);
        setTimeout(() => setCopied(false), 3000); }
      catch { window.prompt('Copie o link:', url); }
    }
  }

  async function duplicate() {
    if (!user || !approved || !route || busy || !expedition) return;
    setBusy(true);
    setError('');
    try {
      const { profile, waypoints, putIn, takeOut, imagePoints, imageSources, imageRadius } = st();
      const id = await duplicateExpedition(user.uid, {
        name: expedition.name,
        route: route.line,
        routeSource: route.source,
        putIn, takeOut,
        metrics: metrics ?? null,
        profile,
        waypoints,
        imageFilters: {
          points: [...imagePoints], sources: [...imageSources], radius: imageRadius,
        },
      });
      navigate(`/e/${id}`);
    } catch (e) {
      setError(`Não foi possível duplicar. ${e instanceof Error ? e.message : ''}`);
    } finally { setBusy(false); }
  }

  function showMap() {
    if (window.matchMedia('(max-width: 760px)').matches) st().setSidebarOpen(false);
  }

  return <aside><div className="scroll">
    <section className="routes">
      <h2><MapPin />{expedition?.name ?? 'Expedição'}</h2>
      <p>Expedição compartilhada por link — somente leitura.</p>
      <div className="route-actions">
        <button className="btn" onClick={() => void share()}>
          {copied ? <><Check />Link copiado</> : <><Share2 />Compartilhar</>}
        </button>
        {approved
          ? <button className="primary" disabled={busy} onClick={() => void duplicate()}>
              <Copy />{busy ? 'Duplicando…' : 'Duplicar'}
            </button>
          : user
            ? <p role="alert">Conta sem e-mail verificado — verifique o e-mail no Google.</p>
            : <button className="primary" onClick={() =>
                auth && void signInWithPopup(auth, new GoogleAuthProvider()).catch(() => {})}>
                Entrar para duplicar
              </button>}
      </div>
      <p className="muted">Duplicar cria uma cópia sua, independente da original — dá para
        ajustar os acampamentos e baixar para uso offline.</p>
      {error && <p role="alert">{error}</p>}
      <p><Link2 /> <button className="underline" onClick={() => void share()}>
        {expedition ? shareUrl(expedition.id) : ''}</button></p>
    </section>

    {metrics && <section>
      <h2><ChartNoAxesCombined />{selection ? `Trecho ${fmt(a)}–${fmt(b)} km` : 'Resumo da rota'}
        {selection && <button className="icon ml-auto" title="Limpar seleção"
          onClick={() => st().setSelection(null)}><X /></button>}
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
          {info.rivers.length > 1 && info.rivers.map(({ name, km, upstream }, i) =>
            <div key={i}>
              <dt>{info.upstreamFromKm != null && (upstream ? 'Subida · ' : 'Descida · ')}{name}</dt>
              <dd>{km < 0.01 ? fmt(km * 1000, 1, ' m') : fmt(km, 2, ' km')}</dd>
            </div>)}
          <div><dt>Área de drenagem</dt><dd>{fmt(info.areas[0], 0)} → {fmt(info.areas[1], 0)} km²</dd></div>
        </>}
      </dl>
      <p className="muted">Declividade e elevação vêm do modelo de terreno —
        não são confirmação de quedas em campo.</p>
    </section>}

    <section>
      <h2><Flag />Marcadores</h2>
      <div className="markers">
        {waypoints.map((w, i) => {
          const km = route ? markerKm(route.line, w.point) : null;
          const open = !!expanded[w.id];
          const wIcon = waypointIcon(w);
          const Glyph = wIcon && MARKER_ICONS[wIcon].Icon;
          return <div className="marker" key={w.id}>
            <div className="marker-head">
              <span className="dot" style={{ background: w.color ?? '#f59e0b' }} />
              {Glyph && <Glyph className="marker-glyph" />}
              <span className="marker-name">{w.note || `Marcador ${i + 1}`}</span>
              {km != null && <span className="marker-km">{fmt(km)} km</span>}
              <button type="button" className="icon" title={open ? 'Ocultar detalhes' : 'Detalhes'}
                aria-expanded={open}
                onClick={() => setExpanded(v => ({ ...v, [w.id]: !v[w.id] }))}><ChevronDown /></button>
            </div>
            {open && <div className="marker-detail">
              {w.obs && <p>{w.obs}</p>}
              <div className="marker-actions">
                <button type="button" className="btn" onClick={() => { st().flyTo(w.point); showMap(); }}>
                  <LocateFixed />Ver no mapa</button>
              </div>
            </div>}
          </div>;
        })}
      </div>
      {!waypoints.length && <p>Esta expedição não tem marcadores.</p>}
    </section>
  </div></aside>;
}
