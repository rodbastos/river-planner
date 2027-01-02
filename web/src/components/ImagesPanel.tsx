import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { ChevronDown, ExternalLink, ImagePlus, LocateFixed, MapPinPlus, RefreshCw, Trash2, X } from 'lucide-react';
import { activeImagePoints, IMAGE_RADII, useStore } from '../store';
import { auth } from '../lib/firebase';
import { flickrEnabled } from '../lib/flickr';
import { useOnline } from '../lib/online';
import { thumbAt } from '../lib/commons';
import { WAYPOINT_DEFAULT_COLOR, type GeoPhoto } from '../types';

function useUid() {
  const [uid, setUid] = useState<string | null>(null);
  useEffect(() =>
    auth ? onAuthStateChanged(auth, u => setUid(u && !u.isAnonymous ? u.uid : null))
      : undefined, []);
  return uid;
}

function markerMap(putIn: GeoPhoto['point'] | null, waypoints: { id: string; note: string; color?: string }[], takeOut: GeoPhoto['point'] | null) {
  const markers = new Map<string, { label: string; color: string }>();
  // Mesmas cores dos pontos no mapa.
  if (putIn) markers.set('putin', { label: 'Put-in', color: '#52e2c0' });
  waypoints.forEach((w, i) => markers.set(w.id,
    { label: w.note || `Marcador ${i + 1}`, color: w.color ?? WAYPOINT_DEFAULT_COLOR }));
  if (takeOut) markers.set('takeout', { label: 'Take-out', color: '#ffbc71' });
  return markers;
}

/** Rótulo/cor das fotos sem ponto nomeado próximo (wpid ''). */
const NO_POINT = { label: 'Sem ponto', color: '#64748b' };

const fmt = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const distLabel = (m: number) => m >= 950 ? `${fmt(m / 1000)} km` : `${Math.round(m)} m`;
const fmtDate = (iso: string) => iso.length === 4 ? iso
  : iso.length === 7 ? `${iso.slice(5, 7)}/${iso.slice(0, 4)}`
  : `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

interface FilterOption { id: string; label: string; color?: string }

/** Dropdown com seleção múltipla — sel null = tudo selecionado. */
function FilterSelect({ label, all, none, options, sel, onToggle }: {
  label: string;
  /** Texto quando a seleção cobre todos os itens (ou sel é null). */
  all: string;
  /** Texto quando a seleção não cobre nenhum item da lista. */
  none: string;
  options: FilterOption[];
  sel: Set<string> | null;
  onToggle: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const n = sel ? options.filter(o => sel.has(o.id)).length : options.length;
  const detail = !sel || n === options.length ? all
    : n === 0 ? none
    : n === 1 ? options.find(o => sel.has(o.id))!.label
    : `${n}`;
  const summary = `${label}: ${detail}`;
  return <div className="fsel" ref={ref}>
    <button type="button" aria-label={label} aria-expanded={open}
      title={label} onClick={() => setOpen(!open)}>
      <span className="truncate">{summary}</span><ChevronDown />
    </button>
    {open && <div className="fsel-panel">
      {options.map(o => <label key={o.id} className="fsel-row">
        {o.color && <i className="fsel-dot" style={{ background: o.color }} />}
        <span className="truncate">{o.label}</span>
        <input type="checkbox" role="switch" checked={!sel || sel.has(o.id)}
          onChange={() => onToggle(o.id)} />
      </label>)}
      {!options.length && <p className="fsel-empty">Nenhum item.</p>}
    </div>}
  </div>;
}

export default function ImagesPanel() {
  const waypoints = useStore(s => s.waypoints);
  const putIn = useStore(s => s.putIn);
  const takeOut = useStore(s => s.takeOut);
  const hasRoute = useStore(s => !!s.route);
  const images = useStore(s => s.images);
  const loading = useStore(s => s.imagesLoading);
  const error = useStore(s => s.imagesError);
  const radius = useStore(s => s.imageRadius);
  const pointsSel = useStore(s => s.imagePoints);
  const sourcesSel = useStore(s => s.imageSources);
  const importing = useStore(s => s.photoImport);
  const online = useOnline();
  const uid = useUid();
  const fileRef = useRef<HTMLInputElement>(null);
  const st = useStore.getState;

  const markers = markerMap(putIn, waypoints, takeOut);
  const pointOptions: FilterOption[] = [...markers.entries()]
    .map(([id, m]) => ({ id, label: m.label, color: m.color }));
  if (images?.some(p => !p.wpid)) pointOptions.push({ id: '', ...NO_POINT });
  const sourceOptions: FilterOption[] = [
    { id: 'commons', label: 'Wikimedia Commons' },
    { id: 'inat', label: 'iNaturalist' },
    ...(flickrEnabled ? [{ id: 'flickr', label: 'Flickr' }] : []),
    { id: 'user', label: 'Usuários' },
  ];
  const pointFilter = activeImagePoints({ imagePoints: pointsSel, putIn, takeOut, waypoints, images });
  const sourceFilter = sourcesSel.size ? sourcesSel : null;
  const photos = (images ?? [])
    .filter(p => !pointFilter || pointFilter.has(p.wpid ?? ''));
  const visible = photos
    .filter(p => !sourceFilter || sourceFilter.has(p.source));

  return <>
    <div className="chart-tools img-tools">
      <FilterSelect label="Pontos" all="todos" none="nenhum"
        options={pointOptions} sel={pointFilter}
        onToggle={id => st().toggleImagePoint(id)} />
      <FilterSelect label="Fontes" all="todas" none="nenhuma"
        options={sourceOptions}
        sel={sourceFilter as Set<string> | null}
        onToggle={id => st().toggleImageSource(id as GeoPhoto['source'])} />
      <select aria-label="Raio de busca" value={radius}
        onChange={e => st().setImageRadius(Number(e.target.value))}>
        {IMAGE_RADII.map(v => <option key={v} value={v}>{distLabel(v)}</option>)}
      </select>
      {online && <button className="icon" title="Buscar novamente" disabled={loading}
        onClick={() => st().fetchImages(true)}><RefreshCw /></button>}
      <input ref={fileRef} type="file" multiple hidden
        accept=".zip,image/jpeg" aria-label="Arquivos de fotos"
        onChange={e => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) void st().importPhotos(files);
        }} />
      {online && <button className="icon" disabled={!uid || !!importing?.startsWith('Importando')}
        title={uid ? 'Enviar .zip ou fotos com GPS no EXIF (públicas para todos)'
          : 'Entre com o Google para enviar fotos'}
        onClick={() => fileRef.current?.click()}><ImagePlus /></button>}
      <span>{importing ?? (loading ? 'Buscando fotos…'
        : error ?? (images ? `${visible.length} ${visible.length === 1 ? 'foto' : 'fotos'} · Commons ${photos.filter(p => p.source === 'commons').length} · iNat ${photos.filter(p => p.source === 'inat').length} · Flickr ${photos.filter(p => p.source === 'flickr').length} · Usuários ${photos.filter(p => p.source === 'user').length}` : ''))
        }</span>
      <button className="icon ml-auto" title="Recolher"
        onClick={() => st().setChartOpen(false)}><ChevronDown /></button>
    </div>
    <div className="images">
      {!!visible.length && <div className="img-grid">
        {visible.map(p => {
          const m = p.wpid ? markers.get(p.wpid) : undefined;
          return <div key={p.id} className="img-card">
            <button className="img-open" title={`${p.name} · ${m?.label ?? ''}`}
              onClick={() => st().setPhotoView(p)}>
              <img src={p.thumb} alt={p.name} loading="lazy" />
              <span>{p.name}</span>
              {p.date && <em className="img-date">{fmtDate(p.date)}</em>}
            </button>
            {m && <i className="img-badge" style={{ background: m.color }}>{m.label}</i>}
            <button className="img-hide" title="Ocultar esta foto"
              onClick={() => st().hideImage(p.id)}><X /></button>
          </div>;
        })}
      </div>}
      {images && !visible.length && !loading && <p>
        Nenhuma foto {sourcesSel.size ? 'das fontes selecionadas ' : ''}georreferenciada
        num raio de {distLabel(radius)} {hasRoute ? 'da rota' : 'dos pontos'}.
        Tente ampliar o raio.
      </p>}
    </div>
  </>;
}

/** Lightbox da foto: montado no App — abre pelo grid do painel ou pelo popup do marcador. */
export function PhotoLightbox() {
  const sel = useStore(s => s.photoView);
  const waypoints = useStore(s => s.waypoints);
  const putIn = useStore(s => s.putIn);
  const takeOut = useStore(s => s.takeOut);
  const uid = useUid();
  const st = useStore.getState;

  useEffect(() => {
    if (!sel) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') st().setPhotoView(null); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [sel]);

  if (!sel) return null;
  const markers = markerMap(putIn, waypoints, takeOut);
  const selMarker = sel.wpid ? markers.get(sel.wpid) : undefined;
  const setSel = st().setPhotoView;

  return <div className="lightbox" onClick={() => setSel(null)}>
      <figure onClick={e => e.stopPropagation()}>
        <img src={sel.source === 'commons' ? thumbAt(sel.thumb, 1280) : sel.url}
          alt={sel.name} />
        <figcaption>
          <b>{sel.name}</b>
          <span>{[selMarker && `${distLabel(sel.dist)} de ${selMarker.label}`,
            sel.date && `Foto: ${fmtDate(sel.date)}`, sel.artist, sel.license]
            .filter(Boolean).join(' · ')}</span>
          <div className="lb-actions">
            <button className="btn" title="Criar marcador na posição da foto"
              onClick={() => {
                st().addWaypoint(sel.point, {
                  note: sel.name.slice(0, 80),
                  obs: [sel.date && `Foto: ${fmtDate(sel.date)}`, sel.artist, sel.license]
                    .filter(Boolean).join(' · '),
                });
                setSel(null);
              }}><MapPinPlus />Ponto</button>
            <button className="btn" onClick={() => { st().flyTo(sel.point); setSel(null); }}>
              <LocateFixed />Ver no mapa</button>
            <a className="btn" href={sel.page} target="_blank" rel="noopener noreferrer">
              <ExternalLink />{sel.source === 'commons' ? 'Wikimedia Commons'
                : sel.source === 'inat' ? 'iNaturalist'
                : sel.source === 'flickr' ? 'Flickr' : 'Abrir foto'}</a>
            {sel.source === 'user' && sel.ownerId === uid &&
              <button className="icon" title="Apagar minha foto"
                onClick={() => { void st().deletePhoto(sel); setSel(null); }}><Trash2 /></button>}
            <button className="icon" title="Fechar" onClick={() => setSel(null)}><X /></button>
          </div>
        </figcaption>
      </figure>
    </div>;
}
