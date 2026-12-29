/**
 * The replay artifact: everything needed to reproduce a run bit-for-bit on
 * any machine (DESIGN.md determinism contract). A run is fully determined by
 * the project files + seed + decimation + tick count; the recorded chained
 * state hashes are the witness a verifier checks against.
 *
 * `created` and `engine` are informational metadata: verification depends
 * only on files, seed, decimation, ticks, and the recorded checksums.
 */

export interface ReplayCheckpoint {
  tick: number;
  /** Chained FNV-1a 64 digest over all state from tick 1 through `tick`. */
  checksum: string;
}

export interface ReplayArtifact {
  format: 'bionic-replay';
  version: 1;
  created: string;
  engine: Record<string, string>;
  project: { name: string; seed: number; decimation: number };
  /** Every file the run depends on (robot model, control script, config). */
  files: Record<string, string>;
  /** Binary mesh assets the model references, base64-encoded (optional). */
  assets?: Record<string, string>;
  run: {
    ticks: number;
    controlDt: number;
    finalTime: number;
    checksum: string;
    checkpoints: ReplayCheckpoint[];
  };
}

/** Files that participate in a run; part records and manifest do not. */
export const REPLAY_FILES = ['robot.xml', 'scene.xml', 'main.control.js', 'main.control.py', 'project.json'];

export const REPLAY_CHECKSUM_EVERY = 100;

export function buildReplay(input: {
  files: Record<string, string>;
  assets?: Record<string, string>;
  name: string;
  seed: number;
  decimation: number;
  engine: Record<string, string>;
  ticks: number;
  controlDt: number;
  finalTime: number;
  checksum: string;
  checkpoints: ReplayCheckpoint[];
  created: string;
}): ReplayArtifact {
  const files: Record<string, string> = {};
  for (const path of REPLAY_FILES) {
    if (input.files[path] !== undefined) files[path] = input.files[path];
  }
  return {
    format: 'bionic-replay',
    version: 1,
    created: input.created,
    engine: input.engine,
    project: { name: input.name, seed: input.seed, decimation: input.decimation },
    files,
    ...(input.assets && Object.keys(input.assets).length > 0 ? { assets: input.assets } : {}),
    run: {
      ticks: input.ticks,
      controlDt: input.controlDt,
      finalTime: input.finalTime,
      checksum: input.checksum,
      checkpoints: input.checkpoints,
    },
  };
}

export function parseReplay(json: string): ReplayArtifact {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('replay file is not valid JSON');
  }
  const artifact = raw as Partial<ReplayArtifact>;
  if (artifact.format !== 'bionic-replay') throw new Error('not a bionic-replay file');
  if (artifact.version !== 1) throw new Error(`unsupported replay version ${String(artifact.version)}`);
  if (!artifact.files || typeof artifact.files['robot.xml'] !== 'string') {
    throw new Error('replay file is missing robot.xml');
  }
  if (!artifact.run || !Number.isFinite(artifact.run.ticks) || artifact.run.ticks < 1) {
    throw new Error('replay file has no run to verify');
  }
  if (!artifact.project || !Number.isFinite(artifact.project.seed)) {
    throw new Error('replay file is missing project seed');
  }
  return artifact as ReplayArtifact;
}
