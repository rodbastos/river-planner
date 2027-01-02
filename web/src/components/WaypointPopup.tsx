import { useEffect, useRef, useState } from 'react';
import { Check, ImagePlus, Search, Tag, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { parseCoordinates } from '../lib/geoparse';
import { markerKm } from '../lib/markerKm';
import { nearbyNamed, type Poi } from '../lib/osm';
import { searchUserPhotos } from '../lib/userphotos';
import MarkerIconPicker from './MarkerIconPicker';
import { MARKER_COLORS, WAYPOINT_DEFAULT_COLOR, type GeoPhoto, type LonLat, type Waypoint } from '../types';

export const gmapsUrl = (p: LonLat) =>
  `https://www.google.com/maps/search/?api=1&query=${p[1]},${p[0]}`;

// Fotos na coordenada do marcador (<15 m): primeiro as já carregadas no painel;
// sem painel aberto, consulta direta às fotos de usuários num raio pequeno.
async function waypointPhotos(w: Waypoint): Promise<GeoPhoto[]> {
  const st = useStore.getState();
  const near = (p: GeoPhoto) => p.wpid === w.id && p.dist < 15;
  const loaded = st.images?.filter(near);
  if (loaded?.length) return loaded;
  if (st.images) return [];
  try {
    return (await searchUserPhotos(w.point, 100)).filter(p => p.dist < 15);
  } catch {
    return [];
  }
}

// Mini-editor do marcador dentro do popup do mapa: mesmo conteúdo do detalhe
// no painel (nome, coordenadas, cor, POIs, foto, excluir — sem o campo de
// observações, exibida só como texto) + busca no Google Maps e thumbnails.
export default function WaypointPopup({ wpid, close }: { wpid: string; close: () => void }) {
  const w = useStore(s => s.waypoints.find(x => x.id === wpid));
  const route = useStore(s => s.route);
  const readOnly = useStore(s => s.readOnly);
  const [pois, setPois] = useState<Poi[] | 'loading' | 'error' | 'empty' | null>(null);
  const [upload, setUpload] = useState<'loading' | 'ok' | 'error' | null>(null);
  const [photos, setPhotos] = useState<GeoPhoto[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const st = useStore.getState;
  const coordKey = w?.point.join();

  useEffect(() => { if (!w) close(); }, [w, close]);
  useEffect(() => {
    let live = true;
    if (w) void waypointPhotos(w).then(p => { if (live) setPhotos(p); });
    return () => { live = false; };
  }, [coordKey]); // coordKey cobre w.point; demais campos não afetam a busca

  if (!w) return null;
  const color = w.color ?? WAYPOINT_DEFAULT_COLOR;
  const km = route ? markerKm(route.line, w.point) : null;

  async function searchNames() {
    setPois('loading');
    try {
      const found = await nearbyNamed(w!.point, 100, new AbortController().signal);
      setPois(found.length ? found : 'empty');
      if (!w!.note && found[0]) st().updateWaypoint(w!.id, { note: found[0].name });
    } catch {
      setPois('error');
    }
  }

  return <div className="marker-pop-edit">
    {photos.length > 0 && <div className="pop-photos">
      {photos.map(p => <a key={p.id} href={p.page} target="_blank" rel="noopener noreferrer"
        title={p.name}
        // Clique abre o lightbox (igual ao painel); Ctrl/middle-click segue o link.
        onClick={e => {
          if (e.ctrlKey || e.metaKey || e.button === 1) return;
          e.preventDefault();
          st().setPhotoView(p);
          close();
        }}>
        <img src={p.thumb} alt={p.name} loading="lazy" /></a>)}
    </div>}
    <div className="marker-head">
      <button type="button" className="dot" style={{ background: color }} title="Mudar cor"
        disabled={readOnly}
        onClick={() => st().updateWaypoint(w.id, {
          color: MARKER_COLORS[(MARKER_COLORS.indexOf(color) + 1) % MARKER_COLORS.length],
        })} />
      <input ref={nameInput} className="marker-name" value={w.note} placeholder="Marcador" disabled={readOnly}
        onChange={e => st().updateWaypoint(w.id, { note: e.target.value })} />
      {km != null && <span className="marker-km">
        {km.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km</span>}
    </div>
    {w.obs && <p className="pop-obs">{w.obs}</p>}
    {!readOnly && <>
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
      <div className="marker-colors" role="group" aria-label="Cor do marcador">
        {MARKER_COLORS.map(c => <button key={c} type="button" className="swatch"
          style={{ background: c }} title={c} aria-pressed={c === color}
          onClick={() => st().updateWaypoint(w.id, { color: c })} />)}
      </div>
      <MarkerIconPicker w={w} nameRef={nameInput}
        onPick={patch => st().updateWaypoint(w.id, patch)} />
    </>}
    <div className="marker-actions">
      {!readOnly && <>
        <button type="button" className="btn" disabled={pois === 'loading'}
          onClick={() => void searchNames()}><Tag />Nomes · OSM</button>
        <button type="button" className="btn" disabled={upload === 'loading'}
          onClick={() => fileInput.current?.click()}><ImagePlus />Foto</button>
        <button type="button" className="btn" onClick={() => st().removeWaypoint(w.id)}>
          <Trash2 />Excluir</button>
      </>}
      <a className="btn" target="_blank" rel="noopener noreferrer"
        href={gmapsUrl(w.point)} title="Abrir o ponto no Google Maps">
        <Search />Google Maps</a>
    </div>
    {upload === 'loading' && <p>Enviando foto…</p>}
    {upload === 'ok' && <p>Foto enviada — aparece no painel de imagens.</p>}
    {upload === 'error' && <p role="alert">Falha no envio (JPEG até 20 MB; login Google exigido).</p>}
    {pois === 'loading' && <p>Buscando nomes no OSM…</p>}
    {pois === 'error' && <p role="alert">OpenStreetMap indisponível.</p>}
    {pois === 'empty' && <p>Nada com nome a menos de 100 m.</p>}
    {Array.isArray(pois) && <div className="marker-pois">
      {pois.map(p => <button key={p.name} type="button" className="poi"
        title={`${p.kind ? `${p.kind} · ` : ''}${Math.round(p.dist)} m — usar como rótulo`}
        onClick={() => st().updateWaypoint(w.id, { note: p.name })}>{p.name}</button>)}
    </div>}
    <input ref={fileInput} type="file" accept="image/jpeg,.jpg,.jpeg" hidden
      onChange={async e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setUpload('loading');
        setUpload(await st().uploadWaypointPhoto(w, file) ? 'ok' : 'error');
      }} />
  </div>;
}
