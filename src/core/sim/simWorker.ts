import { SimEngine, type SimConfig } from './engine';
import type { WorkerRequest, WorkerResponse } from './protocol';

let engine: SimEngine | null = null;
let lastConfig: SimConfig | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function post(msg: WorkerResponse, transfer?: Transferable[]): void {
  (self as unknown as { postMessage(m: unknown, t?: Transferable[]): void }).postMessage(
    msg,
    transfer ?? [],
  );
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
      engine!.step();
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
  engine = await SimEngine.create(config, (level, text) => post({ type: 'log', level, text }));
  post({ type: 'ready', info: engine.info, scene: engine.sceneMeta() });
  postFrame();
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
    }
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
