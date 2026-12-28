import manifoldWasm from 'manifold-3d/manifold.wasm?url';
import { buildPart } from './build';
import type { BuiltPart, DesignMeta } from './types';

export interface PartRequest {
  id: number;
  meta: DesignMeta;
  script: string;
}
export type PartResponse = { id: number; ok: true; part: BuiltPart } | { id: number; ok: false; error: string };

/** Solid modelling off the main thread, so sliders and the viewport stay smooth. */
self.onmessage = async (ev: MessageEvent<PartRequest>) => {
  const { id, meta, script } = ev.data;
  let res: PartResponse;
  try {
    res = { id, ok: true, part: await buildPart(meta, script, new URL(manifoldWasm, self.location.href).href) };
  } catch (e) {
    res = { id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  (self as unknown as { postMessage(m: unknown): void }).postMessage(res);
};
