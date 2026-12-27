import {
  collection, addDoc, getDocs, query, where, orderBy, serverTimestamp,
} from 'firebase/firestore';
import type { Feature, LineString } from 'geojson';
import { db } from './firebase';
import type { ElevationProfile, RouteMetrics } from '../types';

export interface ExpeditionDoc {
  id?: string;
  ownerId: string;
  name: string;
  createdAt?: unknown;
  route: Feature<LineString>;
  routeSource: string;
  putIn: [number, number] | null;
  takeOut: [number, number] | null;
  metrics: RouteMetrics | null;
  profile?: ElevationProfile | null;
}

export async function saveExpedition(ownerId: string, doc: Omit<ExpeditionDoc, 'id' | 'ownerId' | 'createdAt'>) {
  if (!db) throw new Error('Firestore não configurado.');
  return addDoc(collection(db, 'expeditions'), {
    ...doc,
    ownerId,
    createdAt: serverTimestamp(),
  });
}

export async function listExpeditions(ownerId: string): Promise<ExpeditionDoc[]> {
  if (!db) return [];
  const q = query(
    collection(db, 'expeditions'),
    where('ownerId', '==', ownerId),
    orderBy('createdAt', 'desc')
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as ExpeditionDoc) }));
}
