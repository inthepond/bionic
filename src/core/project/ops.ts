import { motorBody } from '../../catalog/specs';
import type { PartRecord } from '../../catalog/types';
import { applyMotorPart, bodyTurnedBy, clearMotorPart, fitDesign, meshPathsIn } from '../bom/physics';
import { supplyFor } from '../bom/power';
import { deriveSlots, humanName, type Slot } from '../bom/slots';
import { toStl } from '../design/meshFiles';
import { templateById } from '../design/templates';
import {
  designIds, designMeshPath, designMetaPath, designScriptPath, parseDesignMeta, serializeDesignMeta,
  type BuiltPart, type DesignMeta,
} from '../design/types';
import { assembleRobot } from '../robots/assemble';
import { generateRobot, normalizeSpec, PRINT_RGBA, type GeneratedRobot, type RobotSpec } from '../robots/generate';
import {
  MANIFEST_PATH, parseManifest, serializeManifest, withAssignment, withDesign, withStatus, type RobotManifest, type SlotStatus,
} from './manifest';
import { find, parseXml } from './mjcf';
import type { CompileResult } from '../sim/protocol';
import type { Rect } from './obstacles';
import { clashesIn, planScene, SCENE_PATH, sceneObjects, type SceneEdit, type SceneObject } from './scene';
import { parseProjectConfig, patchProjectConfig, TEMPLATE_FILES } from './template';

/**
 * Changes to a robot as a whole. Each one keeps the model, the parts list, the
 * printed parts and the meshes in step, so the UI, the guide and the AI agent
 * all go through here and cannot leave the project half-changed.
 */
export interface ProjectHost {
  files(): Record<string, string>;
  parts(): PartRecord[];
  build(meta: DesignMeta, script: string): Promise<BuiltPart>;
  /** Writes text files; null deletes. */
  write(files: Record<string, string | null>, assets?: Record<string, Uint8Array | null>): Promise<void>;
}

const manifestOf = (h: ProjectHost): RobotManifest => parseManifest(h.files()[MANIFEST_PATH]);
const xmlOf = (h: ProjectHost): string => h.files()['robot.xml'] ?? '';

export function slotsOf(h: Pick<ProjectHost, 'files'>): Slot[] {
  const files = h.files();
  return deriveSlots(files['robot.xml'] ?? '', parseManifest(files[MANIFEST_PATH]));
}

/** Carries the builder's own choices over when a robot is reshaped. */
function keepChoices(h: ProjectHost, robot: GeneratedRobot): GeneratedRobot {
  const files = h.files();
  const before = parseProjectConfig(files['project.json']).robot;
  if (!before || before.family !== robot.spec.family) return robot;
  let old: GeneratedRobot;
  try {
    old = generateRobot(normalizeSpec(before as RobotSpec), h.parts());
  } catch {
    return robot;
  }
  const manifest = manifestOf(h);
  const merged = { ...robot.manifest, assignments: { ...robot.manifest.assignments }, status: {} as RobotManifest['status'] };
  const sameMotor = before.motor === robot.spec.motor;
  for (const [key, id] of Object.entries(manifest.assignments)) {
    if (key.startsWith('actuator:') && (!sameMotor || !(key in merged.assignments))) continue;
    if (key.startsWith('power:') && !sameMotor) continue;
    merged.assignments[key] = id;
  }
  for (const [key, st] of Object.entries(manifest.status)) if (key in merged.assignments) merged.status[key] = st;
  const designs = robot.designs.map((d) => {
    const meta = parseDesignMeta(files[designMetaPath(d.meta.id)], d.meta.id);
    const script = files[designScriptPath(d.meta.id)];
    if (!meta || script === undefined) return d;
    return {
      ...d,
      script,
      meta: { ...meta, params: { ...meta.params, ...d.meta.params } },
    };
  });
  const script = files['main.control.js'];
  const edited = script !== undefined && script !== old.controlJs;
  return { ...robot, manifest: merged, designs, controlJs: edited ? script : robot.controlJs };
}

/** Replaces the current robot with one from a family. */
export async function createRobot(h: ProjectHost, spec: RobotSpec): Promise<{ robot: GeneratedRobot; built: Record<string, BuiltPart> }> {
  const parts = h.parts();
  const robot = keepChoices(h, generateRobot(spec, parts));
  const out = await assembleRobot(robot, parts, h.build);
  const files = h.files();
  const wipe: Record<string, string | null> = {};
  const wipeAssets: Record<string, Uint8Array | null> = {};
  // Parts the old robot used go with it. Parts designed on their own are the
  // builder's work: they stay, under a new id if the new robot needs theirs.
  const used = new Set(Object.values(manifestOf(h).designs));
  const kept: Record<string, string> = {};
  const keptAssets: Record<string, Uint8Array> = {};
  for (const id of designIds(files)) {
    const taken = out.files[designMetaPath(id)] !== undefined;
    if (!used.has(id)) {
      const meta = parseDesignMeta(files[designMetaPath(id)], id);
      const script = files[designScriptPath(id)];
      if (!taken || !meta || script === undefined) continue;
      const next = freeDesignId({ ...files, ...out.files, ...kept }, id);
      const part = await h.build({ ...meta, id: next }, script);
      kept[designMetaPath(next)] = serializeDesignMeta({ ...meta, id: next, params: part.values });
      kept[designScriptPath(next)] = script;
      keptAssets[designMeshPath(next)] = toStl(part.mesh);
      continue;
    }
    if (taken) continue;
    wipe[designMetaPath(id)] = null;
    wipe[designScriptPath(id)] = null;
    wipeAssets[designMeshPath(id)] = null;
  }
  for (const path of meshPathsIn(files['robot.xml'] ?? '')) if (!(path in out.assets)) wipeAssets[path] = null;
  // The starter's Python script drives a different robot; keep it only if it was edited.
  const starter = TEMPLATE_FILES.find((f) => f.path === 'main.control.py');
  if (starter && files[starter.path] === starter.content) wipe[starter.path] = null;
  const project = patchProjectConfig(files['project.json'], {
    name: robot.name,
    script: undefined,
    robot: { family: spec.family, params: spec.params, motor: spec.motor },
  });
  await h.write({ ...wipe, ...kept, ...out.files, 'project.json': project }, { ...wipeAssets, ...keptAssets, ...out.assets });
  return { robot, built: out.built };
}

/** Bodies a design is currently used for. */
function bodiesUsing(manifest: RobotManifest, designId: string): string[] {
  return Object.entries(manifest.designs)
    .filter(([key, id]) => id === designId && key.startsWith('structure:'))
    .map(([key]) => key.slice('structure:'.length));
}

/** Builds a design, stores it, and refreshes every place in the robot that uses it. */
export async function saveDesign(h: ProjectHost, meta: DesignMeta, script: string): Promise<BuiltPart> {
  const part = await h.build(meta, script);
  let xml = xmlOf(h);
  for (const body of bodiesUsing(manifestOf(h), meta.id)) xml = fitDesign(xml, body, meta.id, part.facts, PRINT_RGBA);
  await h.write(
    {
      [designMetaPath(meta.id)]: serializeDesignMeta({ ...meta, params: part.values }),
      [designScriptPath(meta.id)]: script,
      ...(xml !== xmlOf(h) ? { 'robot.xml': xml } : {}),
    },
    { [designMeshPath(meta.id)]: toStl(part.mesh) },
  );
  return part;
}

/** Uses an existing design for a slot, and puts it into the physics if it is part of the body. */
export async function useDesign(h: ProjectHost, slotKey: string, designId: string): Promise<BuiltPart> {
  const files = h.files();
  const meta = parseDesignMeta(files[designMetaPath(designId)], designId);
  const script = files[designScriptPath(designId)];
  if (!meta || script === undefined) throw new Error(`there is no design called "${designId}"`);
  const part = await h.build(meta, script);
  let xml = xmlOf(h);
  if (slotKey.startsWith('structure:')) {
    xml = fitDesign(xml, slotKey.slice('structure:'.length), designId, part.facts, PRINT_RGBA);
  }
  await h.write(
    { [MANIFEST_PATH]: serializeManifest(withDesign(manifestOf(h), slotKey, designId)), 'robot.xml': xml },
    { [designMeshPath(designId)]: toStl(part.mesh) },
  );
  return part;
}

export function freeDesignId(files: Record<string, string>, wanted: string): string {
  const base = wanted.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'part';
  let id = base;
  for (let n = 2; files[designMetaPath(id)] !== undefined; n++) id = `${base}-${n}`;
  return id;
}

/**
 * A sensible first design for a piece that has none, measured from the plain
 * shape standing in for it: arm-like pieces become links of the same length,
 * anything else becomes a block of the same size.
 */
export function draftForSlot(h: ProjectHost, slot: Slot): { meta: DesignMeta; script: string } {
  const files = h.files();
  const root = parseXml(files['robot.xml'] ?? '');
  const body = slot.body ? find(root, 'body', slot.body) : undefined;
  const nums = (s: string | undefined) => (s ?? '').trim().split(/\s+/).filter(Boolean).map(Number);
  const geom = body?.children.find((c) => c.tag === 'geom' && !c.attrs.name?.startsWith('motor_'));
  const joint = body?.children.find((c) => c.tag === 'joint');
  const child = body?.children.find((c) => c.tag === 'body');
  const manifest = parseManifest(files[MANIFEST_PATH]);
  const motorFor = (jointName: string | undefined) => {
    const act = find(root, 'actuator')?.children.find((a) => a.attrs.joint === jointName);
    const part = h.parts().find((p) => p.id === manifest.assignments[`actuator:${act?.attrs.name}`]);
    return part ? motorBody(part) : null;
  };
  const near = motorFor(joint?.attrs.name);
  const far = motorFor(child?.children.find((c) => c.tag === 'joint')?.attrs.name);
  const swings = nums(joint?.attrs.axis).join(' ') === '0 1 0';
  const reach = nums(child?.attrs.pos);
  const fromto = nums(geom?.attrs.fromto);

  let template = 'blank';
  let params: Record<string, number> = {};
  if (swings && child && reach.length === 3 && reach[2] > 0.05 && far) {
    template = 'link';
    params = {
      length: reach[2] * 1000, motorW: far.w, motorL: far.l, motorD: far.d, axis: far.w / 2,
      forkW: (near ?? far).w, forkD: (near ?? far).d,
    };
  } else if (swings && fromto.length === 6 && near) {
    template = 'tip';
    params = { length: Math.max(40, fromto[5] * 1000), forkW: near.w, forkD: near.d, axis: near.w / 2 };
  } else if (!body?.children.some((c) => c.tag === 'joint' || c.tag === 'freejoint') && far) {
    template = 'base';
    const height = reach.length === 3 ? reach[2] * 1000 : far.d + 5;
    params = { height: Math.max(far.d + 4, height), motorW: far.w, motorL: far.l, motorD: far.d, axis: far.w / 2 };
  } else if (far && reach.length === 3 && reach[2] * 1000 > far.l * 0.8) {
    template = 'shoulder';
    params = { rise: reach[2] * 1000, motorW: far.w, motorL: far.l, motorD: far.d, axis: far.w / 2 };
  } else {
    const size = nums(geom?.attrs.size).map((x) => x * 1000);
    if (geom?.attrs.type === 'box' && size.length === 3) params = { x: size[0] * 2, y: size[1] * 2, z: size[2] * 2 };
    else if (size.length > 0) params = { x: size[0] * 2, y: size[0] * 2, z: (size[1] ?? size[0]) * 2 };
  }
  const t = templateById(template)!;
  const name = slot.label;
  const rounded = Object.fromEntries(Object.entries(params).map(([k, x]) => [k, Math.round(x * 10) / 10]));
  return {
    meta: {
      version: 1, id: freeDesignId(files, slot.name), name, purpose: t.purpose, template, material: 'pla', infill: 20, wall: 1.2, params: rounded,
    },
    script: t.script,
  };
}

/** Starts a design for an open piece and fits it straight away. */
export async function makePartFor(h: ProjectHost, slotKey: string): Promise<{ id: string; part: BuiltPart }> {
  const slot = slotsOf(h).find((s) => s.key === slotKey);
  if (!slot) throw new Error(`the robot has no piece called "${slotKey}"`);
  const draft = draftForSlot(h, slot);
  await h.write({ [designMetaPath(draft.meta.id)]: serializeDesignMeta(draft.meta), [designScriptPath(draft.meta.id)]: draft.script });
  const part = await useDesign(h, slotKey, draft.meta.id);
  return { id: draft.meta.id, part };
}

/** A part on its own, not attached to any robot. */
export async function createLoosePart(h: ProjectHost, templateId: string): Promise<{ id: string; part: BuiltPart }> {
  const t = templateById(templateId);
  if (!t) throw new Error(`there is no starting shape called "${templateId}"`);
  const id = freeDesignId(h.files(), t.name);
  const meta: DesignMeta = { version: 1, id, name: t.name, purpose: t.purpose, template: t.id, material: 'pla', infill: 20, wall: 1.2, params: {} };
  const part = await saveDesign(h, meta, t.script);
  return { id, part };
}

export async function deleteDesign(h: ProjectHost, id: string): Promise<void> {
  const used = bodiesUsing(manifestOf(h), id);
  if (used.length > 0) throw new Error(`"${id}" is part of the robot (${used.join(', ')}); choose something else for it first`);
  let manifest = manifestOf(h);
  for (const [key, d] of Object.entries(manifest.designs)) if (d === id) manifest = withDesign(manifest, key, null);
  await h.write(
    { [designMetaPath(id)]: null, [designScriptPath(id)]: null, [MANIFEST_PATH]: serializeManifest(manifest) },
    { [designMeshPath(id)]: null },
  );
}

export interface ChoosePartResult {
  /** Slots that now use the part. */
  slots: string[];
  /** Printed parts that changed shape to suit it. */
  reshaped: string[];
}

/** Which parameters of a neighbouring printed part follow the motor. */
function motorParams(script: string, role: 'holds' | 'turns', part: PartRecord): Record<string, number> {
  const b = motorBody(part);
  if (!b) return {};
  const has = (p: string) => new RegExp(`\\b${p}\\s*:\\s*\\{`).test(script);
  const out: Record<string, number> = {};
  const set = (k: string, val: number) => {
    if (has(k)) out[k] = Math.round(val * 10) / 10;
  };
  if (role === 'holds') {
    set('motorW', b.w); set('motorL', b.l); set('motorD', b.d); set('axis', b.w / 2);
  } else {
    set('forkW', b.w); set('forkD', b.d);
    if (!has('motorW')) set('axis', b.w / 2);
  }
  return out;
}

/**
 * Buys a slot from the catalog. For motors this also caps the simulated push
 * at the real stall torque, and reshapes the printed parts that touch it so
 * the new case actually fits.
 */
export async function choosePart(
  h: ProjectHost,
  slotKey: string,
  partId: string | null,
  opts: { alsoSame?: boolean } = {},
): Promise<ChoosePartResult> {
  const parts = h.parts();
  const part = partId === null ? null : parts.find((p) => p.id === partId);
  if (part === undefined) throw new Error(`"${partId}" is not in the catalog`);
  let manifest = manifestOf(h);
  const current = manifest.assignments[slotKey];
  const keys = opts.alsoSame && current
    ? Object.keys(manifest.assignments).filter((k) => manifest.assignments[k] === current && k.split(':')[0] === slotKey.split(':')[0])
    : [slotKey];
  if (!keys.includes(slotKey)) keys.push(slotKey);
  for (const k of keys) manifest = withAssignment(manifest, k, partId);

  let xml = xmlOf(h);
  const files: Record<string, string | null> = {};
  const assets: Record<string, Uint8Array | null> = {};
  const reshaped: string[] = [];
  const text = h.files();

  // A new supply can change what every motor is able to give.
  const touched = slotKey.startsWith('power:')
    ? Object.keys(manifest.assignments).filter((k) => k.startsWith('actuator:'))
    : keys.filter((k) => k.startsWith('actuator:'));
  for (const k of touched) {
    const p = parts.find((x) => x.id === manifest.assignments[k]);
    const name = k.slice('actuator:'.length);
    xml = p ? applyMotorPart(xml, name, p, supplyFor(p, manifest, parts)) : clearMotorPart(xml, name);
  }

  if (part && slotKey.startsWith('actuator:') && motorBody(part)) {
    // Collect what each printed body now needs, then update design by design.
    const root = parseXml(xml);
    const wanted = new Map<string, Record<string, number>>();
    const want = (body: string | undefined, role: 'holds' | 'turns') => {
      const id = body ? manifest.designs[`structure:${body}`] : undefined;
      const script = id ? text[designScriptPath(id)] : undefined;
      if (!body || !script) return;
      wanted.set(body, { ...wanted.get(body), ...motorParams(script, role, part) });
    };
    for (const k of keys) {
      const act = find(root, 'actuator')?.children.find((a) => a.attrs.name === k.slice('actuator:'.length));
      const turned = act?.attrs.joint ? bodyTurnedBy(root, act.attrs.joint) : undefined;
      want(turned?.attrs.name, 'turns');
      want(turned?.parent?.attrs.name, 'holds');
    }
    const byDesign = new Map<string, string[]>();
    for (const body of wanted.keys()) {
      const id = manifest.designs[`structure:${body}`];
      byDesign.set(id, [...(byDesign.get(id) ?? []), body]);
    }
    for (const [id, bodies] of byDesign) {
      const meta = parseDesignMeta(text[designMetaPath(id)], id);
      const script = text[designScriptPath(id)];
      if (!meta || script === undefined) continue;
      const patch = Object.assign({}, ...bodies.map((b) => wanted.get(b)));
      if (Object.keys(patch).every((p) => meta.params[p] === patch[p])) continue;
      // Shared by pieces that keep the old motor: branch it instead of bending theirs.
      const shared = bodiesUsing(manifest, id).some((b) => !bodies.includes(b));
      const nextId = shared ? freeDesignId({ ...text, ...(files as Record<string, string>) }, `${id}-${bodies[0]}`) : id;
      const next: DesignMeta = {
        ...meta, id: nextId, name: shared ? `${meta.name} (${humanName(bodies[0]).toLowerCase()})` : meta.name,
        params: { ...meta.params, ...patch },
      };
      const built = await h.build(next, script);
      files[designMetaPath(nextId)] = serializeDesignMeta({ ...next, params: built.values });
      files[designScriptPath(nextId)] = script;
      assets[designMeshPath(nextId)] = toStl(built.mesh);
      for (const b of bodies) {
        manifest = { ...manifest, designs: { ...manifest.designs, [`structure:${b}`]: nextId } };
        // A reprint is needed, so "have it" no longer holds.
        if (manifest.status[`structure:${b}`] === 'have') manifest = withStatus(manifest, `structure:${b}`, null);
        xml = fitDesign(xml, b, nextId, built.facts, PRINT_RGBA);
      }
      reshaped.push(next.name);
    }
  }

  await h.write({ ...files, 'robot.xml': xml, [MANIFEST_PATH]: serializeManifest(manifest) }, assets);
  return { slots: keys, reshaped };
}

export async function setStatus(h: ProjectHost, slotKey: string, status: SlotStatus | null, alsoSame = false): Promise<void> {
  let manifest = manifestOf(h);
  const current = manifest.assignments[slotKey];
  const keys = alsoSame && current ? Object.keys(manifest.assignments).filter((k) => manifest.assignments[k] === current) : [slotKey];
  for (const k of keys) manifest = withStatus(manifest, k, status);
  await h.write({ [MANIFEST_PATH]: serializeManifest(manifest) });
}

/** Builds a set of files in the physics engine without touching the running simulation. */
export type Compile = (files: Record<string, string>) => Promise<CompileResult>;

const withScene = (files: Record<string, string>, xml: string | null): Record<string, string> => {
  const next = { ...files };
  if (xml === null) delete next[SCENE_PATH];
  else next[SCENE_PATH] = xml;
  return next;
};

export interface SceneChange {
  added: string[];
  objects: SceneObject[];
  /** Things that begin inside the robot or each other, in words. */
  clashes: string[];
}

/** Robots saved before there were obstacles have limbs that pass through everything; this lets obstacles stop them. */
const solidLimbs = (xml: string): string => xml.replace(/(<geom name="\w+_core"[^>]*) contype="0" conaffinity="0"/g, '$1 contype="2" conaffinity="0"');

/** Changes what stands around the robot. Nothing is saved unless the physics engine accepts it. */
export async function editEnvironment(h: ProjectHost, compile: Compile, edit: SceneEdit): Promise<SceneChange> {
  const robotXml = solidLimbs(xmlOf(h));
  const files: Record<string, string> = { ...h.files(), 'robot.xml': robotXml };
  const built = async (xml: string | null) => {
    const result = await compile(withScene(files, xml));
    if (!result.valid || !result.start) throw new Error(`MuJoCo could not build this environment: ${result.error}`);
    return result.start;
  };
  let occupied: Rect[] = [];
  if (edit.add?.some((o) => o.pos === undefined)) {
    // Free spots depend on where the robot stands and on everything else in this edit.
    const { xml } = planScene(files, { ...edit, add: [] });
    const flat = new Set(sceneObjects(xml ?? '').filter((o) => o.spec?.shape === 'patch').map((o) => o.name));
    occupied = Object.entries((await built(xml)).rects).flatMap(([name, r]) => (flat.has(name) ? [] : [r]));
  }
  const { xml, added } = planScene(files, edit, occupied);
  const start = await built(xml);
  if (xml !== (files[SCENE_PATH] ?? null)) await h.write({ [SCENE_PATH]: xml, ...(xml !== null && robotXml !== xmlOf(h) ? { 'robot.xml': robotXml } : {}) });
  return { added, objects: sceneObjects(xml ?? ''), clashes: clashesIn(start.overlaps, xml ?? '') };
}
