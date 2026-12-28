import type { BuiltPart, DesignMeta } from './core/design/types';
import type { PartRequest, PartResponse } from './core/design/partWorker';

let worker: Worker | null = null;
let seq = 1;
const waiting = new Map<number, { resolve: (p: BuiltPart) => void; reject: (e: Error) => void }>();
const cache = new Map<string, Promise<BuiltPart>>();
const CACHE_LIMIT = 60;

function start(): Worker {
  const w = new Worker(new URL('./core/design/partWorker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (ev: MessageEvent<PartResponse>) => {
    const entry = waiting.get(ev.data.id);
    if (!entry) return;
    waiting.delete(ev.data.id);
    if (ev.data.ok) entry.resolve(ev.data.part);
    else entry.reject(new Error(ev.data.error));
  };
  w.onerror = (ev) => {
    for (const e of waiting.values()) e.reject(new Error(ev.message || 'the part builder stopped'));
    waiting.clear();
    worker?.terminate();
    worker = null;
  };
  return w;
}

/** Builds a part off the main thread. Equal inputs are built once. */
export function buildPartInWorker(meta: DesignMeta, script: string): Promise<BuiltPart> {
  const key = JSON.stringify([meta.material, meta.infill, meta.wall, Object.entries(meta.params).sort(), script]);
  const hit = cache.get(key);
  if (hit) return hit.then((p) => ({ ...p, id: meta.id }));
  worker ??= start();
  const id = seq++;
  const job = new Promise<BuiltPart>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker!.postMessage({ id, meta, script } satisfies PartRequest);
  });
  cache.set(key, job);
  job.catch(() => cache.delete(key));
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  return job;
}
