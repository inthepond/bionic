import loadMujoco from '@mujoco/mujoco';
import type { MainModule, MjData, MjModel } from '@mujoco/mujoco';
import { ControlSandbox, type SandboxLog } from '../sandbox/controlSandbox';
import { buildFeatures } from '../spec/features';
import { Fnv1a64 } from './checksum';

export interface SimConfig {
  modelXml: string;
  script: string;
  /** Script tier: QuickJS ('js', default) or Pyodide ('py'). */
  scriptLanguage?: 'js' | 'py';
  seed: number;
  decimation: number;
  /** Binary assets (meshes) the MJCF references, keyed by the path it uses. */
  assets?: Record<string, Uint8Array>;
}

/** What the lockstep loop needs from a script sandbox, whatever the tier. */
export interface ControlRuntime {
  setGlobalJson(name: string, json: string): void;
  tick(t: number, obsJson: string): string;
  dispose(): void;
}

export interface GeomMeta {
  name: string;
  /** mjtGeom: 0 plane, 2 sphere, 3 capsule, 4 ellipsoid, 5 cylinder, 6 box, 7 mesh */
  type: number;
  size: [number, number, number];
  rgba: [number, number, number, number];
  /** Name of the body it belongs to ("" for the world). */
  body: string;
  /** MJCF geom group; group 3 is the collision-geom convention (hidden). */
  group: number;
  /** Triangle mesh data (type 7 only), in the geom frame. */
  mesh?: { vertices: Float32Array; faces: Uint32Array };
}

export interface JointInfo {
  name: string;
  qposadr: number;
  dofadr: number;
}

export interface ActuatorInfo {
  name: string;
  limited: boolean;
  ctrlrange: [number, number];
}

export interface SensorInfo {
  name: string;
  adr: number;
  dim: number;
}

/** A body that floats freely: the robot itself if it moves about, or a loose object. */
export interface FreeBodyInfo {
  name: string;
  qposadr: number;
}

export interface SimInfo {
  physicsDt: number;
  controlDt: number;
  nq: number;
  nv: number;
  nu: number;
  na: number;
  ngeom: number;
  joints: JointInfo[];
  actuators: ActuatorInfo[];
  sensors: SensorInfo[];
  freeBodies: FreeBodyInfo[];
  /** Mass of everything that is not the world, kg, by body name. */
  bodyMass: Record<string, number>;
}

export interface Frame {
  time: number;
  tick: number;
  xpos: Float64Array;
  xmat: Float64Array;
}

/** One control tick's worth of telemetry, recorded by the worker. */
export interface TickRecord {
  t: number;
  joints: Record<string, number>;
  ctrl: number[];
  /** Effort each actuator applied at the end of the tick, N.m (or N), signed. */
  force: number[];
  /**
   * Average absolute effort over the tick (20 ms at the default rates). A foot
   * landing makes 2 ms contact spikes that no gearbox would feel as load.
   */
  effort: number[];
  sensors: Record<string, number | number[]>;
  /** Free bodies: x, y, z in metres and tilt from upright in degrees. */
  bodies: Record<string, [number, number, number, number]>;
}

/** How things stand before the first step, by top-level body. */
export interface StartState {
  /** Seen from above: centre x, y and half sizes, metres. A robot is one rectangle around all of it. */
  rects: Record<string, [number, number, number, number]>;
  /** Pairs that begin inside each other. The solver throws such things apart, which looks like a glitch. */
  overlaps: { a: string; b: string; depth: number }[];
}

// mjtJoint values for 1-dof joints exposed in obs.joints
const MJ_JNT_FREE = 0;
const MJ_JNT_SLIDE = 2;
const MJ_JNT_HINGE = 3;

let modulePromise: Promise<MainModule> | null = null;

/** Loads (and caches) the MuJoCo WASM module. */
export function loadEngineModule(): Promise<MainModule> {
  if (!modulePromise) {
    modulePromise = loadMujoco() as Promise<MainModule>;
  }
  return modulePromise;
}

/** Compiles MJCF, routing referenced mesh/texture files through a MuJoCo VFS. */
export function compileModel(
  mj: MainModule,
  xml: string,
  assets?: Record<string, Uint8Array>,
): MjModel {
  if (!assets || Object.keys(assets).length === 0) {
    return mj.MjModel.from_xml_string(xml);
  }
  const vfs = new mj.MjVFS();
  try {
    for (const [name, bytes] of Object.entries(assets)) {
      vfs.addBuffer(name, bytes);
    }
    return mj.MjModel.from_xml_string(xml, vfs);
  } finally {
    vfs.delete();
  }
}

/** Deeper than resting contacts and thin floor patches, shallower than anything that matters. */
const OVERLAP = 0.003;

/**
 * Measures the start pose. It works from the shapes and not from the contact
 * list, because MuJoCo skips contacts between two fixed bodies and would miss a
 * wall standing in the middle of an arm's base. Reads only: the run that
 * follows is unchanged.
 */
export function startState(mj: MainModule, model: MjModel, data: MjData): StartState {
  const body = model.geom_bodyid as Int32Array;
  const rootOf = model.body_rootid as Int32Array;
  const type = model.geom_type as Int32Array;
  const touches = model.geom_contype as Int32Array;
  const touched = model.geom_conaffinity as Int32Array;
  const aabb = model.geom_aabb as Float64Array;
  const xpos = data.geom_xpos as Float64Array;
  const xmat = data.geom_xmat as Float64Array;
  const name = (id: number) => {
    const n = mj.mj_id2name(model, mj.mjtObj.mjOBJ_BODY.value, id);
    return n && mj.mj_name2id(model, mj.mjtObj.mjOBJ_BODY.value, n) === id ? n : `body${id}`;
  };
  interface Shape { id: number; root: number; solid: boolean; min: number[]; max: number[] }
  const shapes: Shape[] = [];
  for (let i = 0; i < model.ngeom; i++) {
    if (type[i] === 0) continue; // the floor
    const min = [0, 0, 0];
    const max = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      let mid = xpos[3 * i + k];
      let half = 0;
      for (let j = 0; j < 3; j++) {
        mid += xmat[9 * i + 3 * k + j] * aabb[6 * i + j];
        half += Math.abs(xmat[9 * i + 3 * k + j]) * aabb[6 * i + 3 + j];
      }
      min[k] = mid - half;
      max[k] = mid + half;
    }
    shapes.push({ id: i, root: body[i] === 0 ? 0 : rootOf[body[i]], solid: touches[i] !== 0 || touched[i] !== 0, min, max });
  }
  const around = new Map<number, number[]>();
  for (const s of shapes) {
    if (s.root === 0) continue;
    const r = around.get(s.root) ?? [Infinity, Infinity, -Infinity, -Infinity];
    around.set(s.root, [Math.min(r[0], s.min[0]), Math.min(r[1], s.min[1]), Math.max(r[2], s.max[0]), Math.max(r[3], s.max[1])]);
  }
  const worst = new Map<string, { a: string; b: string; depth: number }>();
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const [s, t] = [shapes[i], shapes[j]];
      if (s.root === t.root || !s.solid || !t.solid) continue;
      if ([0, 1, 2].some((k) => s.min[k] > t.max[k] || t.min[k] > s.max[k])) continue;
      const depth = -mj.mj_geomDistance(model, data, s.id, t.id, 1, null);
      const key = `${s.root} ${t.root}`;
      if (depth > OVERLAP && depth > (worst.get(key)?.depth ?? 0)) worst.set(key, { a: name(s.root), b: name(t.root), depth });
    }
  }
  return {
    rects: Object.fromEntries([...around].map(([id, [x0, y0, x1, y1]]) => [name(id), [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2]])),
    overlaps: [...worst.values()],
  };
}

export interface CompileResult {
  valid: boolean;
  error?: string;
  counts?: Record<string, number>;
  start?: StartState;
}

/** Compiles without disturbing the running simulation, against the meshes the caller has now. */
export async function tryModel(modelXml: string, assets: Record<string, Uint8Array>): Promise<CompileResult> {
  const mj = await loadEngineModule();
  try {
    const model = compileModel(mj, modelXml, assets);
    const data = new mj.MjData(model);
    try {
      mj.mj_forward(model, data);
      return {
        valid: true,
        counts: { bodies: model.nbody, joints: model.njnt, geoms: model.ngeom, actuators: model.nu, sensors: model.nsensor },
        start: startState(mj, model, data),
      };
    } finally {
      data.delete();
      model.delete();
    }
  } catch (e) {
    return { valid: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The deterministic lockstep core: MuJoCo WASM and the script sandbox advance
 * together — one control tick = one sandbox callback + `decimation` physics
 * steps. Nothing else may step the simulation.
 */
export class SimEngine {
  readonly info: SimInfo;
  private readonly hash = new Fnv1a64();
  private ticks = 0;
  private disposed = false;

  private constructor(
    private readonly mj: MainModule,
    private readonly model: MjModel,
    private readonly data: MjData,
    private readonly sandbox: ControlRuntime,
    private readonly config: SimConfig,
  ) {
    this.info = this.buildInfo();
    // Scripts can enumerate the interface inside control() via robot.spec
    // (LeRobot-style named feature dicts, generated from the model).
    this.sandbox.setGlobalJson('robot', JSON.stringify({ spec: buildFeatures(this.info) }));
  }

  static async create(config: SimConfig, onLog: SandboxLog): Promise<SimEngine> {
    const mj = await loadEngineModule();

    let model: MjModel;
    try {
      model = compileModel(mj, config.modelXml, config.assets);
    } catch (e) {
      throw new Error(`failed to load ${config.assets?.['robot.xml'] ? 'scene.xml' : 'robot.xml'}: ${e instanceof Error ? e.message : String(e)}`);
    }

    let data: MjData | null = null;
    let sandbox: ControlRuntime | null = null;
    try {
      data = new mj.MjData(model);
      mj.mj_forward(model, data);
      if (config.scriptLanguage === 'py') {
        const { PyControlSandbox } = await import('../sandbox/pySandbox');
        sandbox = await PyControlSandbox.create(config.script, config.seed, onLog);
      } else {
        sandbox = await ControlSandbox.create(config.script, config.seed, onLog);
      }
      return new SimEngine(mj, model, data, sandbox, config);
    } catch (e) {
      sandbox?.dispose();
      data?.delete();
      model.delete();
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  private buildInfo(): SimInfo {
    const { mj, model } = this;
    const physicsDt = model.opt.timestep;

    const joints: JointInfo[] = [];
    const jntType = model.jnt_type;
    const qposadr = model.jnt_qposadr;
    const dofadr = model.jnt_dofadr;
    const freeBodies: FreeBodyInfo[] = [];
    const jntBody = model.jnt_bodyid;
    for (let i = 0; i < model.njnt; i++) {
      if (jntType[i] === MJ_JNT_FREE) {
        freeBodies.push({
          name: this.objName(mj.mjtObj.mjOBJ_BODY.value, jntBody[i], `body${jntBody[i]}`),
          qposadr: qposadr[i],
        });
      }
      if (jntType[i] !== MJ_JNT_SLIDE && jntType[i] !== MJ_JNT_HINGE) continue;
      joints.push({
        name: this.objName(mj.mjtObj.mjOBJ_JOINT.value, i, `joint${i}`),
        qposadr: qposadr[i],
        dofadr: dofadr[i],
      });
    }

    const actuators: ActuatorInfo[] = [];
    const ctrlrange = model.actuator_ctrlrange;
    for (let i = 0; i < model.nu; i++) {
      const lo = ctrlrange[2 * i];
      const hi = ctrlrange[2 * i + 1];
      actuators.push({
        name: this.objName(mj.mjtObj.mjOBJ_ACTUATOR.value, i, `actuator${i}`),
        // actuator_ctrllimited is a bool memory view the WASM bindings cannot
        // marshal (BindingError as of 3.10.0); lo < hi is equivalent under autolimits.
        limited: lo < hi,
        ctrlrange: [lo, hi],
      });
    }

    const sensors: SensorInfo[] = [];
    const sensorAdr = model.sensor_adr;
    const sensorDim = model.sensor_dim;
    for (let i = 0; i < model.nsensor; i++) {
      sensors.push({
        name: this.objName(mj.mjtObj.mjOBJ_SENSOR.value, i, `sensor${i}`),
        adr: sensorAdr[i],
        dim: sensorDim[i],
      });
    }

    const bodyMass: Record<string, number> = {};
    for (let i = 1; i < model.nbody; i++) {
      bodyMass[this.objName(mj.mjtObj.mjOBJ_BODY.value, i, `body${i}`)] = model.body_mass[i];
    }

    return {
      physicsDt,
      controlDt: physicsDt * this.config.decimation,
      nq: model.nq,
      nv: model.nv,
      nu: model.nu,
      na: model.na,
      ngeom: model.ngeom,
      joints,
      actuators,
      sensors,
      freeBodies,
      bodyMass,
    };
  }

  private objName(objType: number, id: number, fallback: string): string {
    try {
      const name = this.mj.mj_id2name(this.model, objType, id);
      // Unnamed entities can decode as garbage from the WASM heap; only trust
      // non-empty names that round-trip through mj_name2id.
      if (name && this.mj.mj_name2id(this.model, objType, name) === id) return name;
    } catch {
      // fall through
    }
    return fallback;
  }

  sceneMeta(): GeomMeta[] {
    const { mj, model } = this;
    const type = model.geom_type;
    const size = model.geom_size;
    const rgba = model.geom_rgba;
    const dataid = model.geom_dataid;
    const group = model.geom_group;
    const bodyid = model.geom_bodyid;
    const geoms: GeomMeta[] = [];
    for (let i = 0; i < model.ngeom; i++) {
      const meta: GeomMeta = {
        name: this.objName(mj.mjtObj.mjOBJ_GEOM.value, i, `geom${i}`),
        type: type[i],
        size: [size[3 * i], size[3 * i + 1], size[3 * i + 2]],
        rgba: [rgba[4 * i], rgba[4 * i + 1], rgba[4 * i + 2], rgba[4 * i + 3]],
        body: bodyid[i] === 0 ? '' : this.objName(mj.mjtObj.mjOBJ_BODY.value, bodyid[i], `body${bodyid[i]}`),
        group: group[i],
      };
      if (type[i] === 7 && dataid[i] >= 0) meta.mesh = this.meshData(dataid[i]);
      geoms.push(meta);
    }
    return geoms;
  }

  /** Copies one mesh's triangles out of the model (render-only data). */
  private meshData(meshId: number): { vertices: Float32Array; faces: Uint32Array } {
    const { model } = this;
    const vertAdr = model.mesh_vertadr[meshId];
    const vertNum = model.mesh_vertnum[meshId];
    const faceAdr = model.mesh_faceadr[meshId];
    const faceNum = model.mesh_facenum[meshId];
    const vertices = new Float32Array(
      (model.mesh_vert as Float32Array).subarray(3 * vertAdr, 3 * (vertAdr + vertNum)),
    );
    const faces = new Uint32Array(
      (model.mesh_face as Int32Array).subarray(3 * faceAdr, 3 * (faceAdr + faceNum)),
    );
    return { vertices, faces };
  }

  /** Only means something before the first step. */
  startState(): StartState {
    return startState(this.mj, this.model, this.data);
  }

  get tick(): number {
    return this.ticks;
  }

  get time(): number {
    return this.data.time;
  }

  checksum(): string {
    return this.hash.digest();
  }

  /** One lockstep control tick: sandbox callback, apply action, step physics. */
  step(): TickRecord {
    if (this.disposed) throw new Error('engine disposed');
    const t = this.ticks * this.info.controlDt;
    const obs = this.buildObs(t);
    const actionJson = this.sandbox.tick(t, JSON.stringify(obs));
    this.applyAction(actionJson);
    const effort = new Array<number>(this.info.nu).fill(0);
    for (let k = 0; k < this.config.decimation; k++) {
      this.mj.mj_step(this.model, this.data);
      const force = this.data.actuator_force as Float64Array;
      for (let i = 0; i < effort.length; i++) effort[i] += Math.abs(force[i]) / this.config.decimation;
    }
    this.ticks++;
    this.updateChecksum();

    const joints: Record<string, number> = {};
    for (const [name, jv] of Object.entries(obs.joints as Record<string, { pos: number }>)) {
      joints[name] = jv.pos;
    }
    const qpos = this.data.qpos as Float64Array;
    const bodies: TickRecord['bodies'] = {};
    for (const b of this.info.freeBodies) {
      const a = b.qposadr;
      const qx = qpos[a + 4];
      const qy = qpos[a + 5];
      const up = Math.min(1, Math.max(-1, 1 - 2 * (qx * qx + qy * qy)));
      bodies[b.name] = [qpos[a], qpos[a + 1], qpos[a + 2], (Math.acos(up) * 180) / Math.PI];
    }
    return {
      t,
      joints,
      ctrl: Array.from(this.data.ctrl as Float64Array),
      force: Array.from(this.data.actuator_force as Float64Array),
      effort,
      bodies,
      sensors: obs.sensors as Record<string, number | number[]>,
    };
  }

  private buildObs(t: number): Record<string, unknown> {
    const { data, info } = this;
    const qpos = data.qpos;
    const qvel = data.qvel;
    const sensordata = data.sensordata;

    const joints: Record<string, { pos: number; vel: number }> = {};
    for (const j of info.joints) {
      joints[j.name] = { pos: qpos[j.qposadr], vel: qvel[j.dofadr] };
    }
    const sensors: Record<string, number | number[]> = {};
    for (const s of info.sensors) {
      sensors[s.name] =
        s.dim === 1
          ? sensordata[s.adr]
          : Array.from(sensordata.subarray(s.adr, s.adr + s.dim) as Float64Array);
    }
    return { time: t, joints, sensors, ctrl: Array.from(data.ctrl as Float64Array) };
  }

  private applyAction(actionJson: string): void {
    let action: unknown;
    try {
      action = JSON.parse(actionJson);
    } catch {
      throw new Error(`control() returned malformed data: ${actionJson.slice(0, 120)}`);
    }
    if (action === null || action === undefined) return; // hold previous command

    const ctrl = this.data.ctrl;
    const { actuators } = this.info;

    const setCtrl = (i: number, value: unknown, label: string) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`control() returned a non-finite value for "${label}"`);
      }
      const a = actuators[i];
      ctrl[i] = a.limited
        ? Math.min(a.ctrlrange[1], Math.max(a.ctrlrange[0], value))
        : value;
    };

    if (Array.isArray(action)) {
      if (action.length > actuators.length) {
        throw new Error(`control() returned ${action.length} values for ${actuators.length} actuators`);
      }
      action.forEach((v, i) => setCtrl(i, v, `#${i}`));
      return;
    }
    if (typeof action === 'object') {
      for (const [name, value] of Object.entries(action as Record<string, unknown>)) {
        const i = actuators.findIndex((a) => a.name === name);
        if (i === -1) {
          throw new Error(`control() targeted unknown actuator "${name}"`);
        }
        setCtrl(i, value, name);
      }
      return;
    }
    throw new Error('control() must return an object of {actuatorName: value}, an array, or null');
  }

  private updateChecksum(): void {
    const { data, hash } = this;
    hash.updateF64(data.qpos as Float64Array);
    hash.updateF64(data.qvel as Float64Array);
    if (this.info.na > 0) hash.updateF64(data.act as Float64Array);
    hash.updateF64(Float64Array.of(data.time));
  }

  /** Copies of the world-frame geom poses, safe to transfer across threads. */
  frame(): Frame {
    return {
      time: this.data.time,
      tick: this.ticks,
      xpos: new Float64Array(this.data.geom_xpos as Float64Array),
      xmat: new Float64Array(this.data.geom_xmat as Float64Array),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sandbox.dispose();
    this.data.delete();
    this.model.delete();
  }
}
