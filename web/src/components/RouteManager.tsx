import { useEffect, useRef, useState, type ReactNode } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Bookmark, Check, Download, FileUp, FolderOpen, Pencil, Plus, Route, Save, Trash2 } from 'lucide-react';
import { auth } from '../lib/firebase';
import { deleteExpedition, listExpeditions, saveExpedition, type Expedition } from '../lib/expeditions';
import { lengthKm, metricsFor, processProfile, SAMPLE_STEP_M, PROFILE_ALGO_VERSION } from '../lib/geo';
import { downloadText, exportKml } from '../lib/kmlExport';
import { loadSession, persistSession, useStore } from '../store';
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

export default function RouteManager({ children }: { children: ReactNode }) {
  const route = useStore(s => s.route);
  const putIn = useStore(s => s.putIn);
  const takeOut = useStore(s => s.takeOut);
  const waypoints = useStore(s => s.waypoints);
  const routing = useStore(s => s.routing);
  const sampleStepM = useStore(s => s.profile?.sampleStepM ?? 250);
  const [uid, setUid] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(() => loadSession()?.name ?? null);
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
        && (st.profile.sampleStepM !== SAMPLE_STEP_M || st.profile.algoVersion !== PROFILE_ALGO_VERSION)) {
      void st.fetchProfile();
    }
  }) : undefined, []);

  useEffect(() => {
    persistSession({ name, saved: saved ? { id: saved.id, ownerId: saved.ownerId, name: saved.name } : null });
  }, [name, saved]);

  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = true; }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function start(item?: Expedition) {
    if (dirty && !window.confirm('Descartar as alterações não salvas desta rota?')) return;
    useStore.getState().clearAll();
    setError('');
    setLibrary(false);
    setName(item?.name ?? '');
    setSaved(null);
    setReload(n => n + 1);
    if (!item) {
      requestAnimationFrame(() => title.current?.focus());
      return;
    }
    const { putIn, takeOut, routeSource } = item;
    const profile = item.profile?.raw.some(v => v != null) ? processProfile(item.route, item.profile) : null;
    const route: RouteData = {
      line: item.route, lengthKm: lengthKm(item.route),
      source: routeSource === 'bho6' || routeSource === 'edited' ? routeSource : 'imported',
    };
    useStore.setState({ route, putIn, takeOut, profile, chartOpen: true,
      waypoints: item.waypoints ?? [],
      ...(profile ? { elevationSource: profile.elevationSource ?? 'COPERNICUS_GLO30' } : {}) });
    setSaved({ id: item.id, ownerId: item.ownerId, name: item.name, route, putIn, takeOut,
      waypoints: item.waypoints ?? [], sampleStepM: profile?.sampleStepM ?? 250 });
    if (profile && (profile.sampleStepM !== SAMPLE_STEP_M || profile.algoVersion !== PROFILE_ALGO_VERSION)) {
      void useStore.getState().fetchProfile();
    }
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
    setBusy('saving');
    setError('');
    setLibrary(false);
    try {
      const { profile, waypoints } = useStore.getState();
      const metrics = profile && metricsFor(route.line, 0, route.lengthKm,
        profile.smooth[0], profile.smooth[profile.smooth.length - 1]);
      const id = await saveExpedition(uid, {
        name: label, route: route.line, routeSource: route.source, putIn, takeOut, profile, metrics,
        waypoints,
      }, saved?.id);
      setSaved({ id, ownerId: uid, name: label, route, putIn, takeOut, waypoints, sampleStepM });
    } catch (e) {
      setError(`Não foi possível salvar a rota. ${e instanceof Error ? e.message : ''}`);
    } finally { setBusy(null); }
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
      {library && <Library key={uid} uid={uid} reload={reload} busy={!!busy} open={start} remove={item => void remove(item)} />}
      {active && <>
        <label className="name">
          <input ref={title} aria-label="Nome da rota" placeholder="Nome da rota" value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          <Pencil />
        </label>
        {!route && <>
          <input hidden type="file" accept=".kml,.gpx" ref={file}
            onChange={e => { const f = e.target.files?.[0]; if (f) void read(f); e.target.value = ''; }} />
          <button className={`drop ${drag ? 'drag' : ''}`} disabled={!!busy || !!routing}
            onClick={() => file.current?.click()}
            onDragOver={e => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) void read(f); }}>
            <FileUp />{busy === 'reading' ? 'Importando…' : 'Importar KML ou GPX'}
          </button>
          <p>Importe um arquivo ou trace a rota pelos pontos abaixo para salvar.</p>
        </>}
        {route && <>
          <div className="route-actions">
            <button className="primary" disabled={!label || !!accountHint || !!busy || !!routing || !!clean}
              onClick={save}>{clean ? <Check /> : <Save />}
              {busy === 'saving' ? 'Salvando…' : clean ? 'Salva' : 'Salvar'}
            </button>
            {saved && <button className="icon" title="Excluir rota salva" aria-label="Excluir rota salva"
              disabled={!ownRoute || !!busy || !!routing} onClick={() => void remove(saved)}><Trash2 /></button>}
            <button className="btn" title="Exportar KML" onClick={() => {
              const name = label || 'Rota';
              downloadText(`${name.replace(/\s+/g, '-')}.kml`, exportKml({ name, line: route.line, putIn, takeOut, waypoints }));
            }}><Download />KML</button>
          </div>
          <p role="status">{accountHint || (!label ? 'Dê um nome à rota para salvar.'
            : busy === 'saving' ? 'Salvando rota…' : busy === 'deleting' ? 'Excluindo rota…' : clean ? 'Todas as alterações salvas.' : 'Alterações não salvas.')}</p>
        </>}
        {error && <p role="alert">{error}</p>}
      </>}
    </section>
    {active && children}
  </>;
}

function Library({ uid, open, remove, reload, busy }: {
  uid: string | null;
  reload: number;
  busy: boolean;
  open: (item: Expedition) => void;
  remove: (item: Expedition) => void;
}) {
  const [items, setItems] = useState<Expedition[]>([]);
  const [status, setStatus] = useState('Buscando rotas…');
  useEffect(() => {
    if (!uid) return;
    let active = true;
    listExpeditions(uid).then(result => {
      if (!active) return;
      setItems(result);
      setStatus(result.length ? '' : 'Nenhuma rota salva ainda.');
    }).catch(() => {
      if (active) setStatus('Não foi possível carregar as rotas.');
    });
    return () => { active = false; };
  }, [uid, reload]);

  return <div className="library">
    <h2><Bookmark />Rotas salvas</h2>
    {!uid ? <p>Entre com o Google para abrir e salvar rotas.</p> : status && <p role="status">{status}</p>}
    {items.map(item => <div className="library-row" key={item.id}>
      <button className="open" onClick={() => open(item)}>
        <FolderOpen /><span className="truncate">{item.name}</span>
        {item.metrics && <small>{item.metrics.lengthKm.toFixed(1).replace('.', ',')} km</small>}
      </button>
      <button className="icon" title={`Excluir ${item.name}`} aria-label={`Excluir ${item.name}`} disabled={busy} onClick={() => remove(item)}><Trash2 /></button>
    </div>)}
  </div>;
}
