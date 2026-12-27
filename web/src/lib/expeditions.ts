import {
  collection, addDoc, getDocs, query, where, orderBy, serverTimestamp,
} from 'firebase/firestore';
import type { Feature, LineString } from 'geojson';
import { db } from './firebase';
import type { ElevationProfile, RouteMetrics } from '../types';

/**
 * Firestore does not support nested arrays, so GeoJSON coordinates
 * and profile arrays are stored as JSON strings.
 */
export interface ExpeditionDoc {
  id?: string;
  ownerId: string;
  name: string;
  createdAt?: unknown;
  routeSource: string;
  putIn: [number, number] | null;
  takeOut: [number, number] | null;
  metrics: RouteMetrics | null;
  routeJson: string;
  profileJson?: string | null;
}

export interface Expedition extends Omit<ExpeditionDoc, 'routeJson' | 'profileJson'> {
  route: Feature<LineString>;
  profile: ElevationProfile | null;
}

export async function saveExpedition(
  ownerId: string,
  doc: {
    name: string;
    route: Feature<LineString>;
    routeSource: string;
    putIn: [number, number] | null;
    takeOut: [number, number] | null;
    metrics: RouteMetrics | null;
    profile?: ElevationProfile | null;
  }
) {
  if (!db) throw new Error('Firestore não configurado.');
  return addDoc(collection(db, 'expeditions'), {
    name: doc.name,
    routeSource: doc.routeSource,
    putIn: doc.putIn,
    takeOut: doc.takeOut,
    metrics: doc.metrics,
    routeJson: JSON.stringify(doc.route),
    profileJson: doc.profile ? JSON.stringify(doc.profile) : null,
    ownerId,
    createdAt: serverTimestamp(),
  });
}

export async function listExpeditions(ownerId: string): Promise<Expedition[]> {
  if (!db) return [];
  const q = query(
    collection(db, 'expeditions'),
    where('ownerId', '==', ownerId),
    orderBy('createdAt', 'desc')
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => {
    const data = d.data() as ExpeditionDoc;
    return {
      ...data,
      id: d.id,
      route: JSON.parse(data.routeJson) as Feature<LineString>,
      profile: data.profileJson ? (JSON.parse(data.profileJson) as ElevationProfile) : null,
    };
  });
}
