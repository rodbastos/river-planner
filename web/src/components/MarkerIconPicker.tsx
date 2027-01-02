import type { RefObject } from 'react';
import { CircleOff } from 'lucide-react';
import { MARKER_ICONS, waypointIcon, type MarkerIconId } from '../lib/markerIcons';
import type { Waypoint } from '../types';

/** Linha de seleção de ícone do marcador (detalhe no painel e popup do mapa).
 *  Sem nome ainda, a escolha preenche o rótulo e devolve o foco ao campo de
 *  nome (`nameRef`) para o usuário completar ("Acampamento…"). */
export default function MarkerIconPicker({ w, onPick, nameRef }: {
  w: Waypoint;
  onPick: (patch: Partial<Waypoint>) => void;
  nameRef?: RefObject<HTMLInputElement | null>;
}) {
  const active = waypointIcon(w);
  const pick = (id: MarkerIconId | 'none') => {
    const patch: Partial<Waypoint> = { icon: id };
    if (id !== 'none' && !w.note.trim()) {
      patch.note = MARKER_ICONS[id].label;
      requestAnimationFrame(() => {
        const el = nameRef?.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    }
    onPick(patch);
  };
  return <div className="marker-icons" role="group" aria-label="Ícone do marcador">
    {Object.entries(MARKER_ICONS).map(([id, { label, Icon }]) =>
      <button key={id} type="button" className="mbtn" title={label}
        aria-pressed={active === id}
        onClick={() => pick(active === id ? 'none' : id as MarkerIconId)}><Icon /></button>)}
    <button type="button" className="mbtn" title="Sem ícone" aria-pressed={!active}
      onClick={() => pick('none')}><CircleOff /></button>
  </div>;
}
