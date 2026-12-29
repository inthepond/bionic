import type { GeomMeta, SimConfig, SimInfo, StartState } from './engine';

export type { CompileResult } from './engine';

export interface TelemetryQuery {
  /** Joint names, "ctrl:<actuator>", "effort:<actuator>", "pos:<body>.x|y|z", or sensor names. */
  signals?: string[];
  start_t?: number;
  end_t?: number;
  max_points?: number;
}

export interface TelemetrySummary {
  ticks: number;
  duration: number;
  joints: Record<string, { min: number; max: number; final: number }>;
  ctrlFinal: Record<string, number>;
  sensorsFinal: Record<string, number | number[]>;
  /** Hardest 20 ms each actuator had, N.m (or N). */
  effortPeak: Record<string, number>;
  /** Free bodies (the robot, loose objects): metres, degrees from upright. */
  bodies: Record<
    string,
    { start: [number, number, number]; final: [number, number, number]; highest: number; tiltMax: number; tiltFinal: number }
  >;
}

export interface FastForwardResult {
  completed: boolean;
  ticksRun: number;
  simTime: number;
  checksum: string;
  scriptError?: string;
  summary: TelemetrySummary | null;
  /** Chained state hashes sampled every `checksumEvery` ticks, if requested. */
  checkpoints: { tick: number; checksum: string }[];
}

export type WorkerRequest =
  | { type: 'init'; config: SimConfig }
  | { type: 'start' }
  | { type: 'pause' }
  | { type: 'reset' }
  | { type: 'fastForward'; id: number; ticks: number; checksumEvery?: number }
  | { type: 'getTelemetry'; id: number; query: TelemetryQuery }
  | { type: 'compile'; id: number; modelXml: string; assets: Record<string, Uint8Array> };

export type WorkerResponse =
  | { type: 'ready'; info: SimInfo; scene: GeomMeta[]; start: StartState }
  | { type: 'frame'; time: number; tick: number; checksum: string; xpos: Float64Array; xmat: Float64Array }
  | { type: 'status'; running: boolean }
  | { type: 'log'; level: 'log' | 'warn' | 'error'; text: string }
  | { type: 'error'; message: string }
  | { type: 'rpcResult'; id: number; ok: boolean; data?: unknown; error?: string };
