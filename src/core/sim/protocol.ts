import type { GeomMeta, SimConfig, SimInfo } from './engine';

export type WorkerRequest =
  | { type: 'init'; config: SimConfig }
  | { type: 'start' }
  | { type: 'pause' }
  | { type: 'reset' };

export type WorkerResponse =
  | { type: 'ready'; info: SimInfo; scene: GeomMeta[] }
  | { type: 'frame'; time: number; tick: number; checksum: string; xpos: Float64Array; xmat: Float64Array }
  | { type: 'status'; running: boolean }
  | { type: 'log'; level: 'log' | 'warn' | 'error'; text: string }
  | { type: 'error'; message: string };
