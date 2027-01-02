import type { ComponentType } from 'react';
import { Anchor, Camera, Flag, Kayak, Tent, TriangleAlert, Waves } from 'lucide-react';
import { TbBuildingBridge2 } from 'react-icons/tb';
import type { Waypoint } from '../types';

/** Componente de ícone 24×24 (lucide-react ou react-icons — ambos aceitam
 *  `size`/`color`/`strokeWidth`, suficiente para a rasterização SDF no mapa). */
export type MarkerIconComponent = ComponentType<{
  size?: number | string;
  color?: string;
  strokeWidth?: number | string;
  className?: string;
}>;

/** Conjunto de ícones dos marcadores (máx. 7). `putin`, `takeout` e `bridge`
 *  são aplicados automaticamente aos respectivos pontos; os demais o usuário
 *  escolhe no detalhe do marcador. */
export const MARKER_ICONS = {
  putin: { label: 'Embarque', Icon: Kayak },
  takeout: { label: 'Desembarque', Icon: Flag },
  bridge: { label: 'Ponte', Icon: TbBuildingBridge2 },
  rapid: { label: 'Corredeira', Icon: Waves },
  camp: { label: 'Acampamento', Icon: Tent },
  danger: { label: 'Perigo', Icon: TriangleAlert },
  support: { label: 'Apoio / porto', Icon: Anchor },
} satisfies Record<string, { label: string; Icon: MarkerIconComponent }>;

export type MarkerIconId = keyof typeof MARKER_ICONS;

/** Ícones só de mapa — viram imagem SDF junto com os de marcador, mas não
 *  entram no seletor (o conjunto do marcador é fechado em 7). */
const MAP_ONLY_ICONS = {
  photo: { label: 'Foto', Icon: Camera },
} satisfies Record<string, { label: string; Icon: MarkerIconComponent }>;

export type MapIconId = MarkerIconId | keyof typeof MAP_ONLY_ICONS;

/** Tudo que é registrado como imagem no mapa (`registerMarkerIcons`). */
export const MAP_ICONS: Record<MapIconId, { label: string; Icon: MarkerIconComponent }> =
  { ...MARKER_ICONS, ...MAP_ONLY_ICONS };

/** Nome da imagem registrada no mapa (`map.addImage`). */
export const markerImageId = (id: MapIconId) => `wp-${id}`;

/** Ícone efetivo do marcador: o escolhido, ou 'bridge' para travessias OSM
 *  ainda sem escolha. `'none'` força o círculo colorido. */
export function waypointIcon(w: Pick<Waypoint, 'icon' | 'origin'>): MarkerIconId | undefined {
  if (w.icon === 'none') return undefined;
  if (w.icon && w.icon in MARKER_ICONS) return w.icon;
  return w.origin === 'bridge' ? 'bridge' : undefined;
}
