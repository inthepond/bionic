import type { PartCategory, PartRecord } from '../../catalog/types';
import { find, parseXml, walk, type XmlNode } from '../project/mjcf';
import type { RobotManifest } from '../project/manifest';

export type SlotFacet = 'structure' | 'actuator' | 'sensor' | 'gripper' | 'compute' | 'power';

/**
 * Where a piece of the robot comes from right now:
 *   open     nothing chosen yet
 *   buy      a catalog part is chosen
 *   blocked  a part is chosen but the builder cannot get it
 *   make     a design exists for it
 *   have     bought or printed, on the desk
 */
export type SlotState = 'open' | 'buy' | 'blocked' | 'make' | 'have';

export interface Slot {
  key: string;
  facet: SlotFacet;
  name: string;
  /** Plain words for the list: "Upper arm", "Elbow motor". */
  label: string;
  /** MJCF body this piece belongs to, for highlighting it in the view. */
  body: string | null;
  state: SlotState;
  partId: string | null;
  designId: string | null;
  /** The model ships its own mesh for this piece (imported robots). */
  meshFiles: string[];
}

export const FACET_CATEGORY: Record<Exclude<SlotFacet, 'structure'>, PartCategory> = {
  actuator: 'actuation',
  compute: 'compute',
  power: 'power',
  gripper: 'end-effector',
  sensor: 'sensing',
};

export function humanName(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  const expanded = words.replace(/\bfl\b/, 'front left').replace(/\bfr\b/, 'front right').replace(/\brl\b/, 'rear left').replace(/\brr\b/, 'rear right');
  return expanded.charAt(0).toUpperCase() + expanded.slice(1);
}

interface RobotBody {
  node: XmlNode;
  name: string;
}

/** Bodies that are part of the robot: anything carrying an actuated joint, or attached to one. */
export function robotBodies(root: XmlNode): RobotBody[] {
  const driven = new Set<string>();
  const actuator = find(root, 'actuator');
  for (const a of actuator?.children ?? []) if (a.attrs.joint) driven.add(a.attrs.joint);
  const isDriven = (body: XmlNode): boolean => {
    for (const n of walk(body)) if (n.tag === 'joint' && n.attrs.name && driven.has(n.attrs.name)) return true;
    return false;
  };
  const out: RobotBody[] = [];
  const collect = (body: XmlNode) => {
    if (body.attrs.name) out.push({ node: body, name: body.attrs.name });
    for (const c of body.children) if (c.tag === 'body') collect(c);
  };
  const world = find(root, 'worldbody');
  for (const b of world?.children ?? []) if (b.tag === 'body' && isDriven(b)) collect(b);
  return out;
}

function bodyOfJoint(root: XmlNode, joint: string): string | null {
  for (const n of walk(root)) {
    if (n.tag === 'joint' && n.attrs.name === joint) return n.parent?.attrs.name ?? null;
  }
  return null;
}

/** The body a motor is bolted to: the parent of the one it turns. */
function mountBody(root: XmlNode, joint: string): string | null {
  for (const n of walk(root)) {
    if (n.tag === 'geom' && n.attrs.name === `motor_${joint}`) return n.parent?.attrs.name ?? null;
  }
  return bodyOfJoint(root, joint);
}

/** Meshes a body shows that are not bionic's own designs. */
function vendoredMeshes(root: XmlNode, body: XmlNode): string[] {
  const files: string[] = [];
  for (const g of body.children) {
    if (g.tag !== 'geom' || !g.attrs.mesh) continue;
    if (/collision/i.test(g.attrs.class ?? '') || /motor/i.test(g.attrs.class ?? '') || /_motor/i.test(g.attrs.mesh)) continue;
    const asset = find(root, 'mesh', g.attrs.mesh);
    const file = asset?.attrs.file;
    if (file && !file.includes('made_') && !files.includes(file)) files.push(file);
  }
  return files;
}

/** Every piece the robot in this MJCF needs, and where each one stands. */
export function deriveSlots(xml: string, manifest: RobotManifest): Slot[] {
  let root: XmlNode;
  try {
    root = parseXml(xml);
  } catch {
    return [];
  }
  const slots: Slot[] = [];
  const seen = new Set<string>();
  const push = (facet: SlotFacet, name: string, label: string, body: string | null, meshFiles: string[] = []) => {
    const key = `${facet}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    const partId = manifest.assignments[key] ?? null;
    const designId = manifest.designs[key] ?? null;
    const status = manifest.status[key];
    const chosen = partId !== null || designId !== null || meshFiles.length > 0;
    let state: SlotState = 'open';
    if (chosen && status === 'have') state = 'have';
    else if (partId !== null) state = status === 'unavailable' ? 'blocked' : 'buy';
    else if (chosen) state = 'make';
    slots.push({ key, facet, name, label, body, state, partId, designId, meshFiles });
  };

  const bodies = robotBodies(root);
  for (const { node, name } of bodies) {
    const hasShape = node.children.some((c) => c.tag === 'geom');
    if (hasShape) push('structure', name, humanName(name), name, vendoredMeshes(root, node));
  }
  const actuators = find(root, 'actuator')?.children ?? [];
  for (const a of actuators) {
    const name = a.attrs.name;
    if (!name) continue;
    push('actuator', name, `${humanName(name)} motor`, a.attrs.joint ? mountBody(root, a.attrs.joint) : null);
  }
  for (const n of walk(root)) {
    if (n.tag === 'camera' && n.attrs.name && n.parent?.tag === 'body') {
      push('sensor', n.attrs.name, humanName(n.attrs.name), n.parent.attrs.name ?? null);
    }
  }
  for (const s of find(root, 'sensor')?.children ?? []) {
    if ((s.tag === 'gyro' || s.tag === 'accelerometer') && s.attrs.site) {
      const site = find(root, 'site', s.attrs.site);
      push('sensor', s.attrs.site, 'Motion sensor', site?.parent?.attrs.name ?? null);
    }
  }
  if (actuators.length > 0) {
    push('compute', 'main', 'Controller', null);
    push('power', 'main', 'Power supply', null);
  }
  // Slots the project declares by hand (extra regulators, a bought gripper, ...).
  for (const key of [...Object.keys(manifest.assignments), ...Object.keys(manifest.designs)].sort()) {
    const facet = key.slice(0, key.indexOf(':')) as SlotFacet;
    const name = key.slice(key.indexOf(':') + 1);
    if (!name || seen.has(key)) continue;
    if (facet in FACET_CATEGORY && facet !== 'actuator') push(facet, name, humanName(name), null);
  }
  return slots;
}

export interface ShoppingLine {
  part: PartRecord;
  count: number;
  slots: Slot[];
  /** null when no source states a price. */
  subtotalUsd: number | null;
}

export function shoppingList(slots: Slot[], parts: PartRecord[]): { lines: ShoppingLine[]; totalUsd: number; unpriced: number } {
  const byPart = new Map<string, Slot[]>();
  for (const s of slots) if (s.partId) byPart.set(s.partId, [...(byPart.get(s.partId) ?? []), s]);
  const lines: ShoppingLine[] = [];
  let totalUsd = 0;
  let unpriced = 0;
  for (const [id, group] of [...byPart.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const part = parts.find((p) => p.id === id);
    if (!part) continue;
    const subtotalUsd = part.priceUsd === undefined ? null : part.priceUsd * group.length;
    if (subtotalUsd === null) unpriced += group.length;
    else totalUsd += subtotalUsd;
    lines.push({ part, count: group.length, slots: group, subtotalUsd });
  }
  return { lines, totalUsd: Math.round(totalUsd * 100) / 100, unpriced };
}
