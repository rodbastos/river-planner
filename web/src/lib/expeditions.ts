import {
  collection, addDoc, deleteDoc, doc, updateDoc, getDocs, query, where, serverTimestamp, type Timestamp,
} from 'firebase/firestore';
import type { Feature, LineString } from 'geojson';
import { db } from './firebase';
import type { ElevationProfile, RouteMetrics, Waypoint } from '../types';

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
  routeJson: string;
  profileJson?: string | null;
}

export interface Expedition extends Omit<ExpeditionDoc, 'routeJson' | 'profileJson'> {
  id: string;
  route: Feature<LineString>;
  profile: ElevationProfile | null;
  waypoints: Waypoint[];
}

export async function saveExpedition(
  ownerId: string,
  data: Pick<Expedition, 'name' | 'route' | 'routeSource' | 'putIn' | 'takeOut' | 'metrics' | 'profile' | 'waypoints'>,
  id?: string
) {
  if (!db) throw new Error('Firestore não configurado.');
  const { route, profile, ...fields } = data;
  const payload = {
    ...fields,
    // O Firestore rejeita `undefined` — remove chaves opcionais ausentes.
    waypoints: fields.waypoints.map(w =>
      Object.fromEntries(Object.entries(w).filter(([, v]) => v !== undefined)) as Waypoint),
    routeJson: JSON.stringify(route),
    profileJson: profile ? JSON.stringify(profile) : null,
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

export async function listExpeditions(ownerId: string): Promise<Expedition[]> {
  if (!db) return [];
  const q = query(
    collection(db, 'expeditions'),
    where('ownerId', '==', ownerId)
  );
  const snap = await getDocs(q);
  const modified = (item: Expedition) => (item.updatedAt ?? item.createdAt)?.toMillis() ?? 0;
  return snap.docs.map((d) => {
    const data = d.data() as ExpeditionDoc;
    return {
      ...data,
      id: d.id,
      route: JSON.parse(data.routeJson) as Feature<LineString>,
      profile: data.profileJson ? JSON.parse(data.profileJson) : null,
      waypoints: data.waypoints ?? [],
    };
  }).sort((a, b) => modified(b) - modified(a));
}

export async function deleteExpedition(id: string) {
  if (!db) throw new Error('Firestore não configurado.');
  await deleteDoc(doc(db, 'expeditions', id));
}
