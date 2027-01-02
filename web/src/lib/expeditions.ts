import {
  collection, addDoc, deleteDoc, doc, getDoc, updateDoc, getDocs, query, where,
  serverTimestamp, type Timestamp,
} from 'firebase/firestore';
import type { Feature, LineString } from 'geojson';
import { auth, db } from './firebase';
import type { ElevationProfile, RouteMetrics, Waypoint } from '../types';

/** Filtros do painel de imagens, salvos junto com a expedição. */
export interface ImageFilters {
  /** Pontos selecionados no filtro (vazio = todos). */
  points?: string[];
  /** Fontes selecionadas (vazio = todas). */
  sources?: string[];
  /** Raio do corredor de busca ao longo do traçado, em metros. */
  radius?: number;
}

/**
 * Firestore does not support nested arrays, so GeoJSON coordinates
 * and profile arrays are stored as JSON strings.
 */
export interface ExpeditionDoc {
  ownerId: string;
  name: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  routeSource: string;
  putIn: [number, number] | null;
  takeOut: [number, number] | null;
  waypoints?: Waypoint[];
  metrics: RouteMetrics | null;
  /** Filtros do módulo de imagens no momento do salvamento. */
  imageFilters?: ImageFilters | null;
  routeJson: string;
  profileJson?: string | null;
  /** `true` a partir do primeiro salvamento no beta: o link /e/{id} abre
   *  a expedição para qualquer visitante (leitura pela function pública). */
  linkAccess?: boolean;
}

export interface Expedition extends Omit<ExpeditionDoc, 'routeJson' | 'profileJson'> {
  id: string;
  route: Feature<LineString>;
  profile: ElevationProfile | null;
  waypoints: Waypoint[];
}

/** Desserialização comum: documento do Firestore ou resposta da function pública. */
export function deserializeExpedition(
  id: string,
  data: Omit<ExpeditionDoc, 'ownerId'> & { ownerId?: string },
): Expedition {
  return {
    ...(data as ExpeditionDoc),
    ownerId: data.ownerId ?? '',
    id,
    route: JSON.parse(data.routeJson) as Feature<LineString>,
    profile: data.profileJson ? JSON.parse(data.profileJson) : null,
    waypoints: data.waypoints ?? [],
  };
}

export async function saveExpedition(
  ownerId: string,
  data: Pick<Expedition, 'name' | 'route' | 'routeSource' | 'putIn' | 'takeOut' | 'metrics' | 'profile' | 'waypoints' | 'imageFilters'>,
  id?: string
) {
  if (!db) throw new Error('Firestore não configurado.');
  const { route, profile, ...fields } = data;
  // Um doc salvo sem perfil abre sem elevação e ninguém recalcula — o
  // profileJson é obrigatório.
  if (!profile?.raw?.some(v => v != null)) {
    throw new Error('Expedição sem perfil de elevação — calcule-o antes de salvar.');
  }
  const payload = {
    ...fields,
    // O Firestore rejeita `undefined` — remove chaves opcionais ausentes.
    imageFilters: fields.imageFilters ?? null,
    waypoints: fields.waypoints.map(w =>
      Object.fromEntries(Object.entries(w).filter(([, v]) => v !== undefined)) as Waypoint),
    routeJson: JSON.stringify(route),
    profileJson: profile ? JSON.stringify(profile) : null,
    // Toda expedição salva fica acessível pelo link /e/{id}.
    linkAccess: true,
    updatedAt: serverTimestamp(),
  };
  if (id) {
    await updateDoc(doc(db, 'expeditions', id), payload);
    return id;
  }
  const ref = await addDoc(collection(db, 'expeditions'), {
    ...payload, ownerId, createdAt: serverTimestamp(),
  });
  return ref.id;
}

/** Leitura direta do documento — só funciona para o dono (regras). */
export async function getExpedition(id: string): Promise<Expedition | null> {
  if (!db) return null;
  const snap = await getDoc(doc(db, 'expeditions', id));
  if (!snap.exists()) return null;
  return deserializeExpedition(snap.id, snap.data() as ExpeditionDoc);
}

export interface SharedExpedition extends Expedition {
  /** true quando a sessão atual é a do autor (sem expor o uid). */
  mine: boolean;
  /** Epoch ms da última versão salva — base da checagem "Atualização disponível". */
  updatedAtMs: number | null;
}

/**
 * Leitura pública pelo link /e/{id} via function `expedition_get`.
 * Envia o ID token quando houver sessão — só para a function saber se é o dono.
 */
export async function fetchSharedExpedition(id: string): Promise<SharedExpedition> {
  const base = import.meta.env.VITE_EXPEDITION_GET_URL as string | undefined;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  const emulator = import.meta.env.VITE_USE_EMULATOR === 'true';
  const url = base ?? (emulator
    ? `http://127.0.0.1:5001/${projectId}/us-central1/expedition_get`
    : `https://us-central1-${projectId}.cloudfunctions.net/expedition_get`);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const u = auth?.currentUser;
  if (u) headers.authorization = `Bearer ${await u.getIdToken()}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ id }) });
  if (res.status === 404) throw new Error('not-found');
  if (!res.ok) throw new Error('unavailable');
  const { expedition } = await res.json();
  const exp = deserializeExpedition(expedition.id, expedition) as SharedExpedition;
  exp.mine = expedition.mine === true;
  exp.updatedAtMs = typeof expedition.updatedAt === 'number' ? expedition.updatedAt : null;
  return exp;
}

/** Cria uma cópia independente na conta atual e devolve o novo id. */
export async function duplicateExpedition(
  ownerId: string,
  src: Pick<Expedition, 'name' | 'route' | 'routeSource' | 'putIn' | 'takeOut' | 'metrics' | 'profile' | 'waypoints' | 'imageFilters'>,
): Promise<string> {
  return saveExpedition(ownerId, {
    name: src.name,
    route: src.route,
    routeSource: src.routeSource,
    putIn: src.putIn,
    takeOut: src.takeOut,
    metrics: src.metrics,
    profile: src.profile,
    imageFilters: src.imageFilters ?? null,
    waypoints: src.waypoints.map(w => ({ ...w, id: crypto.randomUUID() })),
  });
}

export async function listExpeditions(ownerId: string): Promise<Expedition[]> {
  if (!db) return [];
  const q = query(
    collection(db, 'expeditions'),
    where('ownerId', '==', ownerId)
  );
  const snap = await getDocs(q);
  const modified = (item: Expedition) => (item.updatedAt ?? item.createdAt)?.toMillis() ?? 0;
  return snap.docs.map((d) =>
    deserializeExpedition(d.id, d.data() as ExpeditionDoc)
  ).sort((a, b) => modified(b) - modified(a));
}

export async function deleteExpedition(id: string) {
  if (!db) throw new Error('Firestore não configurado.');
  await deleteDoc(doc(db, 'expeditions', id));
}
