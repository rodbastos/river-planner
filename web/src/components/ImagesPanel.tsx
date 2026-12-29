import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { ChevronDown, ExternalLink, ImagePlus, LocateFixed, MapPinPlus, RefreshCw, Trash2, X } from 'lucide-react';
import { useStore, GMAPS_SEARCH_LIMIT, GMAPS_MEDIA_LIMIT } from '../store';
import { auth } from '../lib/firebase';
import { gmapsEnabled } from '../lib/gmaps';
import { flickrEnabled } from '../lib/flickr';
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

const RADII = [[500, '500 m'], [1000, '1 km'], [2000, '2 km'], [5000, '5 km'], [10000, '10 km']] as const;
const fmt = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const distLabel = (m: number) => m >= 950 ? `${fmt(m / 1000)} km` : `${Math.round(m)} m`;
const fmtDate = (iso: string) => iso.length === 4 ? iso
  : iso.length === 7 ? `${iso.slice(5, 7)}/${iso.slice(0, 4)}`
  : `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export default function ImagesPanel() {
  const waypoints = useStore(s => s.waypoints);
  const putIn = useStore(s => s.putIn);
  const takeOut = useStore(s => s.takeOut);
  const images = useStore(s => s.images);
  const loading = useStore(s => s.imagesLoading);
  const error = useStore(s => s.imagesError);
  const radius = useStore(s => s.imageRadius);
  const filter = useStore(s => s.imageWaypointId);
  const source = useStore(s => s.imageSource);
  const usage = useStore(s => s.gmapsUsage);
  const importing = useStore(s => s.photoImport);
  const uid = useUid();
  const fileRef = useRef<HTMLInputElement>(null);
  const st = useStore.getState;

  const markers = markerMap(putIn, waypoints, takeOut);
  const photos = (images ?? []).filter(p => !filter || p.wpid === filter);
  const visible = photos.filter(p => !source || p.source === source);

  return <>
    <div className="chart-tools">
      <select aria-label="Ponto" value={filter ?? ''}
        onChange={e => st().setImageWaypoint(e.target.value || null)}>
        <option value="">Todos os pontos</option>
        {putIn && <option value="putin">Put-in</option>}
        {waypoints.map((w, i) =>
          <option key={w.id} value={w.id}>{w.note || `Marcador ${i + 1}`}</option>)}
        {takeOut && <option value="takeout">Take-out</option>}
      </select>
      <select aria-label="Fonte" value={source ?? ''}
        onChange={e => st().setImageSource((e.target.value || null) as GeoPhoto['source'] | null)}>
        <option value="">Todas as fontes</option>
        <option value="commons">Wikimedia Commons</option>
        <option value="inat">iNaturalist</option>
        {flickrEnabled && <option value="flickr">Flickr</option>}
        {gmapsEnabled && <option value="places">Google Maps</option>}
        <option value="user">Usuários</option>
      </select>
      <select aria-label="Raio de busca" value={radius}
        onChange={e => st().setImageRadius(Number(e.target.value))}>
        {RADII.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <button className="icon" title="Buscar novamente" disabled={loading}
        onClick={() => st().fetchImages(true)}><RefreshCw /></button>
      <input ref={fileRef} type="file" multiple hidden
        accept=".zip,image/jpeg" aria-label="Arquivos de fotos"
        onChange={e => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) void st().importPhotos(files);
        }} />
      <button className="icon" disabled={!uid || !!importing?.startsWith('Importando')}
        title={uid ? 'Enviar .zip ou fotos com GPS no EXIF (públicas para todos)'
          : 'Entre com o Google para enviar fotos'}
        onClick={() => fileRef.current?.click()}><ImagePlus /></button>
      <span>{importing ?? (loading ? 'Buscando fotos…'
        : error ?? (images ? `${visible.length} ${visible.length === 1 ? 'foto' : 'fotos'} · Commons ${photos.filter(p => p.source === 'commons').length} · iNat ${photos.filter(p => p.source === 'inat').length} · Flickr ${photos.filter(p => p.source === 'flickr').length} · Google ${photos.filter(p => p.source === 'places').length} · Usuários ${photos.filter(p => p.source === 'user').length}` : ''))
        }{gmapsEnabled && usage != null &&
          ` · Google ${usage.search >= GMAPS_SEARCH_LIMIT || usage.media >= GMAPS_MEDIA_LIMIT ? 'pausado ' : ''}${usage.search}/${GMAPS_SEARCH_LIMIT} buscas · ${usage.media}/${GMAPS_MEDIA_LIMIT} fotos`}</span>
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
        Nenhuma foto {source ? 'da fonte selecionada ' : ''}georreferenciada num raio
        de {distLabel(radius)} dos pontos. Tente ampliar o raio.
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
                    .filter(Boolean).join(' · ') + `\n${sel.page}`,
                });
                setSel(null);
              }}><MapPinPlus />Ponto</button>
            <button className="btn" onClick={() => { st().flyTo(sel.point); setSel(null); }}>
              <LocateFixed />Ver no mapa</button>
            <a className="btn" href={sel.page} target="_blank" rel="noopener noreferrer">
              <ExternalLink />{sel.source === 'commons' ? 'Wikimedia Commons'
                : sel.source === 'inat' ? 'iNaturalist'
                : sel.source === 'flickr' ? 'Flickr'
                : sel.source === 'user' ? 'Abrir foto' : 'Google Maps'}</a>
            {sel.source === 'user' && sel.ownerId === uid &&
              <button className="icon" title="Apagar minha foto"
                onClick={() => { void st().deletePhoto(sel); setSel(null); }}><Trash2 /></button>}
            <button className="icon" title="Fechar" onClick={() => setSel(null)}><X /></button>
          </div>
        </figcaption>
      </figure>
    </div>;
}
