import {
  collection, addDoc, deleteDoc, doc, updateDoc, getDocs, query, where, serverTimestamp, type Timestamp,
} from 'firebase/firestore';
import type { Feature, LineString } from 'geojson';
import { db } from './firebase';
import type { ElevationProfile, RouteMetrics } from '../types';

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
  metrics: RouteMetrics | null;
  routeJson: string;
  profileJson?: string | null;
}

export interface Expedition extends Omit<ExpeditionDoc, 'routeJson' | 'profileJson'> {
  id: string;
  route: Feature<LineString>;
  profile: ElevationProfile | null;
}

export async function saveExpedition(
  ownerId: string,
  data: Pick<Expedition, 'name' | 'route' | 'routeSource' | 'putIn' | 'takeOut' | 'metrics' | 'profile'>,
  id?: string
) {
  if (!db) throw new Error('Firestore não configurado.');
  const { route, profile, ...fields } = data;
  const payload = {
    ...fields,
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

function readProfile(json: string): ElevationProfile {
  const { minima50m, useMinima50m, ...profile } = JSON.parse(json);
  return useMinima50m && minima50m ? { ...profile, radiusM: 50, minima: minima50m } : profile;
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
      profile: data.profileJson ? readProfile(data.profileJson) : null,
    };
  }).sort((a, b) => modified(b) - modified(a));
}

export async function deleteExpedition(id: string) {
  if (!db) throw new Error('Firestore não configurado.');
  await deleteDoc(doc(db, 'expeditions', id));
}
