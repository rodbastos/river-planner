import { featureCollection, lineString, multiLineString } from '@turf/helpers';
import type { FeatureCollection } from 'geojson';
import type { Timestamp } from 'firebase/firestore';
import { hydro } from './hydro';
import { fetchSharedExpedition, type SharedExpedition } from './expeditions';
import type { LonLat } from '../types';

/**
 * Pacotes offline (IndexedDB `ygara-offline`): uma cópia por conta e
 * expedição, identificada por `${uid}:${expId}` e versionada pelo
 * `updatedAt` salvo. Guarda geometria completa, pontos, observações,
 * métricas, perfil e a hidrografia do corredor como GeoJSON — nada de
 * tokens, posição GPS ou estado de sessão.
 */

const DB_NAME = 'ygara-offline';
const STORE = 'packages';
const VERSION = 1;

export interface OfflinePackage {
  key: string;
  uid: string;
  expId: string;
  name: string;
  /** Epoch ms do `updatedAt` do documento na hora do download. */
  updatedAtMs: number | null;
  downloadedAt: number;
  /** Expedição desserializada (SharedExpedition sem flags de rede). */
  payload: SharedExpedition;
  /** Hidrografia do corredor da rota (BHO6) pronta para o mapa offline. */
  hydro: FeatureCollection;
}

export type DownloadState =
  | { status: 'none' }
  | { status: 'downloading' }
  | { status: 'ready'; pkg: OfflinePackage }
  | { status: 'update'; pkg: OfflinePackage }
  | { status: 'error'; message: string; pkg?: OfflinePackage };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB bloqueado.'));
  });
}

function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(db => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(req.result); };
    t.onerror = () => { db.close(); reject(t.error); };
    t.onabort = () => { db.close(); reject(t.error); };
  }));
}

export async function getPackage(uid: string, expId: string): Promise<OfflinePackage | null> {
  try {
    return (await tx<OfflinePackage | undefined>('readonly', s => s.get(`${uid}:${expId}`))) ?? null;
  } catch {
    return null;
  }
}

/** Pacotes da conta atual — nunca devolve cópias de outra conta. */
export async function listPackages(uid: string): Promise<OfflinePackage[]> {
  try {
    const all = await tx<OfflinePackage[]>('readonly', s => s.getAll());
    return all.filter(p => p?.uid === uid);
  } catch {
    return [];
  }
}

export async function removePackage(uid: string, expId: string): Promise<void> {
  await tx('readwrite', s => s.delete(`${uid}:${expId}`));
}

/** Margem lateral do corredor de download em km (~10% da extensão, mín. ~5 km). */
export function corridorMarginKm(coords: LonLat[]): number {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of coords) {
    if (x < w) w = x; if (x > e) e = x;
    if (y < s) s = y; if (y > n) n = y;
  }
  if (!Number.isFinite(w)) return 0;
  return Math.max(0.05, Math.max(e - w, n - s) * 0.1) * 111;
}

/** Margem do corredor de download: ~10% da extensão da rota, mín. ~5 km. */
function corridorBounds(coords: LonLat[]): [number, number, number, number] {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of coords) {
    if (x < w) w = x; if (x > e) e = x;
    if (y < s) s = y; if (y > n) n = y;
  }
  const pad = Math.max(0.05, Math.max(e - w, n - s) * 0.1);
  return [w - pad, s - pad, e + pad, n + pad];
}

/** Hidrografia do corredor via worker BHO6 existente (zoom 12 = células de 0,5°). */
async function corridorHydro(route: SharedExpedition['route']): Promise<FeatureCollection> {
  const bounds = corridorBounds(route.geometry.coordinates as LonLat[]);
  const { named, unnamed } = await hydro('view', { bounds, zoom: 12, labelsOnly: false });
  return featureCollection<import('geojson').Geometry>([
    ...named.map(({ line, name, rank }) => lineString(line, { name, rank })),
    ...unnamed.flatMap((lines, rank) => lines.length ? [multiLineString(lines, { rank })] : []),
  ]);
}

/**
 * Baixa a expedição fresca + a hidrografia do corredor e grava o pacote só
 * no final — uma atualização interrompida preserva a última versão válida.
 */
export async function downloadPackage(uid: string, expId: string,
  current?: SharedExpedition): Promise<OfflinePackage> {
  const exp = current ?? await fetchSharedExpedition(expId);
  if (!exp.route?.geometry?.coordinates?.length) {
    throw new Error('Expedição sem geometria — pacote inválido.');
  }
  const hydro = await corridorHydro(exp.route);
  const pkg: OfflinePackage = {
    key: `${uid}:${expId}`,
    uid,
    expId,
    name: exp.name,
    updatedAtMs: exp.updatedAtMs ?? exp.updatedAt?.toMillis() ?? null,
    downloadedAt: Date.now(),
    payload: exp,
    hydro,
  };
  // Validação mínima antes de marcar como pronto.
  if (!pkg.payload.name || pkg.hydro.features.length === 0) {
    throw new Error('Pacote incompleto — tente novamente com internet estável.');
  }
  await tx('readwrite', s => s.put(pkg));
  return pkg;
}

/** Compara a versão salva no pacote com o documento atual. */
export function packageState(pkg: OfflinePackage | null, exp?: { updatedAt?: Timestamp | null; updatedAtMs?: number | null } | null): DownloadState['status'] | 'none' | 'ready' | 'update' {
  if (!pkg) return 'none';
  const remote = exp?.updatedAtMs ?? exp?.updatedAt?.toMillis() ?? null;
  return remote != null && pkg.updatedAtMs != null && remote > pkg.updatedAtMs ? 'update' : 'ready';
}
