import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Check, Undo2, X } from 'lucide-react';
import type { Map as RiverMap } from 'maplibre-gl';
import type { Feature, LineString } from 'geojson';
import { lengthKm, prepareDrag } from '../lib/geo';
import { useStore } from '../store';
import type { LonLat } from '../types';

type Pixel = { x: number; y: number };

function closest(points: Pixel[], x: number, y: number) {
  let best = Infinity, index = 0, fraction = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const size = dx * dx + dy * dy;
    if (!size) continue;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / size));
    const distance = Math.hypot(a.x + t * dx - x, a.y + t * dy - y);
    if (distance >= best) continue;
    best = distance;
    index = i;
    fraction = t;
    if (Math.min(t, 1 - t) * Math.sqrt(size) < 9) {
      if (t > 0.5) index++;
      fraction = 0;
    }
  }
  if (!fraction && (index === 0 || index === points.length - 1)) return null;
  return { index, fraction };
}

export default function RouteEditor({ map, line }: { map: RiverMap; line: Feature<LineString> }) {
  const [history, setHistory] = useState([line]);
  const draft = history[history.length - 1];
  const [radius, setRadius] = useState(500);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; edit: ReturnType<typeof prepareDrag> } | null>(null);
  const path = useRef<SVGPolylineElement>(null);
  const pixels = useRef<Pixel[]>([]);
  const changed = history.length > 1;

  function draw(coords: LonLat[]) {
    const points = coords.map(c => map.project(c));
    pixels.current = points;
    path.current?.setAttribute('points', points.map(p => `${p.x},${p.y}`).join(' '));
  }

  useEffect(() => {
    const redraw = () => draw(draft.geometry.coordinates as LonLat[]);
    redraw();
    map.on('move', redraw);
    map.on('resize', redraw);
    return () => { map.off('move', redraw); map.off('resize', redraw); };
  }, [map, draft]);

  function cancel() {
    if (!changed || window.confirm('Descartar os ajustes do traçado?')) useStore.setState({ editing: false });
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (drag.current) return;
      if (e.key === 'Escape') cancel();
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && changed) {
        e.preventDefault();
        setHistory(h => h.slice(0, -1));
      }
    };
    const warn = (e: BeforeUnloadEvent) => { if (changed) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('keydown', key);
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('beforeunload', warn);
    };
  }, [changed]);

  function position(e: PointerEvent<SVGSVGElement>): LonLat {
    const rect = e.currentTarget.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }
  function start(e: PointerEvent<SVGSVGElement>) {
    if (drag.current || e.button !== 0) return;
    const [x, y] = position(e);
    const hit = closest(pixels.current, x, y);
    if (!hit) return;
    map.stop();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x, y, edit: prepareDrag(draft, hit.index, hit.fraction, radius) };
    setDragging(true);
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    const action = drag.current;
    if (!action || action.id !== e.pointerId) return;
    const [x, y] = position(e);
    const target = map.unproject([x, y]).wrap().toArray() as LonLat;
    if (e.type === 'pointermove') {
      draw(action.edit.preview(target));
      return;
    }
    drag.current = null;
    setDragging(false);
    if (e.type === 'pointerup' && Math.hypot(x - action.x, y - action.y) >= 3) {
      const next = action.edit.finish(target);
      setHistory(h => [...h, next]);
    } else draw(draft.geometry.coordinates as LonLat[]);
  }

  return <>
    <svg className="edit-line" onPointerDown={start} onPointerMove={move}
      onPointerUp={move} onLostPointerCapture={move} onPointerCancel={move}>
      <defs><polyline id="draft-route" ref={path} /></defs>
      <use href="#draft-route" stroke="#ffca52" strokeWidth="4" />
      <use href="#draft-route" stroke="transparent" strokeWidth="24" className="edit-hit" />
    </svg>
    <div className="edit-tools floating">
      <p>Arraste a linha amarela até a calha. Os extremos ficam fixos.</p>
      <div>
        <select aria-label="Trecho movido ao arrastar" disabled={dragging} value={radius}
          onChange={e => setRadius(Number(e.target.value))}>
          <option value={0}>Só o ponto</option>
          {[100, 250, 500, 1000].map(m => <option key={m} value={m}>±{m} m</option>)}
        </select>
        <button className="icon" title="Desfazer (Ctrl+Z)" aria-label="Desfazer" disabled={!changed || dragging}
          onClick={() => setHistory(h => h.slice(0, -1))}><Undo2 /></button>
        <button className="btn" disabled={dragging} onClick={cancel}><X />Cancelar</button>
        <button className="primary" disabled={!changed || dragging || !lengthKm(draft)}
          onClick={() => useStore.getState().applyEdit(draft)}><Check />Aplicar</button>
      </div>
      <p>Alcance ao longo da rota · {lengthKm(draft).toFixed(2).replace('.', ',')} km · Aplicar recalcula pelo eixo</p>
    </div>
  </>;
}
