import type { Task } from './hydro';
import { snap, trace, view } from './network';

self.onmessage = async ({ data }: MessageEvent<Task & { id: number }>) => {
  try {
    const result = await (data.kind === 'snap' ? snap(data.input)
      : data.kind === 'trace' ? trace(data.input) : view(data.input));
    self.postMessage({ id: data.id, result });
  } catch (e) {
    self.postMessage({ id: data.id, error: e instanceof Error ? e.message : 'Falha ao consultar a BHO6.' });
  }
};
