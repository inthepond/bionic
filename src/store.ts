import { create } from 'zustand';
import type { GeomMeta, SimInfo } from './core/sim/engine';
import type { CompileResult, FastForwardResult, TelemetryQuery, TelemetrySummary, WorkerRequest, WorkerResponse } from './core/sim/protocol';
import { isBinaryPath, type ProjectStore } from './core/fs/opfs';
import { openProjectStore, prefs, type StoreKind } from './core/fs/stores';
import { robotById } from './core/project/robots';
import { TEMPLATE_FILES, parseProjectConfig, patchProjectConfig, scriptLanguageFor } from './core/project/template';
import { MANIFEST_PATH, parseManifest, serializeManifest, type SlotStatus } from './core/project/manifest';
import {
  choosePart as chooseOp, createLoosePart, createRobot as createOp, deleteDesign as deleteOp, editEnvironment as sceneOp, makePartFor, saveDesign as saveOp, setStatus as statusOp,
  slotsOf, useDesign as useDesignOp, type ProjectHost,
} from './core/project/ops';
import { clashesIn, modelSource, SCENE_PATH, type SceneEdit } from './core/project/scene';
import { runAgentTurn, abortAgentTurn, resetConversation, type AgentHost, type ChatItem } from './core/agent/agent';
import { familyIn, runGuideTurn } from './core/agent/guide';
import { hostClaude, resetHostConversation, runHostTurn } from './core/agent/claudeHost';
import { resetChatgptConversation, runChatgptTurn } from './core/agent/chatgpt';
import { chatgptModels, connectLocalHost, type LocalStatus, type RemoteCall } from './core/agent/localHost';
import { changesProject, runRemoteTool } from './core/agent/remote';
import { buildReplay, parseReplay, REPLAY_CHECKSUM_EVERY, type ReplayArtifact } from './core/replay/replay';
import { runChecks, type Check } from './core/bom/checks';
import { designIds, designMetaPath, designScriptPath, parseDesignMeta, type BuiltPart, type DesignMeta, type PartFacts } from './core/design/types';
import { buildPack, type MadePart } from './core/pack/pack';
import { saveFile } from './core/pack/save';
import { textBytes, unzipStore, zipStore } from './core/pack/zip';
import { normalizeSpec, type RobotSpec } from './core/robots/generate';
import { mergedCatalog } from './catalog';
import { buildPartInWorker } from './partClient';

export type SimStatus = 'idle' | 'loading' | 'running' | 'paused' | 'error';
export type View = 'build' | 'code';
export type MobileTab = 'robot' | 'parts' | 'agent' | 'code';
/** Who answers in the chat: the built-in guide, the visitor's own Claude, or an API key. */
/** guide: built in. claude: the visitor's plan on a claude.ai page. chatgpt: their plan through the local host. key: an API key. */
export type AgentMode = 'guide' | 'claude' | 'chatgpt' | 'key';

export interface LogEntry {
  level: 'log' | 'warn' | 'error' | 'system';
  text: string;
}

export interface Checkpoint {
  label: string;
  files: Record<string, string>;
  /** Derived meshes at snapshot time (shared references, not copies). */
  assets: Record<string, Uint8Array>;
  /** Sim moment at snapshot time; restore fast-forwards back to this tick. */
  tick: number;
  /** State hash at `tick`; restore verifies the rebuilt sim reproduces it. */
  checksum: string;
  at: number;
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
  /** Where everything stood before the first step. */
  start: Float64Array | null;
} = { version: 0, time: 0, tick: 0, checksum: '', xpos: null, xmat: null, start: null };

interface AppState {
  booted: boolean;
  bootError: string | null;
  bootStage: string;
  storeKind: StoreKind;
  /** False until the visitor picks or describes a robot. */
  started: boolean;
  view: View;
  mobileTab: MobileTab;
  /** A slot key, or "design:<id>" for a part on its own. */
  selected: string | null;
  notice: string | null;
  files: Record<string, string>;
  activeFile: string;
  simStatus: SimStatus;
  simError: string | null;
  info: SimInfo | null;
  scene: GeomMeta[] | null;
  /** Things around the robot that start inside it or each other, in words. */
  clashes: string[];
  /** The panel for setting up what stands around the robot is open. */
  arranging: boolean;
  /** Name of the thing being moved or resized there. */
  picked: string | null;
  time: number;
  tick: number;
  checksum: string;
  summary: TelemetrySummary | null;
  logs: LogEntry[];
  // made parts
  built: Record<string, BuiltPart>;
  buildErrors: Record<string, string>;
  working: string | null;
  // agent
  chat: ChatItem[];
  agentBusy: boolean;
  agentMode: AgentMode;
  claudeAvailable: boolean;
  /** Set when Bionic runs on this computer (host/server.mjs), null on a website. */
  local: LocalStatus | null;
  chatgptModels: { id: string; name: string }[];
  chatgptModel: string;
  /** Name of the AI app working in this window right now. */
  remote: string | null;
  apiKey: string;
  model: string;
  checkpoints: Checkpoint[];
  boot(): Promise<void>;
  setStarted(started: boolean): void;
  setView(view: View): void;
  setMobileTab(tab: MobileTab): void;
  select(key: string | null): void;
  openFile(path: string): void;
  updateFile(path: string, content: string): void;
  run(): void;
  pause(): void;
  resume(): void;
  reset(): void;
  // robot and parts
  createRobot(spec: RobotSpec): Promise<void>;
  loadRobot(robotId: string): Promise<void>;
  assignPart(componentKey: string, partId: string | null, alsoSame?: boolean): Promise<void>;
  setSourcing(slotKey: string, status: SlotStatus | null, alsoSame?: boolean): Promise<void>;
  makePart(slotKey: string): Promise<void>;
  newLoosePart(templateId: string): Promise<void>;
  saveDesign(meta: DesignMeta, script: string): Promise<void>;
  fitDesign(slotKey: string, designId: string): Promise<void>;
  removeDesign(id: string): Promise<void>;
  setBed(bed: [number, number, number]): Promise<void>;
  // what stands around the robot
  arrange(open: boolean): void;
  pick(name: string | null): void;
  editEnvironment(label: string, edit: SceneEdit): Promise<boolean>;
  undo(): Promise<void>;
  // agent
  setAgentMode(mode: AgentMode): void;
  setApiKey(key: string): void;
  setModel(model: string): void;
  setChatgptModel(model: string): void;
  loadChatgptModels(): Promise<void>;
  sendChat(text: string): Promise<void>;
  stopAgent(): void;
  clearChat(): void;
  restoreCheckpoint(index: number): Promise<void>;
  // files in and out
  exportReplay(): Promise<ReplayArtifact | null>;
  exportPack(): Promise<void>;
  exportProject(): Promise<void>;
  openFromDisk(file: File): Promise<void>;
  /** State hash after `ticks` from a clean start (used by the determinism tests). */
  hashAfter(ticks: number): Promise<string>;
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
/** Typed but not on disk yet. File writes can't finish while a page closes, so a copy is left in localStorage for the next visit. */
const unsaved = new Map<string, string>();
addEventListener('pagehide', () => {
  if (unsaved.size > 0) prefs.set('unsaved', JSON.stringify([...unsaved]));
});
/** Something newer is about to be written to this file. */
function dropEdit(path: string): void {
  clearTimeout(saveTimers.get(path));
  saveTimers.delete(path);
  unsaved.delete(path);
}
async function saveEdit(path: string): Promise<void> {
  const content = unsaved.get(path);
  if (content === undefined) return;
  await projectStore?.write(path, content);
  if (unsaved.get(path) === content) unsaved.delete(path);
  if (unsaved.size === 0) prefs.set('unsaved', null);
}

let rpcSeq = 1;
const pendingRpcs = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let pendingInit: { resolve: (info: SimInfo) => void; reject: (e: Error) => void } | null = null;
let autoStartOnReady = true;
let turnAbort: AbortController | null = null;

function sendToWorker(msg: WorkerRequest): void {
  worker?.postMessage(msg);
}

/** The viewport registers how to take its picture. */
export const viewRef: { capture: (() => string | null) | null } = { capture: null };

async function captureRobot(): Promise<string | null> {
  // The view may be coming back from behind a part; give it a moment to be laid out.
  for (let i = 0; i < 20; i++) {
    const shot = viewRef.capture?.();
    if (shot) return shot;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

export function projectAsset(path: string): Uint8Array | undefined {
  return projectAssets[path];
}

const storedKey = prefs.get('apiKey') ?? '';

export const useAppStore = create<AppState>((set, get) => {
  const log = (level: LogEntry['level'], text: string) =>
    set((s) => ({ logs: [...s.logs.slice(-199), { level, text }] }));
  const say = (text: string) => set({ notice: text });
  const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

  function ensureWorker(): Worker {
    if (worker) return worker;
    worker = new Worker(new URL('./core/sim/simWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      switch (msg.type) {
        case 'ready':
          // Poses of the old robot must not be read as poses of the new one.
          frameRef.xpos = null;
          frameRef.xmat = null;
          frameRef.start = null;
          frameRef.time = 0;
          frameRef.tick = 0;
          set({ info: msg.info, scene: msg.scene, clashes: clashesIn(msg.start.overlaps, get().files[SCENE_PATH]), simStatus: 'paused', simError: null, summary: tested?.what === testSource(get().files) ? tested.summary : null });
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
          if (msg.tick === 0) frameRef.start = msg.xpos;
          // Throttle React updates to ~5 Hz; the viewport reads frameRef at 60.
          if (msg.tick % 10 === 0) {
            set({ time: msg.time, tick: msg.tick, checksum: msg.checksum });
          }
          // The checks need how hard the motors have worked so far.
          if (msg.tick > 0 && msg.tick % 150 === 0) void refreshSummary();
          break;
        case 'status':
          if (get().simStatus !== 'error') {
            set({ simStatus: msg.running ? 'running' : get().info ? 'paused' : 'idle' });
          }
          break;
        case 'log':
          log(msg.level, msg.text);
          break;
        case 'error': {
          const err = new Error(msg.message);
          pendingInit?.reject(err);
          pendingInit = null;
          set({ simStatus: 'error', simError: msg.message });
          log('error', msg.message);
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

  /** The longest run so far of exactly this robot and script. */
  let tested: { what: string; summary: TelemetrySummary } | null = null;
  const testSource = (files: Record<string, string>): string => `${files['robot.xml']}\u0000${files[SCENE_PATH] ?? ''}\u0000${files[parseProjectConfig(files['project.json']).script]}`;

  async function refreshSummary(): Promise<void> {
    try {
      const { summary } = await rpc<{ summary: TelemetrySummary | null }>({ type: 'getTelemetry', query: {} as TelemetryQuery });
      if (!summary) return;
      // Restarting the same robot shouldn't unsay what a longer run of it showed.
      const what = testSource(get().files);
      if (tested?.what === what && tested.summary.duration > summary.duration) return;
      tested = { what, summary };
      set({ summary });
    } catch {
      // the sim was rebuilt in between
    }
  }

  /** What the simulation was last loaded from, to notice when the files have moved on. */
  let loaded = '';
  const simSource = (files: Record<string, string>): string => {
    const { script } = parseProjectConfig(files['project.json']);
    return [files['robot.xml'], files[SCENE_PATH], files[script], files['project.json']].join('\u0000');
  };
  /** Leaves the robot on screen moving, and up to date with its files. */
  function settle(): void {
    if (get().scene === null || get().simStatus !== 'running' || loaded !== simSource(get().files)) get().run();
  }

  function initSim(autoStart: boolean): Promise<SimInfo> {
    const { files } = get();
    loaded = simSource(files);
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
          ...modelSource(files, projectAssets),
          script: files[config.script] ?? '',
          scriptLanguage: scriptLanguageFor(config.script),
          seed: config.seed,
          decimation: config.decimation,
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

  const compile = (files: Record<string, string>): Promise<CompileResult> => rpc({ type: 'compile', ...modelSource(files, projectAssets) });

  async function persistFile(path: string, content: string): Promise<void> {
    dropEdit(path);
    set((s) => ({ files: { ...s.files, [path]: content } }));
    await projectStore?.write(path, content);
  }

  /** Text and meshes change together, in memory first so nothing reads a half-written robot. */
  async function writeProject(files: Record<string, string | null>, assets: Record<string, Uint8Array | null> = {}): Promise<void> {
    const nextFiles = { ...get().files };
    for (const [path, content] of Object.entries(files)) {
      dropEdit(path);
      if (content === null) delete nextFiles[path];
      else nextFiles[path] = content;
    }
    const nextAssets = { ...projectAssets };
    for (const [path, bytes] of Object.entries(assets)) {
      if (bytes === null) delete nextAssets[path];
      else nextAssets[path] = bytes;
    }
    const had = projectAssets;
    projectAssets = nextAssets;
    // A different robot: stop showing the old one beside the new one's parts.
    const shape = (xml = '') => (xml.match(/<body[^>]*\bname="[^"]*"/g) ?? []).join();
    const swapped = shape(nextFiles['robot.xml']) !== shape(get().files['robot.xml']);
    set((s) => ({
      ...(swapped ? { scene: null, summary: null, info: null } : {}),
      files: nextFiles,
      activeFile: nextFiles[s.activeFile] === undefined ? 'main.control.js' : s.activeFile,
    }));
    if (swapped && !get().started) get().setStarted(true);
    for (const [path, content] of Object.entries(files)) {
      if (content === null) await projectStore?.remove(path).catch(() => {});
      else await projectStore?.write(path, content);
    }
    for (const [path, bytes] of Object.entries(assets)) {
      if (bytes === null) await (had[path] ? projectStore?.remove(path).catch(() => {}) : undefined);
      else await projectStore?.writeBinary(path, bytes);
    }
  }

  async function build(meta: DesignMeta, script: string): Promise<BuiltPart> {
    const part = await buildPartInWorker(meta, script);
    set((s) => {
      const buildErrors = { ...s.buildErrors };
      delete buildErrors[meta.id];
      return { built: { ...s.built, [meta.id]: part }, buildErrors };
    });
    return part;
  }

  const host: ProjectHost = {
    files: () => get().files,
    parts: () => mergedCatalog(get().files),
    build,
    write: writeProject,
  };

  /** Brings the built parts in line with the design files (after boot, undo or opening a file). */
  async function rebuildDesigns(): Promise<void> {
    const { files } = get();
    const ids = designIds(files);
    set((s) => ({ built: Object.fromEntries(Object.entries(s.built).filter(([id]) => ids.includes(id))) }));
    await Promise.all(
      ids.map(async (id) => {
        const meta = parseDesignMeta(files[designMetaPath(id)], id);
        if (!meta) return;
        try {
          await build(meta, files[designScriptPath(id)]);
        } catch (e) {
          set((s) => ({ buildErrors: { ...s.buildErrors, [id]: errorText(e) } }));
        }
      }),
    );
  }

  /** Snapshot before a change. Repeats of the same label (a slider being dragged) count as one. */
  function checkpoint(label: string, merge = false): void {
    set((s) => {
      const last = s.checkpoints[s.checkpoints.length - 1];
      if (merge && last && last.label === label && Date.now() - last.at < 30_000) return s;
      return {
        checkpoints: [
          ...s.checkpoints.slice(-19),
          {
            label, files: { ...s.files }, assets: { ...projectAssets }, tick: frameRef.tick, checksum: frameRef.checksum, at: Date.now(),
          },
        ],
      };
    });
  }

  async function restoreFiles(cp: Checkpoint): Promise<void> {
    const now = get().files;
    const files: Record<string, string | null> = {};
    for (const path of Object.keys(now)) if (cp.files[path] === undefined) files[path] = null;
    for (const [path, content] of Object.entries(cp.files)) if (now[path] !== content) files[path] = content;
    const assets: Record<string, Uint8Array | null> = {};
    for (const path of Object.keys(projectAssets)) if (!cp.assets[path]) assets[path] = null;
    for (const [path, bytes] of Object.entries(cp.assets)) if (projectAssets[path] !== bytes) assets[path] = bytes;
    await writeProject(files, assets);
    void rebuildDesigns();
  }

  /** Runs one change to the robot: snapshot, do it, restart the sim, report failure in plain words. */
  async function change(label: string, fn: () => Promise<unknown>, opts: { merge?: boolean; quiet?: boolean; keepSelection?: boolean } = {}): Promise<boolean> {
    if (get().agentBusy) {
      say('Wait for the current request to finish first.');
      return false;
    }
    checkpoint(label, opts.merge);
    if (!opts.quiet) set({ working: label });
    try {
      await fn();
      get().run();
      return true;
    } catch (e) {
      say(errorText(e));
      return false;
    } finally {
      if (!opts.quiet) set({ working: null });
    }
  }

  function agentHost(): AgentHost {
    return {
      project: host,
      runChecks: async () => {
        await refreshSummary();
        return currentChecks(get());
      },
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
      compile,
    };
  }

  function onLocalStatus(local: LocalStatus | null): void {
    const before = get().local;
    set({ local });
    const plan = Boolean(local?.chatgpt.plan);
    if (plan && !before?.chatgpt.plan) {
      // Signing in is a clear choice; so is having used it last time.
      if (before || prefs.get('agentMode') === 'chatgpt') get().setAgentMode('chatgpt');
      void get().loadChatgptModels().catch(() => {});
    }
    if (local && !plan && get().agentMode === 'chatgpt') set({ agentMode: 'guide' });
  }

  /** Two quick presses on a shape are two shapes: each edit starts from what the last one left. */
  let sceneQueue: Promise<unknown> = Promise.resolve();

  // --- another AI app (Claude, Codex) working in this window ----------------
  let remoteQueue: Promise<unknown> = Promise.resolve();
  let remoteAt = 0;
  let remoteSaved = false;
  let remoteDone: ReturnType<typeof setTimeout> | undefined;

  function onRemoteCall(call: RemoteCall): Promise<unknown> {
    // Apps may send several calls at once; the robot can only change one step at a time.
    const next = remoteQueue.then(() => remoteCall(call));
    remoteQueue = next.catch(() => {});
    return next;
  }

  async function remoteCall(call: RemoteCall): Promise<unknown> {
    if (get().agentBusy) throw new Error('Bionic is busy with a request typed into its own window. Try again when it is done.');
    clearTimeout(remoteDone);
    if (Date.now() - remoteAt > 60_000) {
      remoteSaved = false;
      set((s) => ({ chat: [...s.chat, { kind: 'system', text: `${call.from} is working in this window.` }] }));
    }
    if (changesProject(call.tool) && !remoteSaved) {
      checkpoint(`${call.from}'s changes`);
      remoteSaved = true;
    }
    get().setStarted(true);
    set({ agentBusy: true, remote: call.from, ...(changesProject(call.tool) || call.tool === 'look_at_robot' ? { selected: null } : {}) });
    try {
      return await runRemoteTool(call, agentHost(), captureRobot);
    } finally {
      remoteAt = Date.now();
      set({ agentBusy: false });
      // Keep the robot moving while the app thinks about its next step.
      remoteDone = setTimeout(() => {
        if (!get().agentBusy) settle();
        remoteDone = setTimeout(() => set({ remote: null }), 5000);
      }, 400);
    }
  }

  return {
    booted: false,
    bootError: null,
    bootStage: 'starting',
    storeKind: 'opfs',
    started: prefs.get('started') === 'yes',
    view: prefs.get('view') === 'code' ? 'code' : 'build',
    mobileTab: 'robot',
    selected: null,
    notice: null,
    files: {},
    activeFile: 'main.control.js',
    simStatus: 'idle',
    simError: null,
    info: null,
    scene: null,
    clashes: [],
    arranging: false,
    picked: null,
    time: 0,
    tick: 0,
    checksum: '',
    summary: null,
    logs: [],
    built: {},
    buildErrors: {},
    working: null,
    chat: [],
    agentBusy: false,
    agentMode: storedKey ? 'key' : 'guide',
    claudeAvailable: false,
    local: null,
    chatgptModels: [],
    chatgptModel: prefs.get('chatgptModel') ?? '',
    remote: null,
    apiKey: storedKey,
    model: prefs.get('model') ?? 'claude-opus-4-8',
    checkpoints: [],

    async boot() {
      if (!bootPromise) {
        bootPromise = (async () => {
          set({ bootStage: 'opening your project' });
          const opened = await openProjectStore();
          projectStore = opened.store;
          set({ storeKind: opened.kind });
          await projectStore.ensureSeeded(TEMPLATE_FILES);
          for (const [path, content] of JSON.parse(prefs.get('unsaved') ?? '[]') as [string, string][]) await projectStore.write(path, content);
          prefs.set('unsaved', null);
          const files: Record<string, string> = {};
          const assets: Record<string, Uint8Array> = {};
          for (const path of await projectStore.list()) {
            if (isBinaryPath(path)) assets[path] = await projectStore.readBinary(path);
            else files[path] = await projectStore.read(path);
          }
          projectAssets = assets;
          set({ files, booted: true });
          get().run();
          void rebuildDesigns();
          void connectLocalHost({ status: onLocalStatus, call: onRemoteCall });
          void hostClaude().then((fn) => {
            if (!fn) return;
            set((s) => ({ claudeAvailable: true, agentMode: s.agentMode === 'guide' && prefs.get('agentMode') !== 'guide' ? 'claude' : s.agentMode }));
          });
        })().catch((e: unknown) => {
          bootPromise = null;
          set({ bootError: errorText(e) });
        });
      }
      await bootPromise;
    },

    setStarted(started) {
      prefs.set('started', started ? 'yes' : null);
      set({ started });
    },
    setView(view) {
      prefs.set('view', view);
      set({ view });
    },
    setMobileTab(tab) {
      set({ mobileTab: tab, ...(tab === 'code' ? { view: 'code' } : { view: 'build' }), ...(tab === 'robot' ? {} : { arranging: false, picked: null }) });
    },
    select(key) {
      set((s) => ({ selected: key, ...(key ? { arranging: false, picked: null } : {}), ...(key && s.mobileTab !== 'robot' ? { mobileTab: 'robot' } : {}) }));
    },

    openFile(path) {
      set({ activeFile: path });
    },

    updateFile(path, content) {
      set((s) => ({ files: { ...s.files, [path]: content } }));
      dropEdit(path);
      unsaved.set(path, content);
      saveTimers.set(
        path,
        setTimeout(() => {
          saveTimers.delete(path);
          void saveEdit(path);
        }, 400),
      );
    },

    run() {
      const config = parseProjectConfig(get().files['project.json']);
      log('system', `run: seed=${config.seed} decimation=${config.decimation}`);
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

    async createRobot(spec) {
      const same = parseProjectConfig(get().files['project.json']).robot?.family === spec.family;
      const done = await change(same ? 'reshape the robot' : `new ${spec.family}`, () => createOp(host, normalizeSpec(spec)), { merge: same });
      if (done && !same) set({ selected: null });
      if (done) get().setStarted(true);
    },

    async assignPart(componentKey, partId, alsoSame = false) {
      await change(partId ? 'choose a part' : 'clear a part', async () => {
        const res = await chooseOp(host, componentKey, partId, { alsoSame });
        if (res.reshaped.length > 0) say(`Reshaped to fit: ${res.reshaped.join(', ')}.`);
      });
    },

    async setSourcing(slotKey, status, alsoSame = false) {
      checkpoint('update the parts list');
      await statusOp(host, slotKey, status, alsoSame);
    },

    async makePart(slotKey) {
      await change('design a part', () => makePartFor(host, slotKey));
    },

    async newLoosePart(templateId) {
      checkpoint('new part');
      set({ working: 'new part' });
      try {
        const { id } = await createLoosePart(host, templateId);
        get().setStarted(true);
        set({ selected: `design:${id}` });
      } catch (e) {
        say(errorText(e));
      } finally {
        set({ working: null });
      }
    },

    async saveDesign(meta, script) {
      const used = Object.values(parseManifest(get().files[MANIFEST_PATH]).designs).includes(meta.id);
      checkpoint(`change ${meta.name}`, true);
      try {
        await saveOp(host, meta, script);
        if (used) get().run();
      } catch (e) {
        set((s) => ({ buildErrors: { ...s.buildErrors, [meta.id]: errorText(e) } }));
      }
    },

    async fitDesign(slotKey, designId) {
      await change('fit a part', () => useDesignOp(host, slotKey, designId));
    },

    async removeDesign(id) {
      checkpoint('delete a part');
      try {
        await deleteOp(host, id);
        set((s) => {
          const built = { ...s.built };
          delete built[id];
          return { built, selected: null };
        });
      } catch (e) {
        say(errorText(e));
      }
    },

    async setBed(bed) {
      await persistFile('project.json', patchProjectConfig(get().files['project.json'], { bed }));
    },

    arrange(open) {
      set({ arranging: open, picked: null, ...(open ? { selected: null, view: 'build', mobileTab: 'robot' } : {}) });
    },
    pick(name) {
      set({ picked: name });
    },

    editEnvironment(label, edit) {
      const next = sceneQueue.then(async () => {
        let added: string[] = [];
        // Nudging one thing about is one change to undo, not twenty.
        const done = await change(label, async () => {
          ({ added } = await sceneOp(host, compile, edit));
        }, { merge: edit.change !== undefined, quiet: true });
        if (done) {
          const gone = edit.preset !== undefined || edit.remove?.includes(get().picked ?? '');
          set((s) => ({ picked: added.at(-1) ?? (gone ? null : s.picked) }));
        }
        return done;
      });
      sceneQueue = next.catch(() => {});
      return next;
    },

    async undo() {
      const { checkpoints, agentBusy } = get();
      const cp = checkpoints[checkpoints.length - 1];
      if (!cp || agentBusy) return;
      set({ checkpoints: checkpoints.slice(0, -1) });
      await restoreFiles(cp);
      set((s) => {
        const id = s.selected?.startsWith('design:') ? s.selected.slice(7) : null;
        return { selected: id && !s.files[designMetaPath(id)] ? null : s.selected, picked: null };
      });
      say(`Undone: ${cp.label}.`);
      get().run();
    },

    async loadRobot(robotId) {
      const robot = robotById(robotId);
      if (!robot || get().agentBusy) return;

      // A robot load is a project-level change; checkpoint it like a turn so
      // it is undoable from the same list.
      checkpoint(`load ${robot.name}`);
      log('system', `loading robot: ${robot.name} (${robot.license})`);
      set({ working: `load ${robot.name}`, selected: null });

      try {
        const assets: Record<string, Uint8Array | null> = Object.fromEntries(Object.keys(projectAssets).map((p) => [p, null]));
        for (const [path, url] of Object.entries(robot.assetUrls)) {
          assets[path] = projectAssets[path] ?? new Uint8Array(await (await fetch(url)).arrayBuffer());
        }
        const files: Record<string, string | null> = {};
        for (const id of designIds(get().files)) {
          files[designMetaPath(id)] = null;
          files[designScriptPath(id)] = null;
        }
        files['robot.xml'] = robot.robotXml;
        files['main.control.js'] = robot.controlJs;
        files[MANIFEST_PATH] = serializeManifest({ version: 2, assignments: robot.assignments, designs: {}, status: {} });
        files['project.json'] = patchProjectConfig(get().files['project.json'], { name: robot.name, robot: undefined, script: undefined });
        await writeProject(files, assets);
        set({ built: {}, buildErrors: {} });
        get().setStarted(true);
        get().run();
      } catch (e) {
        say(`Could not load ${robot.name}: ${errorText(e)}`);
      } finally {
        set({ working: null });
      }
    },

    setAgentMode(mode) {
      prefs.set('agentMode', mode);
      set({ agentMode: mode });
    },

    setApiKey(key) {
      prefs.set('apiKey', key || null);
      set((s) => ({ apiKey: key, agentMode: key ? 'key' : s.claudeAvailable ? 'claude' : 'guide' }));
    },

    setModel(model) {
      prefs.set('model', model);
      set({ model });
    },

    setChatgptModel(model) {
      prefs.set('chatgptModel', model);
      set({ chatgptModel: model });
    },

    async loadChatgptModels() {
      const models = await chatgptModels();
      // Keep the choice if this account still has it, otherwise take ChatGPT's first.
      const keep = models.some((m) => m.id === get().chatgptModel);
      set({ chatgptModels: models, ...(keep ? {} : { chatgptModel: models[0]?.id ?? '' }) });
    },

    async sendChat(text) {
      const { agentBusy, apiKey, agentMode } = get();
      if (agentBusy || !text.trim()) return;
      if (agentMode === 'key' && !apiKey) return;

      // Checkpoint before the agent may mutate anything: files snapshot plus
      // the sim moment (tick + state hash) so restore can reproduce it.
      checkpoint(text.slice(0, 48));
      // From the first screen, stay there until the new robot exists rather than flash the old one.
      if (get().started || agentMode !== 'guide' || !familyIn(text.toLowerCase())) get().setStarted(true);
      set((s) => ({ chat: [...s.chat, { kind: 'user', text }], agentBusy: true, selected: null }));
      turnAbort = new AbortController();
      const signal = turnAbort.signal;

      try {
        const ah = agentHost();
        if (agentMode === 'key') await runAgentTurn(text, ah);
        else if (agentMode === 'chatgpt') {
          if (!get().chatgptModel) await get().loadChatgptModels().catch(() => {});
          await runChatgptTurn(text, get().chatgptModel, ah, signal);
        } else if (agentMode === 'claude') {
          const { granted } = await runHostTurn(text, ah, signal);
          if (!granted) {
            set({ agentMode: 'guide', claudeAvailable: false });
            await runGuideTurn(text, ah, () => signal.aborted);
          }
        } else await runGuideTurn(text, ah, () => signal.aborted);
      } finally {
        turnAbort = null;
        get().setStarted(true);
        set({ agentBusy: false });
        // Agent runs are fast-forwarded and then stop; leave the robot moving.
        settle();
      }
    },

    stopAgent() {
      turnAbort?.abort();
      abortAgentTurn();
    },

    clearChat() {
      resetConversation();
      resetHostConversation();
      resetChatgptConversation();
      set({ chat: [] });
    },

    async exportReplay() {
      const { files } = get();
      const ticks = frameRef.tick;
      if (ticks < 1) {
        say('Run the robot first, then save the replay.');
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
        log('error', `replay export failed: ${result.scriptError}`);
        say('The replay could not be saved because the script stopped with an error.');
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

      await saveFile(`${config.name}.replay.json`, JSON.stringify(artifact, null, 2) + '\n', 'application/json').catch(() =>
        say('The replay was not saved.'),
      );
      log('system', `replay exported: ${result.ticksRun} ticks, state ${result.checksum}`);
      return artifact;
    },

    async exportPack() {
      const s = get();
      const config = parseProjectConfig(s.files['project.json']);
      const slots = slotsOf(host);
      const made: MadePart[] = [];
      for (const id of designIds(s.files)) {
        const meta = parseDesignMeta(s.files[designMetaPath(id)], id);
        const part = s.built[id];
        if (meta && part) made.push({ meta, part, count: slots.filter((x) => x.designId === id).length });
      }
      const zip = buildPack({ name: config.name, files: s.files, assets: projectAssets, slots, parts: host.parts(), made, checks: currentChecks(s) });
      await saveFile(`${config.name}-build-pack.zip`, zip, 'application/zip').catch(() => say('The build pack was not saved.'));
    },

    async exportProject() {
      const { files } = get();
      const config = parseProjectConfig(files['project.json']);
      const zip = zipStore([
        ...Object.keys(files).sort().map((path) => ({ path, data: textBytes(files[path]) })),
        ...Object.keys(projectAssets).sort().map((path) => ({ path, data: projectAssets[path] })),
      ]);
      await saveFile(`${config.name}.zip`, zip, 'application/zip').catch(() => say('The project was not saved.'));
    },

    async openFromDisk(file) {
      if (get().agentBusy) return;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const files: Record<string, string | null> = {};
        const assets: Record<string, Uint8Array | null> = {};
        let replay: ReplayArtifact | null = null;
        if (bytes[0] === 0x7b) {
          replay = parseReplay(new TextDecoder().decode(bytes));
          Object.assign(files, replay.files);
          for (const [path, b64] of Object.entries(replay.assets ?? {})) {
            const bin = atob(b64);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            assets[path] = out;
          }
        } else {
          const entries = unzipStore(bytes);
          const inPack = entries.some((e) => e.path === 'project/robot.xml');
          for (const e of entries) {
            if (inPack && !e.path.startsWith('project/')) continue;
            const path = inPack ? e.path.slice('project/'.length) : e.path;
            if (!path || path.split('/').some((p) => p === '..' || p === '')) continue;
            if (isBinaryPath(path)) assets[path] = e.data;
            else files[path] = new TextDecoder().decode(e.data);
          }
        }
        if (typeof files['robot.xml'] !== 'string') throw new Error('there is no robot.xml inside');
        checkpoint(`open ${file.name}`);
        for (const path of Object.keys(get().files)) if (!(path in files)) files[path] = null;
        for (const path of Object.keys(projectAssets)) if (!(path in assets)) assets[path] = null;
        await writeProject(files, assets);
        set({ selected: null });
        get().setStarted(true);
        void rebuildDesigns();
        if (replay) {
          await initSim(false);
          const result = await rpc<FastForwardResult>({ type: 'fastForward', ticks: replay.run.ticks });
          say(
            result.checksum === replay.run.checksum
              ? `Replay verified: ${result.simTime.toFixed(1)} s, identical to the original run.`
              : 'This replay ran differently here, so the engine or a file does not match the original.',
          );
        } else {
          say(`Opened ${file.name}.`);
          get().run();
        }
      } catch (e) {
        say(`Could not open ${file.name}: ${errorText(e)}.`);
      }
    },

    async hashAfter(ticks) {
      await initSim(false);
      return (await rpc<FastForwardResult>({ type: 'fastForward', ticks })).checksum;
    },

    async restoreCheckpoint(index) {
      const cp = get().checkpoints[index];
      if (!cp) return;
      await restoreFiles(cp);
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

/** Checks for the state on screen; pure, so components can memoise it. */
export function currentChecks(s: Pick<AppState, 'files' | 'summary' | 'built' | 'clashes'>): Check[] {
  const facts: Record<string, PartFacts> = {};
  const designNames: Record<string, string> = {};
  for (const id of designIds(s.files)) {
    if (s.built[id]) facts[id] = s.built[id].facts;
    designNames[id] = parseDesignMeta(s.files[designMetaPath(id)], id)?.name ?? id;
  }
  return runChecks({
    slots: slotsOf({ files: () => s.files }),
    manifest: parseManifest(s.files[MANIFEST_PATH]),
    parts: mergedCatalog(s.files),
    summary: s.summary,
    facts,
    designNames,
    clashes: s.clashes,
    bed: parseProjectConfig(s.files['project.json']).bed,
  });
}
