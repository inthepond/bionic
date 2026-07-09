import { create } from 'zustand';
import type { GeomMeta, SimInfo } from './core/sim/engine';
import type { WorkerRequest, WorkerResponse } from './core/sim/protocol';
import { openOpfsProject, isBinaryPath, type ProjectStore } from './core/fs/opfs';
import { robotById } from './core/project/robots';
import { TEMPLATE_FILES, parseProjectConfig, scriptLanguageFor } from './core/project/template';
import { MANIFEST_PATH, parseManifest, serializeManifest, withAssignment } from './core/project/manifest';
import { runAgentTurn, abortAgentTurn, type ChatItem } from './core/agent/agent';
import { buildReplay, REPLAY_CHECKSUM_EVERY, type ReplayArtifact } from './core/replay/replay';
import type { FastForwardResult } from './core/sim/protocol';

export type SimStatus = 'idle' | 'loading' | 'running' | 'paused' | 'error';

export interface LogEntry {
  level: 'log' | 'warn' | 'error' | 'system';
  text: string;
}

export interface Checkpoint {
  label: string;
  files: Record<string, string>;
  /** Sim moment at snapshot time; restore fast-forwards back to this tick. */
  tick: number;
  /** State hash at `tick`; restore verifies the rebuilt sim reproduces it. */
  checksum: string;
}

/**
 * High-rate frame data lives outside React state: the viewport reads this
 * mutable ref inside useFrame; the store only re-renders at a low rate.
 */
export const frameRef: {
  version: number;
  time: number;
  tick: number;
  checksum: string;
  xpos: Float64Array | null;
  xmat: Float64Array | null;
} = { version: 0, time: 0, tick: 0, checksum: '', xpos: null, xmat: null };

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
  // agent
  chat: ChatItem[];
  agentBusy: boolean;
  apiKey: string;
  model: string;
  checkpoints: Checkpoint[];
  boot(): Promise<void>;
  openFile(path: string): void;
  updateFile(path: string, content: string): void;
  run(): void;
  pause(): void;
  resume(): void;
  reset(): void;
  assignPart(componentKey: string, partId: string | null): Promise<void>;
  loadRobot(robotId: string): Promise<void>;
  setApiKey(key: string): void;
  setModel(model: string): void;
  sendChat(text: string): Promise<void>;
  stopAgent(): void;
  restoreCheckpoint(index: number): Promise<void>;
  exportReplay(): Promise<ReplayArtifact | null>;
}

let projectStore: ProjectStore | null = null;
/**
 * Binary derived assets (robot meshes). Module-level, not React state: they
 * are multi-MB buffers the UI never renders directly; the sim worker and
 * replay export read them from here.
 */
let projectAssets: Record<string, Uint8Array> = {};
let worker: Worker | null = null;
let bootPromise: Promise<void> | null = null; // single-flight: StrictMode mounts effects twice
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

let rpcSeq = 1;
const pendingRpcs = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let pendingInit: { resolve: (info: SimInfo) => void; reject: (e: Error) => void } | null = null;
let autoStartOnReady = true;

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
          pendingInit?.resolve(msg.info);
          pendingInit = null;
          if (autoStartOnReady) sendToWorker({ type: 'start' });
          break;
        case 'frame':
          frameRef.version++;
          frameRef.time = msg.time;
          frameRef.tick = msg.tick;
          frameRef.checksum = msg.checksum;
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
        case 'error': {
          const err = new Error(msg.message);
          pendingInit?.reject(err);
          pendingInit = null;
          set((s) => ({
            simStatus: 'error',
            simError: msg.message,
            logs: [...s.logs.slice(-199), { level: 'error', text: msg.message }],
          }));
          break;
        }
        case 'rpcResult': {
          const pending = pendingRpcs.get(msg.id);
          if (pending) {
            pendingRpcs.delete(msg.id);
            if (msg.ok) pending.resolve(msg.data);
            else pending.reject(new Error(msg.error ?? 'worker rpc failed'));
          }
          break;
        }
      }
    };
    return worker;
  }

  function initSim(autoStart: boolean): Promise<SimInfo> {
    const { files } = get();
    const config = parseProjectConfig(files['project.json']);
    set({ simStatus: 'loading', simError: null });
    ensureWorker();
    autoStartOnReady = autoStart;
    pendingInit?.reject(new Error('superseded by a newer sim init'));
    return new Promise<SimInfo>((resolve, reject) => {
      pendingInit = { resolve, reject };
      sendToWorker({
        type: 'init',
        config: {
          modelXml: files['robot.xml'] ?? '',
          script: files[config.script] ?? '',
          scriptLanguage: scriptLanguageFor(config.script),
          seed: config.seed,
          decimation: config.decimation,
          assets: projectAssets,
        },
      });
    });
  }

  // Omit does not distribute over unions; spell the distributive form out.
  type RpcRequest = Extract<WorkerRequest, { id: number }> extends infer U
    ? U extends { id: number }
      ? Omit<U, 'id'>
      : never
    : never;

  function rpc<T>(msg: RpcRequest): Promise<T> {
    ensureWorker();
    const id = rpcSeq++;
    return new Promise<T>((resolve, reject) => {
      pendingRpcs.set(id, { resolve: resolve as (v: unknown) => void, reject });
      sendToWorker({ ...msg, id } as WorkerRequest);
    });
  }

  async function persistFile(path: string, content: string): Promise<void> {
    set((s) => ({ files: { ...s.files, [path]: content } }));
    await projectStore?.write(path, content);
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
    chat: [],
    agentBusy: false,
    apiKey: localStorage.getItem('bionic.apiKey') ?? '',
    model: localStorage.getItem('bionic.model') ?? 'claude-opus-4-8',
    checkpoints: [],

    async boot() {
      if (!bootPromise) {
        bootPromise = (async () => {
          set({ bootStage: 'opening project store' });
          projectStore = await openOpfsProject();
          set({ bootStage: 'seeding template' });
          await projectStore.ensureSeeded(TEMPLATE_FILES);
          set({ bootStage: 'reading files' });
          const files: Record<string, string> = {};
          const assets: Record<string, Uint8Array> = {};
          for (const path of await projectStore.list()) {
            if (isBinaryPath(path)) assets[path] = await projectStore.readBinary(path);
            else files[path] = await projectStore.read(path);
          }
          projectAssets = assets;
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
      const config = parseProjectConfig(get().files['project.json']);
      set((s) => ({
        logs: [
          ...s.logs.slice(-199),
          { level: 'system', text: `run: seed=${config.seed} decimation=${config.decimation}` },
        ],
      }));
      void initSim(true).catch(() => {
        /* surfaced via simError */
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
      autoStartOnReady = true;
      sendToWorker({ type: 'reset' });
    },

    async assignPart(componentKey, partId) {
      const manifest = parseManifest(get().files[MANIFEST_PATH]);
      const next = withAssignment(manifest, componentKey, partId);
      await persistFile(MANIFEST_PATH, serializeManifest(next));
    },

    async loadRobot(robotId) {
      const robot = robotById(robotId);
      if (!robot || get().agentBusy) return;

      // A robot load is a project-level change; checkpoint it like a turn so
      // it is undoable from the same list.
      set((s) => ({
        checkpoints: [
          ...s.checkpoints.slice(-19),
          { label: `load ${robot.name}`, files: { ...s.files }, tick: frameRef.tick, checksum: frameRef.checksum },
        ],
        logs: [...s.logs.slice(-199), { level: 'system', text: `loading robot: ${robot.name} (${robot.license})` }],
      }));

      for (const [path, url] of Object.entries(robot.assetUrls)) {
        if (projectAssets[path]) continue; // meshes are immutable derived assets
        const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await projectStore?.writeBinary(path, bytes);
        projectAssets[path] = bytes;
      }
      await persistFile('robot.xml', robot.robotXml);
      await persistFile('main.control.js', robot.controlJs);
      await persistFile(
        MANIFEST_PATH,
        serializeManifest({ version: 1, assignments: robot.assignments }),
      );
      get().run();
    },

    setApiKey(key) {
      localStorage.setItem('bionic.apiKey', key);
      set({ apiKey: key });
    },

    setModel(model) {
      localStorage.setItem('bionic.model', model);
      set({ model });
    },

    async sendChat(text) {
      const { agentBusy, apiKey } = get();
      if (agentBusy || !text.trim() || !apiKey) return;

      // Checkpoint before the agent may mutate anything: files snapshot plus
      // the sim moment (tick + state hash) so restore can reproduce it.
      set((s) => ({
        checkpoints: [
          ...s.checkpoints.slice(-19),
          { label: text.slice(0, 48), files: { ...s.files }, tick: frameRef.tick, checksum: frameRef.checksum },
        ],
        chat: [...s.chat, { kind: 'user', text }],
        agentBusy: true,
      }));

      try {
        await runAgentTurn(text, {
          getState: () => {
            const s = get();
            return { files: s.files, info: s.info, apiKey: s.apiKey, model: s.model };
          },
          emit: (item) => set((s) => ({ chat: [...s.chat, item] })),
          updateLast: (patch) =>
            set((s) => {
              const chat = [...s.chat];
              const last = chat[chat.length - 1];
              if (last) chat[chat.length - 1] = { ...last, ...patch } as ChatItem;
              return { chat };
            }),
          writeFile: persistFile,
          initSim,
          rpc,
        });
      } finally {
        set({ agentBusy: false });
      }
    },

    stopAgent() {
      abortAgentTurn();
    },

    async exportReplay() {
      const { files } = get();
      const ticks = frameRef.tick;
      if (ticks < 1) {
        set((s) => ({
          logs: [...s.logs.slice(-199), { level: 'system', text: 'replay: nothing to export — run the sim first' }],
        }));
        return null;
      }
      const config = parseProjectConfig(files['project.json']);

      // Determinism makes export a re-run: rebuild from the same files and
      // fast-forward to the current tick, recording the hash trail.
      const info = await initSim(false);
      const result = await rpc<FastForwardResult>({
        type: 'fastForward',
        ticks,
        checksumEvery: REPLAY_CHECKSUM_EVERY,
      });
      if (!result.completed) {
        set((s) => ({
          logs: [...s.logs.slice(-199), { level: 'error', text: `replay export failed: ${result.scriptError}` }],
        }));
        return null;
      }

      let enginePins: Record<string, string> = {};
      try {
        const raw = JSON.parse(files['project.json'] ?? '{}') as { engine?: Record<string, string> };
        if (raw.engine && typeof raw.engine === 'object') enginePins = raw.engine;
      } catch {
        // informational only
      }

      const assetsB64: Record<string, string> = {};
      for (const [path, bytes] of Object.entries(projectAssets)) {
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        assetsB64[path] = btoa(bin);
      }

      const artifact = buildReplay({
        files,
        assets: assetsB64,
        name: config.name,
        seed: config.seed,
        decimation: config.decimation,
        engine: enginePins,
        ticks: result.ticksRun,
        controlDt: info.controlDt,
        finalTime: result.simTime,
        checksum: result.checksum,
        checkpoints: result.checkpoints,
        created: new Date().toISOString(),
      });

      const blob = new Blob([JSON.stringify(artifact, null, 2) + '\n'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${config.name}.replay.json`;
      a.click();
      URL.revokeObjectURL(url);

      set((s) => ({
        logs: [
          ...s.logs.slice(-199),
          { level: 'system', text: `replay exported: ${result.ticksRun} ticks, state ${result.checksum}` },
        ],
      }));
      return artifact;
    },

    async restoreCheckpoint(index) {
      const cp = get().checkpoints[index];
      if (!cp) return;
      for (const [path, content] of Object.entries(cp.files)) {
        await persistFile(path, content);
      }
      set((s) => ({
        checkpoints: s.checkpoints.slice(0, index),
        chat: [...s.chat, { kind: 'system', text: `restored checkpoint: "${cp.label}"` }],
      }));

      // Determinism makes the sim snapshot cheap: rebuild from the restored
      // files and fast-forward to the checkpoint's tick, then verify the
      // state hash reproduces the one recorded at snapshot time.
      try {
        await initSim(false);
        if (cp.tick > 0) {
          const result = await rpc<{ checksum: string; simTime: number }>({
            type: 'fastForward',
            ticks: cp.tick,
          });
          const verified = cp.checksum !== '' && result.checksum === cp.checksum;
          set((s) => ({
            chat: [
              ...s.chat,
              {
                kind: 'system',
                text: verified
                  ? `sim state restored to t=${result.simTime.toFixed(2)}s (checksum verified)`
                  : `sim state rebuilt to t=${result.simTime.toFixed(2)}s (checksum ${result.checksum} != recorded ${cp.checksum || 'n/a'})`,
              },
            ],
          }));
        }
      } catch {
        // surfaced via simError
      }
    },
  };
});
