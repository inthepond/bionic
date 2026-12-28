import { SimEngine, loadEngineModule, compileModel, type SimConfig, type TickRecord } from './engine';
import type {
  FastForwardResult,
  TelemetryQuery,
  TelemetrySummary,
  WorkerRequest,
  WorkerResponse,
} from './protocol';

const TELEMETRY_CAP = 12000; // 4 simulated minutes at 50 Hz

let engine: SimEngine | null = null;
let lastConfig: SimConfig | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let telemetry: TickRecord[] = [];

function post(msg: WorkerResponse, transfer?: Transferable[]): void {
  (self as unknown as { postMessage(m: unknown, t?: Transferable[]): void }).postMessage(
    msg,
    transfer ?? [],
  );
}

function record(tick: TickRecord): void {
  telemetry.push(tick);
  if (telemetry.length > TELEMETRY_CAP) telemetry.splice(0, telemetry.length - TELEMETRY_CAP);
}

function postFrame(): void {
  if (!engine) return;
  const f = engine.frame();
  post(
    { type: 'frame', time: f.time, tick: f.tick, checksum: engine.checksum(), xpos: f.xpos, xmat: f.xmat },
    [f.xpos.buffer, f.xmat.buffer],
  );
}

function pause(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  post({ type: 'status', running: false });
}

function start(): void {
  if (!engine || timer !== null) return;
  // Pacing only decides WHEN ticks run, never WHAT they compute: sim time is
  // tick-count based, so slow machines lag real time but stay deterministic.
  timer = setInterval(() => {
    try {
      record(engine!.step());
      postFrame();
    } catch (e) {
      pause();
      post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }, engine.info.controlDt * 1000);
  post({ type: 'status', running: true });
}

async function init(config: SimConfig): Promise<void> {
  pause();
  engine?.dispose();
  engine = null;
  telemetry = [];
  engine = await SimEngine.create(config, (level, text) => post({ type: 'log', level, text }));
  post({ type: 'ready', info: engine.info, scene: engine.sceneMeta() });
  postFrame();
}

function summarize(): TelemetrySummary | null {
  if (telemetry.length === 0 || !engine) return null;
  const joints: TelemetrySummary['joints'] = {};
  for (const name of Object.keys(telemetry[0].joints)) {
    let min = Infinity;
    let max = -Infinity;
    for (const rec of telemetry) {
      const v = rec.joints[name];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    joints[name] = { min, max, final: telemetry[telemetry.length - 1].joints[name] };
  }
  const last = telemetry[telemetry.length - 1];
  const ctrlFinal: Record<string, number> = {};
  engine.info.actuators.forEach((a, i) => {
    ctrlFinal[a.name] = last.ctrl[i];
  });
  const effortPeak: Record<string, number> = {};
  engine.info.actuators.forEach((a, i) => {
    let peak = 0;
    for (const rec of telemetry) if (rec.effort[i] > peak) peak = rec.effort[i];
    effortPeak[a.name] = peak;
  });
  const bodies: TelemetrySummary['bodies'] = {};
  for (const name of Object.keys(telemetry[0].bodies)) {
    const first = telemetry[0].bodies[name];
    const final = last.bodies[name];
    let highest = -Infinity;
    let tiltMax = 0;
    for (const rec of telemetry) {
      const b = rec.bodies[name];
      if (b[2] > highest) highest = b[2];
      if (b[3] > tiltMax) tiltMax = b[3];
    }
    bodies[name] = {
      start: [first[0], first[1], first[2]],
      final: [final[0], final[1], final[2]],
      highest,
      tiltMax,
      tiltFinal: final[3],
    };
  }
  return {
    ticks: telemetry.length,
    duration: last.t + engine.info.controlDt - telemetry[0].t,
    joints,
    ctrlFinal,
    effortPeak,
    bodies,
    sensorsFinal: last.sensors,
  };
}

function fastForward(ticks: number, checksumEvery?: number): FastForwardResult {
  if (!engine) throw new Error('no simulation loaded');
  pause();
  let scriptError: string | undefined;
  let ran = 0;
  const checkpoints: { tick: number; checksum: string }[] = [];
  for (; ran < ticks; ran++) {
    try {
      record(engine.step());
    } catch (e) {
      scriptError = e instanceof Error ? e.message : String(e);
      break;
    }
    if (checksumEvery && engine.tick % checksumEvery === 0) {
      checkpoints.push({ tick: engine.tick, checksum: engine.checksum() });
    }
    // Stream a thinned frame stream so the viewport shows the fast run.
    if (ran % 10 === 0) postFrame();
  }
  postFrame();
  return {
    completed: scriptError === undefined,
    ticksRun: ran,
    simTime: engine.time,
    checksum: engine.checksum(),
    scriptError,
    summary: summarize(),
    checkpoints,
  };
}

function queryTelemetry(query: TelemetryQuery): { summary: TelemetrySummary | null; series?: Record<string, [number, number][]> } {
  const summary = summarize();
  if (!query.signals || query.signals.length === 0 || !engine) return { summary };

  const start = query.start_t ?? -Infinity;
  const end = query.end_t ?? Infinity;
  const maxPoints = Math.min(Math.max(query.max_points ?? 50, 2), 500);
  const window = telemetry.filter((r) => r.t >= start && r.t <= end);
  const stride = Math.max(1, Math.floor(window.length / maxPoints));

  const series: Record<string, [number, number][]> = {};
  for (const signal of query.signals.slice(0, 12)) {
    const points: [number, number][] = [];
    for (let i = 0; i < window.length; i += stride) {
      const rec = window[i];
      let v: number | undefined;
      if (signal.startsWith('ctrl:')) {
        const idx = engine.info.actuators.findIndex((a) => a.name === signal.slice(5));
        if (idx >= 0) v = rec.ctrl[idx];
      } else if (signal.startsWith('effort:')) {
        const idx = engine.info.actuators.findIndex((a) => a.name === signal.slice(7));
        if (idx >= 0) v = rec.force[idx];
      } else if (signal.startsWith('pos:')) {
        const m = /^pos:(.+)\.(x|y|z)$/.exec(signal);
        if (m && rec.bodies[m[1]]) v = rec.bodies[m[1]]['xyz'.indexOf(m[2])];
      } else if (signal in rec.joints) {
        v = rec.joints[signal];
      } else if (signal in rec.sensors) {
        const s = rec.sensors[signal];
        v = typeof s === 'number' ? s : s[0];
      }
      if (v !== undefined) points.push([Number(rec.t.toFixed(4)), Number(v.toFixed(6))]);
    }
    series[signal] = points;
  }
  return { summary, series };
}

async function validateModel(xml: string): Promise<{ valid: boolean; error?: string; counts?: Record<string, number> }> {
  const mj = await loadEngineModule();
  try {
    // Validate against the same assets the sim runs with, so mesh-referencing
    // MJCF edits compile exactly as they will at run time.
    const model = compileModel(mj, xml, lastConfig?.assets);
    const counts = { bodies: model.nbody, joints: model.njnt, geoms: model.ngeom, actuators: model.nu, sensors: model.nsensor };
    model.delete();
    return { valid: true, counts };
  } catch (e) {
    return { valid: false, error: e instanceof Error ? e.message : String(e) };
  }
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case 'init':
        lastConfig = msg.config;
        await init(msg.config);
        break;
      case 'start':
        start();
        break;
      case 'pause':
        pause();
        break;
      case 'reset':
        // Deterministic reset: rebuild engine and sandbox from the same config.
        if (lastConfig) await init(lastConfig);
        break;
      case 'fastForward':
        try {
          post({ type: 'rpcResult', id: msg.id, ok: true, data: fastForward(msg.ticks, msg.checksumEvery) });
        } catch (e) {
          post({ type: 'rpcResult', id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) });
        }
        break;
      case 'getTelemetry':
        post({ type: 'rpcResult', id: msg.id, ok: true, data: queryTelemetry(msg.query) });
        break;
      case 'validateModel':
        post({ type: 'rpcResult', id: msg.id, ok: true, data: await validateModel(msg.xml) });
        break;
    }
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
