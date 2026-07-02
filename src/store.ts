import { create } from 'zustand';
import type { GeomMeta, SimInfo } from './core/sim/engine';
import type { WorkerRequest, WorkerResponse } from './core/sim/protocol';
import { openOpfsProject, type ProjectStore } from './core/fs/opfs';
import { TEMPLATE_FILES, parseProjectConfig } from './core/project/template';

export type SimStatus = 'idle' | 'loading' | 'running' | 'paused' | 'error';

export interface LogEntry {
  level: 'log' | 'warn' | 'error' | 'system';
  text: string;
}

/**
 * High-rate frame data lives outside React state: the viewport reads this
 * mutable ref inside useFrame; the store only re-renders at a low rate.
 */
export const frameRef: {
  version: number;
  time: number;
  tick: number;
  xpos: Float64Array | null;
  xmat: Float64Array | null;
} = { version: 0, time: 0, tick: 0, xpos: null, xmat: null };

interface AppState {
  booted: boolean;
  bootError: string | null;
  bootStage: string;
  files: Record<string, string>;
  activeFile: string;
  simStatus: SimStatus;
  simError: string | null;
  info: SimInfo | null;
  scene: GeomMeta[] | null;
  time: number;
  tick: number;
  checksum: string;
  logs: LogEntry[];
  boot(): Promise<void>;
  openFile(path: string): void;
  updateFile(path: string, content: string): void;
  run(): void;
  pause(): void;
  resume(): void;
  reset(): void;
}

let projectStore: ProjectStore | null = null;
let worker: Worker | null = null;
let bootPromise: Promise<void> | null = null; // single-flight: StrictMode mounts effects twice
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

function sendToWorker(msg: WorkerRequest): void {
  worker?.postMessage(msg);
}

export const useAppStore = create<AppState>((set, get) => {
  function ensureWorker(): Worker {
    if (worker) return worker;
    worker = new Worker(new URL('./core/sim/simWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      switch (msg.type) {
        case 'ready':
          set({ info: msg.info, scene: msg.scene, simStatus: 'paused', simError: null });
          sendToWorker({ type: 'start' });
          break;
        case 'frame':
          frameRef.version++;
          frameRef.time = msg.time;
          frameRef.tick = msg.tick;
          frameRef.xpos = msg.xpos;
          frameRef.xmat = msg.xmat;
          // Throttle React updates to ~5 Hz; the viewport reads frameRef at 60.
          if (msg.tick % 10 === 0) {
            set({ time: msg.time, tick: msg.tick, checksum: msg.checksum });
          }
          break;
        case 'status':
          if (get().simStatus !== 'error') {
            set({ simStatus: msg.running ? 'running' : get().info ? 'paused' : 'idle' });
          }
          break;
        case 'log':
          set((s) => ({ logs: [...s.logs.slice(-199), { level: msg.level, text: msg.text }] }));
          break;
        case 'error':
          set((s) => ({
            simStatus: 'error',
            simError: msg.message,
            logs: [...s.logs.slice(-199), { level: 'error', text: msg.message }],
          }));
          break;
      }
    };
    return worker;
  }

  return {
    booted: false,
    bootError: null,
    bootStage: 'starting',
    files: {},
    activeFile: 'main.control.js',
    simStatus: 'idle',
    simError: null,
    info: null,
    scene: null,
    time: 0,
    tick: 0,
    checksum: '',
    logs: [],

    async boot() {
      if (!bootPromise) {
        bootPromise = (async () => {
          set({ bootStage: 'opening project store' });
          projectStore = await openOpfsProject();
          set({ bootStage: 'seeding template' });
          await projectStore.ensureSeeded(TEMPLATE_FILES);
          set({ bootStage: 'reading files' });
          const files: Record<string, string> = {};
          for (const path of await projectStore.list()) {
            files[path] = await projectStore.read(path);
          }
          set({ files, booted: true });
          get().run();
        })().catch((e: unknown) => {
          bootPromise = null;
          set({ bootError: e instanceof Error ? e.message : String(e) });
        });
      }
      await bootPromise;
    },

    openFile(path) {
      set({ activeFile: path });
    },

    updateFile(path, content) {
      set((s) => ({ files: { ...s.files, [path]: content } }));
      const pending = saveTimers.get(path);
      if (pending) clearTimeout(pending);
      saveTimers.set(
        path,
        setTimeout(() => {
          saveTimers.delete(path);
          void projectStore?.write(path, content);
        }, 400),
      );
    },

    run() {
      const { files } = get();
      const config = parseProjectConfig(files['project.json']);
      set({
        simStatus: 'loading',
        simError: null,
        logs: [
          ...get().logs.slice(-199),
          { level: 'system', text: `run: seed=${config.seed} decimation=${config.decimation}` },
        ],
      });
      ensureWorker();
      sendToWorker({
        type: 'init',
        config: {
          modelXml: files['robot.xml'] ?? '',
          script: files['main.control.js'] ?? '',
          seed: config.seed,
          decimation: config.decimation,
        },
      });
    },

    pause() {
      sendToWorker({ type: 'pause' });
    },

    resume() {
      if (get().simStatus === 'error') return;
      sendToWorker({ type: 'start' });
    },

    reset() {
      set({ simError: null, simStatus: 'loading' });
      sendToWorker({ type: 'reset' });
    },
  };
});
