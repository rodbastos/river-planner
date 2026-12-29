import { unzipSync } from 'fflate';
import * as exifr from 'exifr';
import distance from '@turf/distance';
import { point as tpoint } from '@turf/helpers';
import {
  collection, deleteDoc, doc, getDocs, query, serverTimestamp, setDoc, where,
} from 'firebase/firestore';
import { deleteObject, getDownloadURL, ref as sref, uploadBytes } from 'firebase/storage';
import { db, storage } from './firebase';
import type { GeoPhoto, LonLat } from '../types';

// Fotos enviadas pelos usuários: públicas para todos os autenticados.
// Sem GPS no EXIF (ou formato sem suporte, ex. HEIC) nem sobe pro Storage.
const THUMB_PX = 480;
const MAX_ZIP_BYTES = 150 * 1024 * 1024;
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;

interface UserPhotoDoc {
  ownerId: string;
  ownerName?: string;
  name: string;
  lat: number;
  lng: number;
  takenAt?: string;
  /** Marcador ao qual a foto foi anexada (upload pelo detalhe do waypoint). */
  wpid?: string;
  thumb: string;
  url: string;
  path: string;
}

const basename = (p: string) => p.split('/').pop() ?? p;
const isJpeg = (name: string) =>
  /\.jpe?g$/i.test(name) && !basename(name).startsWith('.') &&
  !name.startsWith('__MACOSX/');

/** Lista as imagens do zip ou das fotos soltas selecionadas. */
async function unpack(files: File[]) {
  const items: { name: string; data: Uint8Array }[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      if (f.size > MAX_ZIP_BYTES) continue;
      const entries = unzipSync(new Uint8Array(await f.arrayBuffer()));
      for (const [path, data] of Object.entries(entries)) {
        if (data.length && isJpeg(path)) items.push({ name: basename(path), data });
      }
    } else if (isJpeg(f.name)) {
      items.push({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
    }
  }
  return items;
}

/** Miniatura JPEG respeitando a orientação EXIF (máx. THUMB_PX no lado maior). */
async function makeThumb(data: Uint8Array): Promise<Blob> {
  const blob = new Blob([data], { type: 'image/jpeg' });
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    bmp = await createImageBitmap(blob);
  }
  const s = Math.min(1, THUMB_PX / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * s));
  canvas.height = Math.max(1, Math.round(bmp.height * s));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((res, rej) =>
    canvas.toBlob(b => b ? res(b) : rej(new Error('toBlob falhou')), 'image/jpeg', 0.82));
}

export interface ImportResult { added: number; skipped: number; }

/** Importa um zip (ou fotos soltas): só sobem JPEGs com GPS no EXIF. */
export async function importUserPhotos(
  files: File[], user: { uid: string; name?: string },
  onProgress?: (done: number, total: number) => void,
): Promise<ImportResult> {
  if (!db || !storage) throw new Error('Firebase indisponível');
  const store = storage;
  const items = await unpack(files);
  let added = 0, skipped = 0;
  for (const [i, item] of items.entries()) {
    onProgress?.(i, items.length);
    try {
      if (item.data.length > MAX_PHOTO_BYTES) { skipped++; continue; }
      const meta = await exifr.parse(item.data).catch(() => undefined);
      const lat = meta?.latitude, lng = meta?.longitude;
      if (typeof lat !== 'number' || typeof lng !== 'number' ||
          !Number.isFinite(lat) || !Number.isFinite(lng)) { skipped++; continue; }
      const taken = meta?.DateTimeOriginal ?? meta?.CreateDate;
      const docRef = doc(collection(db, 'user_photos'));
      const base = `user-photos/${user.uid}/${docRef.id}`;
      const [thumb, snap] = await Promise.all([
        makeThumb(item.data)
          .then(b => uploadBytes(sref(store, `${base}_thumb.jpg`), b,
            { contentType: 'image/jpeg' })),
        uploadBytes(sref(store, `${base}.jpg`), item.data,
          { contentType: 'image/jpeg' }),
      ]);
      const [thumbUrl, url] = await Promise.all([
        getDownloadURL(thumb.ref), getDownloadURL(snap.ref)]);
      const data: UserPhotoDoc = {
        ownerId: user.uid,
        ownerName: user.name,
        name: item.name.replace(/\.[^.]+$/, ''),
        lat, lng,
        ...(taken instanceof Date && !Number.isNaN(+taken)
          ? { takenAt: taken.toISOString().slice(0, 10) } : {}),
        thumb: thumbUrl, url, path: base,
      };
      await setDoc(docRef, { ...data, createdAt: serverTimestamp() });
      added++;
    } catch { skipped++; }
  }
  onProgress?.(items.length, items.length);
  return { added, skipped };
}

/** Sobe uma foto JPEG georreferenciada pelo ponto do marcador (sem GPS no EXIF). */
export async function uploadUserPhotoAt(
  point: LonLat, name: string, file: File,
  user: { uid: string; name?: string }, wpid?: string,
): Promise<void> {
  if (!db || !storage) throw new Error('Firebase indisponível');
  const store = storage;
  // Storage só aceita image/jpeg — rejeita outros formatos de cara.
  if (!isJpeg(file.name) && file.type !== 'image/jpeg') throw new Error('Apenas fotos JPEG');
  if (file.size > MAX_PHOTO_BYTES) throw new Error('Foto acima de 20 MB');
  const data = new Uint8Array(await file.arrayBuffer());
  const meta = await exifr.parse(data).catch(() => undefined);
  const taken = meta?.DateTimeOriginal ?? meta?.CreateDate;
  const docRef = doc(collection(db, 'user_photos'));
  const base = `user-photos/${user.uid}/${docRef.id}`;
  const [thumb, snap] = await Promise.all([
    makeThumb(data)
      .then(b => uploadBytes(sref(store, `${base}_thumb.jpg`), b,
        { contentType: 'image/jpeg' })),
    uploadBytes(sref(store, `${base}.jpg`), data, { contentType: 'image/jpeg' }),
  ]);
  const [thumbUrl, url] = await Promise.all([
    getDownloadURL(thumb.ref), getDownloadURL(snap.ref)]);
  const docData: UserPhotoDoc = {
    ownerId: user.uid,
    ownerName: user.name,
    name: name || file.name.replace(/\.[^.]+$/, ''),
    lat: point[1],
    lng: point[0],
    ...(taken instanceof Date && !Number.isNaN(+taken)
      ? { takenAt: taken.toISOString().slice(0, 10) } : {}),
    ...(wpid ? { wpid } : {}),
    thumb: thumbUrl, url, path: base,
  };
  await setDoc(docRef, { ...docData, createdAt: serverTimestamp() });
}

// 1° de latitude ≈ 111,3 km; longitude escala por cos(lat).
const latPad = (m: number) => m / 111_320;
const lngPad = (m: number, lat: number) =>
  m / (111_320 * Math.max(0.01, Math.cos(lat * Math.PI / 180)));

/** Fotos públicas dos usuários dentro do raio do ponto de busca. */
export async function searchUserPhotos(center: LonLat, radiusM: number) {
  if (!db) return [] as GeoPhoto[];
  const q = query(collection(db, 'user_photos'),
    where('lat', '>=', center[1] - latPad(radiusM)),
    where('lat', '<=', center[1] + latPad(radiusM)));
  const snap = await getDocs(q);
  const from = tpoint(center);
  const lp = lngPad(radiusM, center[1]);
  return snap.docs.flatMap(d => {
    const p = d.data() as UserPhotoDoc;
    if (typeof p.lng !== 'number' || p.lng < center[0] - lp || p.lng > center[0] + lp)
      return [];
    const dist = distance(from, tpoint([p.lng, p.lat]), { units: 'meters' });
    if (dist > radiusM) return [];
    return [{
      id: `user:${d.id}`,
      source: 'user' as const,
      ownerId: p.ownerId,
      path: p.path,
      name: p.name || 'Foto de usuário',
      thumb: p.thumb, url: p.url, page: p.url,
      point: [p.lng, p.lat] as LonLat,
      dist,
      date: p.takenAt,
      artist: p.ownerName,
    }];
  }).sort((a, b) => a.dist - b.dist) as GeoPhoto[];
}

/** Apaga doc e arquivos de uma foto própria. */
export async function deleteUserPhoto(p: GeoPhoto) {
  if (!db || !storage || p.source !== 'user') return;
  const store = storage;
  const docId = p.id.slice(5);
  if (p.path) {
    await Promise.all([
      deleteObject(sref(store, `${p.path}.jpg`)).catch(() => {}),
      deleteObject(sref(store, `${p.path}_thumb.jpg`)).catch(() => {}),
    ]);
  }
  await deleteDoc(doc(db, 'user_photos', docId));
}
