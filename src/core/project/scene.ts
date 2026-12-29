/**
 * scene.xml: what stands around the robot. When it exists it is the model the
 * engine compiles, and it includes robot.xml; when it does not, the robot
 * stands on a bare floor. The robot file never knows, so robots and scenes can
 * be swapped independently.
 */
import { environmentById, ENVIRONMENTS, environmentXml, sceneXml } from './environments';
import { applyEdits, parseXml, setAttrs, walk, type XmlNode } from './mjcf';
import {
  facing, freeSpot, posIn, reachOf, readObstacle, renderObstacle, ROBOT_NAMES, SIDES, specFrom, turnIn, turnQuat,
  type ObstacleRequest, type ObstacleSpec, type Rect, type Side,
} from './obstacles';

export const SCENE_PATH = 'scene.xml';
const ROBOT_PATH = 'robot.xml';

/** What the engine compiles for these files, with or without a scene. */
export function modelSource(files: Record<string, string>, assets: Record<string, Uint8Array> = {}): { modelXml: string; assets: Record<string, Uint8Array> } {
  const robot = files[ROBOT_PATH] ?? '';
  const scene = files[SCENE_PATH];
  if (scene === undefined) return { modelXml: robot, assets };
  return { modelXml: scene, assets: { ...assets, [ROBOT_PATH]: new TextEncoder().encode(robot) } };
}

export interface SceneObject {
  name: string;
  pos: [number, number, number];
  turn: number;
  movable: boolean;
  /** Null for things written by hand: they can be moved, turned and removed, not resized. */
  spec: ObstacleSpec | null;
}

function placed(root: XmlNode): XmlNode[] {
  const out: XmlNode[] = [];
  for (const top of root.children) {
    for (const world of top.children) {
      if (world.tag !== 'worldbody') continue;
      out.push(...world.children.filter((c) => (c.tag === 'body' || c.tag === 'geom') && c.attrs.name));
    }
  }
  return out;
}

/** Everything standing around the robot. An unreadable file has nothing in it. */
export function sceneObjects(xml: string | undefined): SceneObject[] {
  if (!xml) return [];
  let root: XmlNode;
  try {
    root = parseXml(xml);
  } catch {
    return [];
  }
  return placed(root).map((node) => {
    const spec = readObstacle(node, xml);
    return {
      name: node.attrs.name,
      pos: spec?.pos ?? posIn(node),
      turn: spec?.turn ?? turnIn(node),
      movable: node.children.some((c) => c.tag === 'freejoint' || (c.tag === 'joint' && c.attrs.type === 'free')),
      spec,
    };
  });
}

/** The ready-made environment a scene started from. */
export function environmentOf(xml: string | undefined): string | null {
  const id = /<mujoco\s+model="([^"]*)"/.exec(xml ?? '')?.[1];
  return id && environmentById(id) ? id : null;
}

export interface SceneEdit {
  /** Start again from a ready-made environment, or from an empty floor. */
  preset?: string;
  remove?: string[];
  change?: ObstacleRequest[];
  /** Without a `pos`, something goes to the nearest free spot on `side` of the robot. */
  add?: (ObstacleRequest & { side?: string })[];
  /** Replaces the whole scene file, for what the shapes can't express. */
  mjcf?: string;
}

export interface ScenePlan {
  /** New text of scene.xml; null means a bare floor. */
  xml: string | null;
  added: string[];
}

function objectNamed(xml: string, name: string): XmlNode {
  const all = placed(parseXml(xml));
  const node = all.find((o) => o.attrs.name === name);
  if (!node) throw new Error(`there is no "${name}" around the robot. There is: ${all.map((o) => o.attrs.name).join(', ') || 'nothing yet'}`);
  return node;
}

/** The whole lines an element sits on, so removing it leaves no gap. */
function linesOf(xml: string, node: XmlNode): { start: number; end: number } {
  const line = xml.lastIndexOf('\n', node.start - 1) + 1;
  if (xml.slice(line, node.start).trim() !== '' || xml[node.end] !== '\n') return { start: node.start, end: node.end };
  return { start: line, end: node.end + 1 };
}

function changed(xml: string, req: ObstacleRequest): string {
  const node = objectNamed(xml, String(req.name));
  const old = readObstacle(node, xml);
  if (old) {
    const next = specFrom(req, old);
    return applyEdits(xml, [{ ...linesOf(xml, node), text: renderObstacle({ ...next, name: old.name, pos: next.pos ?? old.pos }) }]);
  }
  const other = Object.keys(req).filter((k) => !['name', 'pos', 'turn_deg'].includes(k));
  if (other.length > 0) throw new Error(`${node.attrs.name} was written by hand, so only its place and turn can be changed here, not ${other.join(', ')}`);
  const at = posIn(node);
  const { pos, turn } = specFrom({ ...req, shape: 'box' });
  return applyEdits(xml, [
    setAttrs(xml, node, {
      ...(pos ? { pos: `${pos[0]} ${pos[1]} ${req.pos!.length > 2 ? pos[2] : at[2]}` } : {}),
      ...(req.turn_deg !== undefined ? { quat: turnQuat(turn), euler: null, axisangle: null, zaxis: null, xyaxes: null } : {}),
    }),
  ]);
}

function inserted(xml: string, body: string): string {
  const world = parseXml(xml).children.flatMap((c) => c.children).filter((c) => c.tag === 'worldbody').at(-1);
  if (world && !world.selfClosing) {
    const close = xml.lastIndexOf('</', world.end - 1);
    const line = xml.lastIndexOf('\n', close - 1) + 1;
    const at = xml.slice(line, close).trim() === '' ? line : close;
    return xml.slice(0, at) + body + xml.slice(at);
  }
  const end = xml.lastIndexOf('</mujoco>');
  if (end === -1) throw new Error('scene.xml has no </mujoco>, so nothing can be added to it');
  return `${xml.slice(0, end)}  <worldbody>\n${body}  </worldbody>\n${xml.slice(end)}`;
}

/** True once nothing but the include is left: the bare robot says the same with one file less. */
function isBare(xml: string): boolean {
  const top = parseXml(xml).children[0];
  return !top || top.children.every((c) => c.tag === 'include' || (c.tag === 'worldbody' && c.children.length === 0));
}

function checkWhole(xml: string): void {
  let root: XmlNode;
  try {
    root = parseXml(xml);
  } catch (e) {
    throw new Error(`the scene is not valid XML: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (![...walk(root)].some((c) => c.tag === 'include' && c.attrs.file === ROBOT_PATH)) {
    throw new Error('a scene must contain <include file="robot.xml"/>, or the robot is not in it');
  }
  const owned = [...walk(root)].find((c) => c.tag === 'option' || c.tag === 'compiler');
  if (owned) throw new Error(`<${owned.tag}> belongs in robot.xml: the robot must behave the same in every environment`);
}

/**
 * Works out the new scene file. Pure text in, text out; the caller compiles it
 * before saving. `occupied` is where things stand at the start of a run, robot
 * included, for whatever is added without a place of its own.
 */
export function planScene(files: Record<string, string>, edit: SceneEdit, occupied: Rect[] = []): ScenePlan {
  let xml: string | null = files[SCENE_PATH] ?? null;
  if (edit.mjcf !== undefined) {
    checkWhole(edit.mjcf);
    xml = edit.mjcf;
  } else if (edit.preset !== undefined) {
    const env = environmentById(edit.preset);
    if (!env && edit.preset !== 'empty') throw new Error(`there is no environment "${edit.preset}". There is: empty, ${ENVIRONMENTS.map((e) => e.id).join(', ')}`);
    xml = env ? environmentXml(env) : null;
  }
  for (const name of edit.remove ?? []) {
    const node = objectNamed(xml ?? sceneXml('scene', ''), name);
    xml = applyEdits(xml!, [{ ...linesOf(xml!, node), text: '' }]);
  }
  for (const req of edit.change ?? []) xml = changed(xml ?? sceneXml('scene', ''), req);

  const added: string[] = [];
  const taken = [...occupied];
  for (const { side, ...req } of edit.add ?? []) {
    const spec = specFrom(req);
    if (side !== undefined && !SIDES.includes(side as Side)) throw new Error(`side is one of ${SIDES.join(', ')}`);
    const used = new Set(ROBOT_NAMES);
    for (const text of [files[ROBOT_PATH] ?? '', xml ?? '']) for (const m of text.matchAll(/\sname\s*=\s*["']([^"']*)["']/g)) used.add(m[1]);
    let name = req.name;
    if (name === undefined) for (let k = 1; name === undefined || used.has(name); k++) name = `${spec.shape}_${k}`;
    else if (used.has(name)) throw new Error(`the name "${name}" is already used, or kept for a robot. Pick another`);
    if (!spec.pos && req.turn_deg === undefined) spec.turn = facing(spec.shape, side as Side | undefined);
    const half = reachOf(spec);
    let pos = spec.pos;
    if (!pos) {
      const spot = freeSpot(taken, half, side as Side | undefined);
      if (!spot) throw new Error('there is no free spot near the robot; take something away first, or give a pos');
      pos = [...spot, 0];
    }
    taken.push([pos[0], pos[1], ...half]);
    xml = inserted(xml ?? sceneXml('scene', ''), renderObstacle({ ...spec, name, pos }));
    added.push(name);
  }
  return { xml: xml !== null && edit.mjcf === undefined && isBare(xml) ? null : xml, added };
}

/** Pairs that start inside each other, where at least one of the two is around the robot and one can move or is the robot. */
export function clashesIn(overlaps: { a: string; b: string }[], xml: string | undefined): string[] {
  const objects = new Map(sceneObjects(xml).map((o) => [o.name, o]));
  const out: string[] = [];
  for (const { a, b } of overlaps) {
    const [x, y] = [objects.get(a), objects.get(b)];
    if (x && y) {
      if (x.movable || y.movable) out.push(`${a} starts inside ${b}`);
    } else if (x || y) out.push(`${x ? a : b} starts inside the robot`);
  }
  return [...new Set(out)];
}
