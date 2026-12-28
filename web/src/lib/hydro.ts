import type { LonLat } from '../types';

export interface Candidate {
  code: number;
  area: number;
  name: string;
  point: LonLat;
  meters: number;
  position: number;
  line: LonLat[];
}

export interface HydroInfo {
  reaches: number;
  rivers: { name: string; km: number; upstream?: boolean }[];
  upstreamFromKm?: number;
  areas: [number, number];
}

export type Choice = [Candidate, Candidate];
export type Overlay = { named: { name: string; line: LonLat[]; rank: number }[]; unnamed: LonLat[][][] };
export type View = { bounds: [number, number, number, number]; zoom: number; labelsOnly: boolean };
export type Queries = {
  snap: { input: LonLat; output: Candidate[] };
  trace: { input: Choice; output: { coords: LonLat[]; info: HydroInfo } };
  view: { input: View; output: Overlay };
};
export type Task = { [K in keyof Queries]: { kind: K; input: Queries[K]['input'] } }[keyof Queries];

let worker: Worker | undefined;
let serial = 0;
const pending = new Map<number, { resolve: (result: never) => void; reject: (error: Error) => void }>();

export function hydro<K extends keyof Queries>(kind: K, input: Queries[K]['input']): Promise<Queries[K]['output']> {
  return new Promise((resolve, reject) => {
    if (!worker) {
      worker = new Worker(new URL('./hydro.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data: { id, result, error } }) => {
        const job = pending.get(id);
        pending.delete(id);
        if (error) job?.reject(new Error(error));
        else job?.resolve(result as never);
      };
      worker.onerror = () => {
        for (const job of pending.values()) job.reject(new Error('Não foi possível carregar a rede BHO6.'));
        pending.clear();
        worker?.terminate();
        worker = undefined;
      };
    }
    const id = ++serial;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, kind, input });
  });
}
