import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { onAuthStateChanged } from 'firebase/auth';
import { Bookmark, Check, Copy, Download, FileUp, FolderOpen, HardDriveDownload, Pencil, Plus, RefreshCw, Route, Save, Share2, Trash2 } from 'lucide-react';
import { auth } from '../lib/firebase';
import { deleteExpedition, listExpeditions, saveExpedition, type Expedition } from '../lib/expeditions';
import { corridorMarginKm, downloadPackage, getPackage, listPackages, removePackage, packageState, type OfflinePackage } from '../lib/offline';
import { lengthKm, metricsFor, processProfile, SAMPLE_STEP_M, PROFILE_ALGO_VERSION } from '../lib/geo';
import { downloadText, exportKml } from '../lib/kmlExport';
import { activeImagePoints, loadSession, persistSession, useStore } from '../store';
import type { LonLat, RouteData, Waypoint } from '../types';

interface SavedRoute {
  sampleStepM: number;
  id: string;
  ownerId: string;
  name: string;
  route: RouteData;
  putIn: LonLat | null;
  takeOut: LonLat | null;
  waypoints: Waypoint[];
}

export default function RouteManager({ children, creation }: {
  children: ReactNode;
  /** Conteúdo de criação sem rota (pontos do rio) — vem antes do import. */
  creation?: ReactNode;
}) {
  const route = useStore(s => s.route);
  const putIn = useStore(s => s.putIn);
  const takeOut = useStore(s => s.takeOut);
  const waypoints = useStore(s => s.waypoints);
  const routing = useStore(s => s.routing);
  const readOnly = useStore(s => s.readOnly);
  const hasProfile = useStore(s => !!s.profile);
  const profileLoading = useStore(s => s.profileLoading);
  const sampleStepM = useStore(s => s.profile?.sampleStepM ?? 250);
  const navigate = useNavigate();
  const [uid, setUid] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(() =>
    useStore.getState().expedition?.mine
      ? useStore.getState().expedition!.name
      : loadSession()?.name ?? null);
  const [saved, setSaved] = useState<SavedRoute | null>(() => {
    const st = useStore.getState();
    const doc = loadSession()?.saved;
    return doc && st.route
      ? { ...doc, route: st.route, putIn: st.putIn, takeOut: st.takeOut,
        waypoints: st.waypoints, sampleStepM }
      : null;
  });
  const [library, setLibrary] = useState(() => !loadSession());
  const [busy, setBusy] = useState<'saving' | 'reading' | 'deleting' | null>(null);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const [drag, setDrag] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const active = name !== null;
  const label = name?.trim() || '';
  const dirty = saved
    ? label !== saved.name || route !== saved.route || putIn !== saved.putIn || takeOut !== saved.takeOut
      || waypoints !== saved.waypoints || sampleStepM !== saved.sampleStepM
    : !!(label || route || putIn || takeOut || waypoints.length);

  useEffect(() => auth ? onAuthStateChanged(auth, user => {
    setUid(user && !user.isAnonymous ? user.uid : null);
    // Keep the previous profile visible until the new samples arrive. Profiles
    // fetched by an older algorithm version are resampled once.
    const st = useStore.getState();
    if (user && !user.isAnonymous && st.route && st.profile && !st.profileLoading
        && !st.readOnly
        && (st.profile.sampleStepM !== SAMPLE_STEP_M || st.profile.algoVersion !== PROFILE_ALGO_VERSION)) {
      void st.fetchProfile();
    }
    // Expedição própria aberta por /e/:id: vincula o editor ao documento.
    const exp = st.expedition;
    if (user && !user.isAnonymous && exp?.mine && st.route) {
      setName(exp.name);
      setSaved({ id: exp.id, ownerId: user.uid, name: exp.name,
        route: st.route!, putIn: st.putIn, takeOut: st.takeOut,
        waypoints: st.waypoints, sampleStepM: st.profile?.sampleStepM ?? 250 });
    }
  }) : undefined, []);

  useEffect(() => {
    if (readOnly) return;
    persistSession({ name, saved: saved ? { id: saved.id, ownerId: saved.ownerId, name: saved.name } : null });
  }, [name, saved, readOnly]);

  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = true; }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function start() {
    if (dirty && !window.confirm('Descartar as alterações não salvas desta rota?')) return;
    useStore.getState().clearAll();
    setError('');
    setNotice('');
    setLibrary(false);
    setName('');
    setSaved(null);
    setReload(n => n + 1);
    navigate('/app');
    requestAnimationFrame(() => title.current?.focus());
  }

  function open(item: { id: string }) {
    if (dirty && !window.confirm('Descartar as alterações não salvas desta rota?')) return;
    navigate(`/e/${item.id}`);
  }

  async function remove(item: Pick<SavedRoute, 'id' | 'ownerId' | 'name'>) {
    if (!uid || busy || item.ownerId !== uid) return;
    if (!window.confirm(`Excluir a rota “${item.name}”? Esta ação não pode ser desfeita.`)) return;
    setBusy('deleting');
    setError('');
    try {
      await deleteExpedition(item.id);
      setReload(n => n + 1);
      if (saved?.id === item.id) {
        useStore.getState().clearAll();
        setSaved(null);
      }
    } catch (e) {
      setError(`Não foi possível excluir a rota. ${e instanceof Error ? e.message : ''}`);
    } finally { setBusy(null); }
  }

  async function save() {
    if (!route || !label || !uid || busy || (saved && saved.ownerId !== uid)) return;
    // Expedição sem perfil fica incompleta para quem abre o link — exige o
    // cálculo antes de gravar profileJson.
    if (!useStore.getState().profile) {
      setError(useStore.getState().profileLoading
        ? 'Aguarde o cálculo do perfil de elevação para salvar.'
        : 'Sem perfil de elevação — calcule-o antes de salvar.');
      return;
    }
    setBusy('saving');
    setError('');
    setLibrary(false);
    const firstSave = !saved;
    try {
      const { profile, waypoints, imagePoints, imageSources, imageRadius } = useStore.getState();
      const metrics = profile && metricsFor(route.line, 0, route.lengthKm,
        profile.smooth[0], profile.smooth[profile.smooth.length - 1]);
      const id = await saveExpedition(uid, {
        name: label, route: route.line, routeSource: route.source, putIn, takeOut, profile, metrics,
        waypoints,
        imageFilters: {
          points: [...imagePoints], sources: [...imageSources], radius: imageRadius,
        },
      }, saved?.id);
      setSaved({ id, ownerId: uid, name: label, route, putIn, takeOut, waypoints, sampleStepM });
      useStore.setState({ expedition: { id, mine: true, name: label, updatedAtMs: Date.now() } });
      if (firstSave) {
        // O ID gerado pelo Firestore vira a URL canônica /e/{id}.
        navigate(`/e/${id}`, { replace: true });
        setNotice('Rota salva. Quem tiver o link poderá ler o traçado, os marcadores e as observações.');
      }
    } catch (e) {
      setError(`Não foi possível salvar a rota. ${e instanceof Error ? e.message : ''}`);
    } finally { setBusy(null); }
  }

  async function share() {
    if (!saved) return;
    const url = `${location.origin}/e/${saved.id}`;
    const data = { title: label, text: `Rota “${label}” no Ygar.app`, url };
    try {
      if (navigator.share) { await navigator.share(data); return; }
      throw 'copy';
    } catch {
      try { await navigator.clipboard.writeText(url); setCopied(true);
        setTimeout(() => setCopied(false), 3000); }
      catch { window.prompt('Copie o link:', url); }
    }
  }

  async function read(f: File) {
    if (busy) return;
    setLibrary(false);
    setBusy('reading');
    setError('');
    try {
      const text = await f.text();
      const st = useStore.getState();
      if (st.route || st.routing) return;
      st.importTrack(f.name, text);
      const suggestion = useStore.getState().route?.name || f.name.replace(/\.(gpx|kml)$/i, '');
      setName(current => current?.trim() ? current : suggestion);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao importar.');
    } finally { setBusy(null); }
  }

  const accountHint = !uid ? 'Entre com o Google para salvar suas rotas.'
    : saved && saved.ownerId !== uid ? 'Entre na conta que abriu esta rota para salvar.' : '';
  const clean = saved && !dirty;
  const ownRoute = !!saved && saved.ownerId === uid;

  return <>
    <section className="routes">
      {!active && <><h2><Route />Minhas rotas</h2><div className="landscape" /></>}
      <div className="route-actions">
        <button className={active ? 'btn' : 'primary'} disabled={!!busy} onClick={() => start()}>
          <Plus />Nova rota
        </button>
        {active && <button className="btn" disabled={!!busy} aria-expanded={library}
          onClick={() => setLibrary(!library)}><FolderOpen />Abrir</button>}
      </div>
      {library && <Library key={uid} uid={uid} reload={reload} busy={!!busy} open={open} remove={item => void remove(item)} />}
      {active && <>
        <label className="name">
          <input ref={title} aria-label="Nome da rota" placeholder="Nome da rota" value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          <Pencil />
        </label>
        {route && <>
          <div className="route-actions grid">
            <button className="primary" disabled={!label || !!accountHint || !!busy || !!routing || !!clean || !hasProfile}
              title={!hasProfile ? 'Calcule o perfil de elevação para salvar' : undefined}
              onClick={save}>{clean ? <Check /> : <Save />}
              {busy === 'saving' ? 'Salvando…' : clean ? 'Salva' : 'Salvar'}
            </button>
            {saved && ownRoute && <button className="btn" title="Duplicar — criar uma cópia sua, independente"
              disabled={!!busy || !hasProfile} onClick={async () => {
                if (busy) return;
                const { profile, waypoints } = useStore.getState();
                if (!profile) { setError('Sem perfil de elevação para duplicar.'); return; }
                setBusy('saving');
                setError('');
                try {
                  const { duplicateExpedition } = await import('../lib/expeditions');
                  const metrics = metricsFor(route.line, 0, route.lengthKm,
                    profile.smooth[0], profile.smooth[profile.smooth.length - 1]);
                  const { imagePoints, imageSources, imageRadius } = useStore.getState();
                  const id = await duplicateExpedition(uid, {
                    name: `${label} (cópia)`, route: route.line, routeSource: route.source,
                    putIn, takeOut, metrics, profile, waypoints,
                    imageFilters: {
                      points: [...imagePoints], sources: [...imageSources], radius: imageRadius,
                    },
                  });
                  navigate(`/e/${id}`);
                } catch (e) {
                  setError(`Não foi possível duplicar. ${e instanceof Error ? e.message : ''}`);
                } finally { setBusy(null); }
              }}><Copy />Duplicar</button>}
            {saved && <button className="btn" title={dirty
              ? 'Compartilhar — o link abre a última versão salva (há alterações pendentes)'
              : 'Compartilhar link da rota'}
              onClick={() => void share()}>
              {copied ? <><Check />Copiado</> : <><Share2 />Compartilhar</>}
            </button>}
            {saved && ownRoute && <OfflineButton uid={uid!} id={saved.id} />}
            <button className="btn" title="Exportar KML" onClick={() => {
              const name = label || 'Rota';
              downloadText(`${name.replace(/\s+/g, '-')}.kml`, exportKml({ name, line: route.line, putIn, takeOut, waypoints }));
            }}><Download />KML</button>
            {saved && <button className="icon" title="Excluir rota salva" aria-label="Excluir rota salva"
              disabled={!ownRoute || !!busy || !!routing} onClick={() => void remove(saved)}><Trash2 /></button>}
          </div>
          <p role="status">{accountHint || (!hasProfile
            ? (profileLoading ? 'Calculando o perfil de elevação…'
              : 'Sem perfil de elevação — calcule-o para salvar.')
            : !label ? 'Dê um nome à rota para salvar.'
            : busy === 'saving' ? 'Salvando…' : busy === 'deleting' ? 'Excluindo…'
            : dirty && saved ? 'Alterações não salvas — o link compartilha a última versão salva.'
            : clean ? 'Todas as alterações salvas.' : 'Alterações não salvas.')}</p>
          {notice && <p role="status">{notice}</p>}
        </>}
        {error && <p role="alert">{error}</p>}
      </>}
    </section>
    {active && !route && creation}
    {active && !route && <section>
      <input hidden type="file" accept=".kml,.gpx" ref={file}
        onChange={e => { const f = e.target.files?.[0]; if (f) void read(f); e.target.value = ''; }} />
      <button className={`drop ${drag ? 'drag' : ''}`} disabled={!!busy || !!routing}
        onClick={() => file.current?.click()}
        onDragOver={e => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) void read(f); }}>
        <FileUp />{busy === 'reading' ? 'Importando…' : 'Importar KML ou GPX'}
      </button>
      <p>Ou importe um trajeto — a linha mais longa do arquivo vira a rota.</p>
    </section>}
    {active && children}
  </>;
}

/** Botão "Baixar para uso offline" com estado e atualização/remoção local. */
function OfflineButton({ uid, id }: { uid: string; id: string }) {
  const [pkg, setPkg] = useState<OfflinePackage | null>(null);
  const [busy, setBusy] = useState<'down' | 'del' | null>(null);
  const [fail, setFail] = useState('');
  const [progress, setProgress] = useState('');
  const route = useStore(s => s.route);
  const marginKm = route
    ? corridorMarginKm(route.line.geometry.coordinates as LonLat[])
    : 0;
  const coverage = `traçado, marcadores, perfil, hidrografia e fotos numa faixa de ~${Math.round(marginKm)} km ao redor da rota`;
  const updatedAtMs = useStore(s => s.expedition?.id === id ? s.expedition.updatedAtMs : null);
  const state = busy === 'down' ? 'downloading'
    : packageState(pkg, { updatedAtMs });

  useEffect(() => {
    let live = true;
    getPackage(uid, id).then(p => { if (live) setPkg(p); });
    return () => { live = false; };
  }, [uid, id, state === 'downloading']);

  async function download() {
    setBusy('down');
    setFail('');
    setProgress('');
    try {
      // O perfil calculado na sessão cobre documento salvo antes do fim do cálculo.
      const st = useStore.getState();
      const profile = st.expedition?.id === id ? st.profile : null;
      // Painel de imagens nunca aberto? Busca agora para incluir as fotos.
      const all = st.images
        ?? await st.fetchImages().then(() => useStore.getState().images);
      // Mesma filtragem visível do painel — pontos/fontes fora não vão no pacote.
      const pointSel = activeImagePoints(useStore.getState());
      const srcSel = useStore.getState().imageSources;
      const photos = all?.filter(p =>
        (!pointSel || pointSel.has(p.wpid ?? '')) &&
        (!srcSel.size || srcSel.has(p.source)));
      setPkg(await downloadPackage(uid, id, {
        profile,
        photos,
        onProgress: (phase, done, total) => setProgress(
          phase === 'imagens' ? `Imagens ${done}/${total}`
            : phase === 'fotos' ? `Fotos ${done}/${total}` : 'Hidrografia…'),
      }));
    } catch (e) {
      setFail(e instanceof Error ? e.message : 'Falha no download.');
    } finally { setBusy(null); }
  }

  async function remove() {
    setBusy('del');
    try { await removePackage(uid, id); setPkg(null); }
    finally { setBusy(null); }
  }

  return <span className="offline">
    {state === 'none' && <button className="btn" title={`Baixa ${coverage}`}
      onClick={() => void download()}>
      <HardDriveDownload />Baixar p/ offline</button>}
    {state === 'downloading' && <button className="btn" disabled>
      <HardDriveDownload />{progress || 'Baixando…'}</button>}
    {state === 'ready' && <>
      <span role="status" className="offline-ok" title="Cópia baixada — abre sem internet"><Check />Offline</span>
      <button className="icon" title="Remover cópia local" aria-label="Remover cópia local"
        disabled={busy === 'del'} onClick={() => void remove()}><Trash2 /></button>
    </>}
    {state === 'update' && <>
      <button className="btn" title="Atualização disponível — baixar a versão mais recente"
        onClick={() => void download()}>
        <RefreshCw />Atualizar</button>
      <button className="icon" title="Remover cópia local" aria-label="Remover cópia local"
        disabled={busy === 'del'} onClick={() => void remove()}><Trash2 /></button>
    </>}
    {fail && <span role="alert">Falha: {fail} <button className="underline" onClick={() => void download()}>Tentar</button></span>}
  </span>;
}

function Library({ uid, open, remove, reload, busy }: {
  uid: string | null;
  reload: number;
  busy: boolean;
  open: (item: { id: string }) => void;
  remove: (item: Expedition) => void;
}) {
  const [items, setItems] = useState<Expedition[]>([]);
  const [pkgs, setPkgs] = useState<OfflinePackage[]>([]);
  const [status, setStatus] = useState('Buscando rotas…');
  useEffect(() => {
    if (!uid) return;
    let active = true;
    // As cópias baixadas vêm do IndexedDB — aparecem mesmo sem rede.
    listPackages(uid).then(p => { if (active) setPkgs(p); });
    listExpeditions(uid).then(result => {
      if (!active) return;
      setItems(result);
      setStatus(result.length ? '' : 'Nenhuma rota salva ainda.');
    }).catch(() => {
      if (active) setStatus('Sem resposta do servidor — só as cópias baixadas abrem.');
    });
    return () => { active = false; };
  }, [uid, reload]);

  const remoteIds = new Set(items.map(i => i.id));
  const offlineOnly = pkgs.filter(p => !remoteIds.has(p.expId));

  return <div className="library">
    <h2><Bookmark />Rotas salvas</h2>
    {!uid ? <p>Entre com o Google para abrir e salvar rotas.</p> : status && <p role="status">{status}</p>}
    {items.map(item => <div className="library-row" key={item.id}>
      <button className="open" onClick={() => open(item)}>
        <FolderOpen /><span className="truncate">{item.name}</span>
        {item.metrics && <small>{item.metrics.lengthKm.toFixed(1).replace('.', ',')} km</small>}
        {pkgs.some(p => p.expId === item.id) &&
          <small className="pkg" title="Cópia baixada — abre sem internet">offline</small>}
      </button>
      <button className="icon" title={`Excluir ${item.name}`} aria-label={`Excluir ${item.name}`} disabled={busy} onClick={() => remove(item)}><Trash2 /></button>
    </div>)}
    {offlineOnly.map(p => <div className="library-row" key={p.expId}>
      <button className="open" onClick={() => open({ id: p.expId })}
        title="Cópia baixada — abre sem internet">
        <HardDriveDownload /><span className="truncate">{p.name}</span>
        <small className="pkg">offline</small>
      </button>
    </div>)}
  </div>;
}
