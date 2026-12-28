import { massKg, motorBody, stallTorque } from '../../catalog/specs';
import type { PartRecord } from '../../catalog/types';
import type { PartFacts } from '../design/types';
import { designMeshPath } from '../design/types';
import { applyEdits, find, indentOf, parseXml, setAttrs, walk, type TextEdit, type XmlNode } from '../project/mjcf';

const f = (x: number, digits = 5) => String(Number(x.toFixed(digits)));

/**
 * Makes one motor in the simulation behave like the part chosen for it: its
 * push is capped at the datasheet stall torque, and if the model draws the
 * motor (a geom called motor_<joint>) that box takes the real size and weight.
 */
export function applyMotorPart(xml: string, actuatorName: string, part: PartRecord, supplyVolts: number | null): string {
  const root = parseXml(xml);
  const act = find(root, 'actuator')?.children.find((a) => a.attrs.name === actuatorName);
  if (!act) return xml;
  const edits: TextEdit[] = [];
  const torque = stallTorque(part, supplyVolts);
  if (torque) edits.push(setAttrs(xml, act, { forcerange: `${f(-torque.nm)} ${f(torque.nm)}` }));
  const motor = act.attrs.joint ? find(root, 'geom', `motor_${act.attrs.joint}`) : undefined;
  if (motor && motor.attrs.type === 'box') {
    const attrs: Record<string, string> = {};
    const kg = massKg(part);
    if (kg !== null) attrs.mass = f(kg);
    const body = motorBody(part);
    const old = (motor.attrs.size ?? '').trim().split(/\s+/).map(Number);
    if (body && old.length === 3) {
      // Keep the drawn orientation: the model's longest side stays the longest.
      const target = [body.w, body.d, body.l].map((v) => v / 2000);
      const order = [0, 1, 2].sort((a, b) => old[a] - old[b]);
      const next = [...old];
      order.forEach((axis, rank) => {
        next[axis] = target[rank];
      });
      attrs.size = next.map((v) => f(v)).join(' ');
      // The shaft stays on its joint; the case grows or shrinks away from it.
      const turned = act.attrs.joint ? bodyTurnedBy(root, act.attrs.joint) : undefined;
      const long = order[2];
      const centre = (motor.attrs.pos ?? '0 0 0').trim().split(/\s+/).map(Number);
      const shaft = (turned?.attrs.pos ?? '').trim().split(/\s+/).map(Number);
      if (turned && turned.parent === motor.parent && shaft.length === 3 && centre.length === 3) {
        const side = Math.sign(shaft[long] - centre[long]) || 1;
        centre[long] = shaft[long] - side * (body.l - body.w) / 2000;
        const deep = order[1];
        // Outward-facing motors keep their horn face where it was.
        if (Math.abs(centre[deep]) > 1e-6 && turned.attrs.pos && Math.abs(shaft[deep]) > Math.abs(centre[deep])) {
          centre[deep] = Math.sign(centre[deep]) * (Math.abs(centre[deep]) + old[deep] - next[deep]);
        }
        attrs.pos = centre.map((v) => f(v)).join(' ');
      }
    }
    edits.push(setAttrs(xml, motor, attrs));
  }
  return applyEdits(xml, edits);
}

/** The body a joint moves. */
export function bodyTurnedBy(root: XmlNode, joint: string): XmlNode | undefined {
  for (const n of walk(root)) if (n.tag === 'joint' && n.attrs.name === joint) return n.parent ?? undefined;
  return undefined;
}

/** Lets a motor push without limit again (no part chosen). */
export function clearMotorPart(xml: string, actuatorName: string): string {
  const act = find(parseXml(xml), 'actuator')?.children.find((a) => a.attrs.name === actuatorName);
  return act && act.attrs.forcerange ? applyEdits(xml, [setAttrs(xml, act, { forcerange: null })]) : xml;
}

function hasMeshdir(root: XmlNode): string {
  const c = find(root, 'compiler');
  return c?.attrs.meshdir ?? c?.attrs.assetdir ?? '';
}

/**
 * Puts a made part into the robot. The body's printed mesh becomes what you
 * see and what carries the weight; the shapes that were there stay as unseen
 * collision geometry, so contacts do not change under the controller.
 */
export function fitDesign(xml: string, bodyName: string, designId: string, facts: PartFacts, rgba: string): string {
  const root = parseXml(xml);
  const body = find(root, 'body', bodyName);
  if (!body) throw new Error(`robot.xml has no body called "${bodyName}"`);
  const meshName = `made_${designId.replace(/-/g, '_')}`;
  const geomName = `${bodyName}_made`;
  const edits: TextEdit[] = [];

  const meshdir = hasMeshdir(root);
  const path = designMeshPath(designId);
  const file = meshdir && path.startsWith(meshdir) ? path.slice(meshdir.length).replace(/^\//, '') : path;
  if (!find(root, 'mesh', meshName)) {
    const meshTag = `<mesh name="${meshName}" file="${file}" scale="0.001 0.001 0.001" inertia="exact"/>`;
    const asset = find(root, 'asset');
    if (asset && !asset.selfClosing) {
      edits.push({ start: asset.startEnd, end: asset.startEnd, text: `\n${indentOf(xml, asset)}  ${meshTag}` });
    } else {
      const world = find(root, 'worldbody');
      if (!world) throw new Error('robot.xml has no worldbody');
      const pad = indentOf(xml, world);
      edits.push({ start: world.start, end: world.start, text: `<asset>\n${pad}  ${meshTag}\n${pad}</asset>\n\n${pad}` });
    }
  }

  const mass = f(facts.massG / 1000);
  const existing = body.children.find((c) => c.tag === 'geom' && c.attrs.name === geomName);
  if (existing) {
    edits.push(setAttrs(xml, existing, { mesh: meshName, mass }));
  } else {
    for (const g of body.children) {
      // Only plain stand-in shapes are replaced. A geom with its own group is
      // there on purpose (a motor, a payload, an eye) and keeps its weight.
      if (g.tag !== 'geom' || g.attrs.group !== undefined || g.attrs.class || g.attrs.mesh) continue;
      if (g.attrs.name?.startsWith('motor_') || g.attrs.type === 'plane') continue;
      edits.push(setAttrs(xml, g, { mass: '0', density: null, group: '3' }));
    }
    const pad = indentOf(xml, body) + '  ';
    const geom =
      `<geom name="${geomName}" type="mesh" mesh="${meshName}" mass="${mass}" ` +
      `contype="0" conaffinity="0" group="1" rgba="${rgba}"/>`;
    edits.push({ start: body.startEnd, end: body.startEnd, text: `\n${pad}${geom}` });
  }
  return applyEdits(xml, edits);
}

/** Mesh files the model asks for, as project paths. */
export function meshPathsIn(xml: string): string[] {
  let root: XmlNode;
  try {
    root = parseXml(xml);
  } catch {
    return [];
  }
  const dir = hasMeshdir(root).replace(/\/?$/, (m) => (m || !hasMeshdir(root) ? m : '/'));
  const out: string[] = [];
  for (const n of walk(root)) if (n.tag === 'mesh' && n.attrs.file) out.push(dir + n.attrs.file);
  return out;
}
