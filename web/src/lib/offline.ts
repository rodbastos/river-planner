import { featureCollection, lineString, multiLineString } from '@turf/helpers';
import type { FeatureCollection } from 'geojson';
import type { Timestamp } from 'firebase/firestore';
import { hydro } from './hydro';
import { esriTileUrl } from './basemaps';
import { thumbAt } from './commons';
import { fetchSharedExpedition, type SharedExpedition } from './expeditions';
import type { ElevationProfile, GeoPhoto, LonLat } from '../types';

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
  /** Quantos tiles de imagem do corredor foram gravados no cache (0 = sem imagem). */
  imagery?: number;
  /** Lista do painel de imagens no momento do download (thumbs no cache `ygara-photos`). */
  photos?: GeoPhoto[];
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

// --- Imagem de satélite do corredor ---------------------------------------

/** Cache do runtimeCaching do service worker — tiles pré-baixados são
 * servidos por ele quando o mapa pede a mesma URL offline. */
const IMAGERY_CACHE = 'ygara-basemap';
/** Margem lateral dos tiles de imagem: ~4 km de cada lado do traçado. */
const IMAGERY_MARGIN_KM = 4;
/** Teto de tiles por pacote — acima disso, perde o zoom mais detalhado. */
const IMAGERY_MAX_TILES = 900;
const IMAGERY_ZOOMS = [9, 10, 11, 12, 13];

function tileIndex(lng: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const x = Math.floor((lng + 180) / 360 * n);
  const latRad = lat * Math.PI / 180;
  const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
  return [x, y];
}

/** Pontos a cada `stepKm` — rotas com vértices esparsos não deixam buracos no corredor. */
function densify(coords: LonLat[], stepKm: number): LonLat[] {
  const out: LonLat[] = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i], b = coords[i + 1];
    out.push(a);
    const mid = (a[1] + b[1]) / 2 * Math.PI / 180;
    const dx = (b[0] - a[0]) * Math.cos(mid), dy = b[1] - a[1];
    const dKm = Math.hypot(dx, dy) * 111.32;
    const n = Math.floor(dKm / stepKm);
    for (let k = 1; k <= n; k++) {
      const t = k * stepKm / dKm;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  if (coords.length) out.push(coords[coords.length - 1]);
  return out;
}

/** Tiles (z/x/y) que cobrem o traçado com margem, apenas ao longo do corredor. */
function corridorTiles(coords: LonLat[], zooms: number[]): { z: number; x: number; y: number }[] {
  const out = new Map<string, { z: number; x: number; y: number }>();
  const lat0 = coords.reduce((s, c) => s + c[1], 0) / (coords.length || 1);
  // Ponto de amostragem a cada ~2 km — denso o suficiente para a menor faixa (z13).
  const pts = densify(coords, 2);
  for (const z of zooms) {
    const n = 2 ** z;
    const metersPerTile = 40075016.686 * Math.cos(lat0 * Math.PI / 180) / n;
    const r = Math.ceil(IMAGERY_MARGIN_KM * 1000 / metersPerTile);
    for (const [lng, lat] of pts) {
      const [cx, cy] = tileIndex(lng, lat, z);
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        out.set(`${z}/${y}/${x}`, { z, x, y });
      }
    }
  }
  return [...out.values()];
}

/** URLs Esri do corredor; perde zooms detalhados até caber no teto. */
function imageryUrls(route: SharedExpedition['route']): string[] {
  const coords = route.geometry.coordinates as LonLat[];
  for (let maxZ = IMAGERY_ZOOMS[IMAGERY_ZOOMS.length - 1]; ; maxZ--) {
    const zooms = IMAGERY_ZOOMS.filter(z => z <= maxZ);
    const tiles = corridorTiles(coords, zooms);
    if (tiles.length <= IMAGERY_MAX_TILES || maxZ === IMAGERY_ZOOMS[0]) {
      return tiles.map(t => esriTileUrl(t.z, t.y, t.x));
    }
  }
}

/** Pré-baixa URLs num cache do SW, 8 por vez; pula as já gravadas. */
async function prefetchUrls(cacheName: string, urls: string[], onProgress?: (done: number, total: number) => void): Promise<number> {
  if (!('caches' in window)) return 0;
  const cache = await caches.open(cacheName);
  let done = 0, stored = 0;
  const pull = async (url: string) => {
    try {
      if (await cache.match(url)) { stored++; return; }
      // Sem CORS o fetch rejeita — tenta no-cors e grava a resposta opaca,
      // que o SW serve normalmente para <img>.
      let res = await fetch(url).catch(() => null);
      if (!res) res = await fetch(url, { mode: 'no-cors' }).catch(() => null);
      if (res && (res.ok || res.type === 'opaque')) { await cache.put(url, res); stored++; }
    } catch { /* falhou — segue sem ela */ }
    onProgress?.(++done, urls.length);
  };
  for (let i = 0; i < urls.length; i += 8) {
    await Promise.all(urls.slice(i, i + 8).map(pull));
  }
  return stored;
}

// --- Fotos do painel de imagens -------------------------------------------

/** Cache do runtimeCaching do SW para thumbs/ampliadas das fontes de foto. */
const PHOTO_CACHE = 'ygara-photos';
/** Teto de fotos com imagem pré-baixada por pacote (thumb + ampliada cada). */
const PHOTO_MAX = 200;

/** Thumb (grade) + ampliada (lightbox, 1280 px no Commons) de cada foto. */
function photoUrls(photos: GeoPhoto[]): string[] {
  const urls = new Set<string>();
  for (const p of photos.slice(0, PHOTO_MAX)) {
    urls.add(p.thumb);
    urls.add(p.source === 'commons' ? thumbAt(p.thumb, 1280) : p.url);
  }
  return [...urls];
}

/**
 * Baixa a expedição fresca + a hidrografia e a imagem do corredor e grava o
 * pacote só no final — uma atualização interrompida preserva a última versão
 * válida. `profile` cobre o caso do documento salvo antes do cálculo terminar:
 * o perfil calculado na sessão entra no pacote sem regravar o servidor.
 */
export async function downloadPackage(uid: string, expId: string, opts: {
  current?: SharedExpedition;
  profile?: ElevationProfile | null;
  /** Lista do painel de imagens — vai para o pacote e tem as imagens pré-baixadas. */
  photos?: GeoPhoto[] | null;
  imagery?: boolean;
  onProgress?: (phase: 'hidrografia' | 'imagens' | 'fotos', done: number, total: number) => void;
} = {}): Promise<OfflinePackage> {
  const exp = opts.current ?? await fetchSharedExpedition(expId);
  if (!exp.route?.geometry?.coordinates?.length) {
    throw new Error('Rota sem geometria — pacote inválido.');
  }
  if (!exp.profile?.raw?.some(v => v != null) && opts.profile?.raw?.some(v => v != null)) {
    exp.profile = opts.profile;
  }
  opts.onProgress?.('hidrografia', 0, 1);
  const hydro = await corridorHydro(exp.route);
  let imagery = 0;
  if (opts.imagery !== false) {
    const urls = imageryUrls(exp.route);
    imagery = await prefetchUrls(IMAGERY_CACHE, urls, (d, t) => opts.onProgress?.('imagens', d, t));
  }
  if (opts.photos?.length) {
    await prefetchUrls(PHOTO_CACHE, photoUrls(opts.photos),
      (d, t) => opts.onProgress?.('fotos', d, t));
  }
  const pkg: OfflinePackage = {
    key: `${uid}:${expId}`,
    uid,
    expId,
    name: exp.name,
    updatedAtMs: exp.updatedAtMs ?? exp.updatedAt?.toMillis() ?? null,
    downloadedAt: Date.now(),
    payload: exp,
    hydro,
    imagery,
    photos: opts.photos?.length ? opts.photos : undefined,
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
