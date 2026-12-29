/**
 * Obstacles: plain shapes with a few dimensions, written as ordinary MJCF. Each
 * one is a single top-level <body> in scene.xml, so a person can read it, edit
 * it by hand, or delete it. The file is the only record: `readObstacle` works
 * the dimensions back out of the text, and gives up (returns null) on anything
 * `renderObstacle` would not have written, so a hand-edited body is never
 * silently rewritten.
 *
 * Rotations are written as quaternions: the robot file owns <compiler>, so this
 * file cannot know whether a bare angle means degrees or radians.
 */
import type { XmlNode } from './mjcf';

export const OBSTACLE_SHAPES = ['box', 'ball', 'post', 'wall', 'ramp', 'steps', 'bump', 'patch', 'table'] as const;
export type ObstacleShape = (typeof OBSTACLE_SHAPES)[number];

/** Whole lengths in metres (not MuJoCo half sizes); `grip` is a friction coefficient. */
export type DimKey = 'length' | 'width' | 'height' | 'radius' | 'grip';

export interface ObstacleSpec {
  shape: ObstacleShape;
  name: string;
  /** Middle of its footprint, and the height of its underside. Metres. */
  pos: [number, number, number];
  /** Turned about the vertical, degrees, counter-clockwise from above. */
  turn: number;
  size: Partial<Record<DimKey, number>>;
  /** Loose: the robot can push it. */
  loose: boolean;
  /** Loose things only, kg. */
  mass: number;
  color: string;
}

export interface Dim {
  label: string;
  value: number;
  min: number;
  max: number;
}

export interface ShapeInfo {
  label: string;
  hint: string;
  dims: Partial<Record<DimKey, Dim>>;
  color: string;
  canMove: boolean;
  /** Placed loose unless asked otherwise. */
  loose: boolean;
  mass: number;
}

const dim = (label: string, value: number, min: number, max: number): Dim => ({ label, value, min, max });

/** Sizes suit robots that stand on a desk, like the ones Bionic makes. */
export const SHAPE_INFO: Record<ObstacleShape, ShapeInfo> = {
  box: {
    label: 'Box', hint: 'a crate or a block', color: '#b98a4e', canMove: true, loose: false, mass: 0.1,
    dims: { length: dim('Length', 0.08, 0.01, 1), width: dim('Width', 0.08, 0.01, 1), height: dim('Height', 0.08, 0.005, 1) },
  },
  ball: {
    label: 'Ball', hint: 'rolls when pushed', color: '#c9713f', canMove: true, loose: true, mass: 0.05,
    dims: { radius: dim('Radius', 0.03, 0.01, 0.2) },
  },
  post: {
    label: 'Post', hint: 'a can, a pole or a chair leg', color: '#5f7f93', canMove: true, loose: false, mass: 0.1,
    dims: { radius: dim('Radius', 0.025, 0.005, 0.2), height: dim('Height', 0.14, 0.01, 1) },
  },
  wall: {
    label: 'Wall', hint: 'stands across the way', color: '#8b9a96', canMove: false, loose: false, mass: 0,
    dims: { length: dim('Length', 0.4, 0.05, 3), width: dim('Thickness', 0.02, 0.005, 0.2), height: dim('Height', 0.12, 0.01, 1) },
  },
  ramp: {
    label: 'Ramp', hint: 'climbs from its near end to its far end', color: '#7c9a86', canMove: false, loose: false, mass: 0,
    dims: { length: dim('Length', 0.3, 0.05, 1.5), width: dim('Width', 0.3, 0.05, 1.5), height: dim('Height', 0.02, 0.005, 0.5) },
  },
  steps: {
    label: 'Steps', hint: 'three of them, going up', color: '#94877a', canMove: false, loose: false, mass: 0,
    dims: { length: dim('Length', 0.3, 0.06, 1.5), width: dim('Width', 0.3, 0.05, 1.5), height: dim('Height', 0.024, 0.006, 0.6) },
  },
  bump: {
    label: 'Bump', hint: 'a door sill or a cable', color: '#c2a14d', canMove: false, loose: false, mass: 0,
    dims: { width: dim('Width', 0.35, 0.05, 2), height: dim('Height', 0.005, 0.001, 0.03) },
  },
  patch: {
    label: 'Patch', hint: 'floor with its own grip: ice, tiles or carpet', color: '#8fb9cc', canMove: false, loose: false, mass: 0,
    dims: { length: dim('Length', 0.3, 0.05, 3), width: dim('Width', 0.3, 0.05, 3), grip: dim('Grip', 0.1, 0.02, 2) },
  },
  table: {
    label: 'Table', hint: 'open underneath', color: '#a4835d', canMove: false, loose: false, mass: 0,
    dims: { length: dim('Length', 0.4, 0.08, 2), width: dim('Width', 0.25, 0.08, 2), height: dim('Height', 0.22, 0.05, 1) },
  },
};

const STEP_COUNT = 3;
const PATCH_HEIGHT = 0.002;
const FAR = 20;
const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * Names the robots Bionic makes use for themselves. MuJoCo wants every name in
 * the whole model to differ, and the robot can be swapped under a scene.
 */
export const ROBOT_NAMES = new Set([
  'world', 'floor', 'key', 'cube', 'base', 'shoulder', 'upper_arm', 'forearm', 'palm', 'jaw', 'tool', 'trunk', 'chassis', 'neck', 'head', 'camera',
  ...['fl', 'fr', 'rl', 'rr'].flatMap((c) => [`thigh_${c}`, `shin_${c}`, `wheel_${c}`]),
  ...['left', 'right', 'front_left', 'front_right', 'rear_left', 'rear_right'].map((s) => `wheel_${s}`),
]);

export const isShape = (x: unknown): x is ObstacleShape => typeof x === 'string' && (OBSTACLE_SHAPES as readonly string[]).includes(x);

const round = (x: number, places: number) => Number(x.toFixed(places)) + 0;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function defaultSize(shape: ObstacleShape): Partial<Record<DimKey, number>> {
  return Object.fromEntries(Object.entries(SHAPE_INFO[shape].dims).map(([k, d]) => [k, d.value]));
}

/** What can be asked for: everything but the shape may be left out. `pos` null means "find a free spot". */
export interface ObstacleRequest {
  shape?: string;
  name?: string;
  pos?: number[];
  turn_deg?: number;
  size?: Record<string, number>;
  movable?: boolean;
  mass_kg?: number;
  color?: string;
}

/** Turns a request from the panel, the guide or an AI into a full spec, or says in words what is wrong with it. */
export function specFrom(req: ObstacleRequest, base?: ObstacleSpec): Omit<ObstacleSpec, 'name' | 'pos'> & { pos: [number, number, number] | null } {
  const wrong = (why: string): never => {
    throw new Error(`${req.name ?? base?.name ?? req.shape ?? 'obstacle'}: ${why}`);
  };
  const shape = base?.shape ?? req.shape;
  if (!isShape(shape)) return wrong(`unknown shape "${String(shape)}". Shapes: ${OBSTACLE_SHAPES.join(', ')}`);
  if (base && req.shape !== undefined && req.shape !== base.shape) return wrong(`is a ${base.shape}; remove it and add a ${req.shape} instead`);
  const info = SHAPE_INFO[shape];
  if (req.name !== undefined && (typeof req.name !== 'string' || !NAME.test(req.name))) wrong('names start with a letter and use letters, digits, _ and -');

  let pos: [number, number, number] | null = base ? [...base.pos] : null;
  if (req.pos !== undefined) {
    const p = req.pos;
    if (!Array.isArray(p) || p.length < 2 || p.length > 3 || !p.every((v) => finite(v) && Math.abs(v) <= FAR)) {
      return wrong(`pos is [x, y] or [x, y, z] in metres, at most ${FAR} from the middle`);
    }
    pos = [round(p[0], 4), round(p[1], 4), round(p[2] ?? base?.pos[2] ?? 0, 4)];
  }
  const size = base ? { ...base.size } : defaultSize(shape);
  if (req.size !== undefined) {
    if (typeof req.size !== 'object' || req.size === null || Array.isArray(req.size)) return wrong('size is an object of named lengths in metres');
    for (const [key, v] of Object.entries(req.size)) {
      if (!(key in info.dims)) return wrong(`a ${shape} has no "${key}". It takes ${Object.keys(info.dims).join(', ')}`);
      if (!finite(v) || v < 0.001 || v > FAR) return wrong(`${key} must be between 0.001 and ${FAR}`);
      size[key as DimKey] = round(v, 4);
    }
  }
  if (req.turn_deg !== undefined && !finite(req.turn_deg)) wrong('turn_deg must be a number');
  if (req.movable !== undefined && typeof req.movable !== 'boolean') wrong('movable must be true or false');
  if (req.movable && !info.canMove) wrong(`a ${shape} is always fixed. Only ${OBSTACLE_SHAPES.filter((s) => SHAPE_INFO[s].canMove).join(', ')} can move`);
  if (req.mass_kg !== undefined && !(finite(req.mass_kg) && req.mass_kg >= 0.001 && req.mass_kg <= 1000)) wrong('mass_kg must be between 0.001 and 1000');
  if (req.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(req.color))) wrong('color looks like "#b98a4e"');
  return {
    shape,
    pos,
    turn: round((((req.turn_deg ?? base?.turn ?? 0) % 360) + 360) % 360, 2),
    size,
    loose: req.movable ?? base?.loose ?? info.loose,
    mass: round(req.mass_kg ?? base?.mass ?? info.mass, 4),
    color: (req.color ?? base?.color ?? info.color).toLowerCase(),
  };
}

/** A number as MJCF text: no exponents, no trailing zeros, no "-0". */
function n(v: number): string {
  const s = v.toFixed(5).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

function rgba(hex: string, shade = 1): string {
  return `${[1, 3, 5].map((i) => n(Math.round((parseInt(hex.slice(i, i + 2), 16) / 255) * shade * 1000) / 1000)).join(' ')} 1`;
}

/** A bump is the top of a buried cylinder four times its height in radius, so wheels meet a slope and not a kerb. */
const bumpRadius = (height: number) => height * 4;

/** Half the size of its footprint before turning. */
function footprint(s: Pick<ObstacleSpec, 'shape' | 'size'>): [number, number] {
  const d = s.size as Record<DimKey, number>;
  if (s.shape === 'ball' || s.shape === 'post') return [d.radius, d.radius];
  if (s.shape === 'bump') {
    const r = bumpRadius(d.height);
    return [Math.sqrt(r * r - (r - d.height) ** 2), d.width / 2];
  }
  return [d.length / 2, d.width / 2];
}

/** Half the size of the upright rectangle it covers once turned, metres. */
export function reachOf(s: Pick<ObstacleSpec, 'shape' | 'size' | 'turn'>): [number, number] {
  const [a, b] = footprint(s);
  const t = (s.turn * Math.PI) / 180;
  const [c, d] = [Math.abs(Math.cos(t)), Math.abs(Math.sin(t))];
  return [a * c + b * d, a * d + b * c];
}

/** Loose things have their origin in their middle, so where the simulation says they are is where they are. */
function liftOf(s: Pick<ObstacleSpec, 'shape' | 'size'>): number {
  if (s.shape === 'box' || s.shape === 'post') return s.size.height! / 2;
  return s.shape === 'ball' ? s.size.radius! : 0;
}

/** One obstacle as an indented <body>, ready to go inside <worldbody>. */
export function renderObstacle(s: ObstacleSpec): string {
  const d = s.size as Record<DimKey, number>;
  const color = rgba(s.color);
  const loose = s.loose && SHAPE_INFO[s.shape].canMove;
  const mass = loose ? ` mass="${n(s.mass)}"` : '';
  const lines: string[] = loose ? [`<freejoint name="${s.name}_free"/>`] : [];
  // conaffinity 3 also meets the robot's thin limbs, which carry contype 2 so they ignore the robot itself.
  const geom = (part: string, attrs: string) => lines.push(`<geom name="${s.name}_${part}" ${attrs} conaffinity="3"/>`);
  const box = (l: number, w: number, h: number) => `type="box" size="${n(l / 2)} ${n(w / 2)} ${n(h / 2)}"`;

  switch (s.shape) {
    case 'box':
      geom('box', `${box(d.length, d.width, d.height)}${mass} rgba="${color}"`);
      break;
    case 'ball':
      // condim 6 gives rolling friction. Without it a ball never stops.
      geom('ball', `type="sphere" size="${n(d.radius)}"${mass} condim="6" friction="0.8 0.005 0.001" rgba="${color}"`);
      break;
    case 'post':
      geom('post', `type="cylinder" size="${n(d.radius)} ${n(d.height / 2)}"${mass} rgba="${color}"`);
      break;
    case 'wall':
      geom('wall', `${box(d.length, d.width, d.height)} pos="0 0 ${n(d.height / 2)}" rgba="${color}"`);
      break;
    case 'ramp': {
      // A slab whose top runs from the floor at one end to full height at the other.
      const angle = Math.atan2(d.height, d.length);
      const slab = Math.min(0.01, d.height / 2);
      const pos = `${n((Math.sin(angle) * slab) / 2)} 0 ${n(d.height / 2 - (Math.cos(angle) * slab) / 2)}`;
      geom('ramp', `${box(Math.hypot(d.length, d.height), d.width, slab)} pos="${pos}" quat="${n(Math.cos(angle / 2))} 0 ${n(-Math.sin(angle / 2))} 0" rgba="${color}"`);
      break;
    }
    case 'steps': {
      const run = d.length / STEP_COUNT;
      for (let i = 0; i < STEP_COUNT; i++) {
        const h = (d.height * (i + 1)) / STEP_COUNT;
        geom(`step${i + 1}`, `${box(run, d.width, h)} pos="${n(-d.length / 2 + run * (i + 0.5))} 0 ${n(h / 2)}" rgba="${rgba(s.color, 0.8 + 0.1 * i)}"`);
      }
      break;
    }
    case 'bump': {
      const r = bumpRadius(d.height);
      geom('bump', `type="cylinder" size="${n(r)} ${n(d.width / 2)}" pos="0 0 ${n(d.height - r)}" zaxis="0 1 0" rgba="${color}"`);
      break;
    }
    case 'patch':
      // Just proud of the floor. Priority makes its grip win over whatever stands on it.
      geom('patch', `${box(d.length, d.width, PATCH_HEIGHT)} pos="0 0 ${n(PATCH_HEIGHT / 2)}" priority="1" friction="${n(d.grip)} 0.005 0.0001" rgba="${color}"`);
      break;
    case 'table': {
      const top = Math.min(0.02, d.height / 5);
      const leg = Math.min(0.02, d.length / 6, d.width / 6);
      const [x, y, h] = [(d.length - leg) / 2, (d.width - leg) / 2, d.height - top];
      geom('table', `${box(d.length, d.width, top)} pos="0 0 ${n(d.height - top / 2)}" rgba="${color}"`);
      [[x, y], [-x, y], [x, -y], [-x, -y]].forEach(([lx, ly], i) => geom(`leg${i + 1}`, `${box(leg, leg, h)} pos="${n(lx)} ${n(ly)} ${n(h / 2)}" rgba="${rgba(s.color, 0.8)}"`));
      break;
    }
  }
  return [
    `    <body name="${s.name}" pos="${n(s.pos[0])} ${n(s.pos[1])} ${n(s.pos[2] + liftOf(s))}"${turnAttr(s.turn)}>`,
    ...lines.map((l) => `      ${l}`),
    '    </body>',
    '',
  ].join('\n');
}

export function turnQuat(turn: number): string {
  const half = (turn * Math.PI) / 360;
  return `${n(Math.cos(half))} 0 0 ${n(Math.sin(half))}`;
}
const turnAttr = (turn: number) => (turn === 0 ? '' : ` quat="${turnQuat(turn)}"`);

const numbers = (s: string | undefined) => (s ?? '').trim().split(/\s+/).map(Number);

/** Degrees about the vertical of a body that is only turned that way; 0 for anything else. */
export function turnIn(node: XmlNode): number {
  const [w, x, y, z] = numbers(node.attrs.quat);
  if (![w, x, y, z].every(Number.isFinite) || x !== 0 || y !== 0) return 0;
  return round((((2 * Math.atan2(z, w) * 180) / Math.PI) % 360 + 360) % 360, 2) % 360;
}

export function posIn(node: XmlNode): [number, number, number] {
  const p = numbers(node.attrs.pos);
  return p.length === 3 && p.every(Number.isFinite) ? [p[0], p[1], p[2]] : [0, 0, 0];
}

/** Reads a body back into the shape it was made from, or null if it was not made here or has been changed by hand. */
export function readObstacle(node: XmlNode, source: string): ObstacleSpec | null {
  const { name } = node.attrs;
  const geoms = node.children.filter((c) => c.tag === 'geom');
  if (node.tag !== 'body' || !name || geoms.length === 0) return null;
  const part = geoms[0].attrs.name?.slice(name.length + 1) ?? '';
  const shape = part === 'step1' ? 'steps' : part;
  if (!isShape(shape)) return null;
  const g = geoms[0].attrs;
  const [a, b, c] = numbers(g.size);
  const at = numbers(g.pos);
  const last = numbers((shape === 'steps' ? geoms[STEP_COUNT - 1] : geoms[0])?.attrs.rgba);
  const size: Partial<Record<DimKey, number>> = {};
  switch (shape) {
    case 'box': case 'wall': Object.assign(size, { length: 2 * a, width: 2 * b, height: 2 * c }); break;
    case 'ball': size.radius = a; break;
    case 'post': Object.assign(size, { radius: a, height: 2 * b }); break;
    case 'ramp': {
      const q = numbers(g.quat);
      const angle = 2 * Math.atan2(-q[2], q[0]);
      Object.assign(size, { length: 2 * a * Math.cos(angle), width: 2 * b, height: 2 * a * Math.sin(angle) });
      break;
    }
    case 'steps': Object.assign(size, { length: 2 * a * STEP_COUNT, width: 2 * b, height: 2 * numbers(geoms[STEP_COUNT - 1]?.attrs.size)[2] }); break;
    case 'bump': Object.assign(size, { width: 2 * b, height: a / 4 }); break;
    case 'patch': Object.assign(size, { length: 2 * a, width: 2 * b, grip: numbers(g.friction)[0] }); break;
    case 'table': Object.assign(size, { length: 2 * a, width: 2 * b, height: at[2] + c }); break;
  }
  if (![...Object.values(size), ...last].every(Number.isFinite)) return null;
  for (const k of Object.keys(size) as DimKey[]) size[k] = round(size[k]!, 4);
  const pos = posIn(node);
  const spec: ObstacleSpec = {
    shape, name, size,
    pos: [round(pos[0], 4), round(pos[1], 4), round(pos[2] - liftOf({ shape, size }), 4)],
    turn: turnIn(node),
    loose: node.children.some((x) => x.tag === 'freejoint'),
    mass: g.mass === undefined ? SHAPE_INFO[shape].mass : Number(g.mass),
    color: `#${last.slice(0, 3).map((v) => Math.min(255, Math.max(0, Math.round(v * 255))).toString(16).padStart(2, '0')).join('')}`,
  };
  const same = (s: string) => s.replace(/\s+/g, ' ').trim();
  return same(renderObstacle(spec)) === same(source.slice(node.start, node.end)) ? spec : null;
}

/** Seen from above: centre x, y and half sizes, metres. */
export type Rect = [number, number, number, number];

export type Side = 'front' | 'left' | 'right' | 'back';
export const SIDES: readonly Side[] = ['front', 'left', 'right', 'back'];
const BEARING: Record<Side, number> = { front: 0, left: 90, right: -90, back: 180 };

/** How a shape turns to face the robot from one side: ramps climb away from it, walls and tables stand across its way. */
export function facing(shape: ObstacleShape, side: Side = 'front'): number {
  if (shape === 'ball' || shape === 'post') return 0;
  const across = shape === 'wall' || shape === 'table' ? 90 : 0;
  return (BEARING[side] + across + 360) % 360;
}

/**
 * The nearest clear spot on one side of the robot, which stands at the middle
 * facing +x. Spots off to the side cost more than spots straight ahead, so a
 * few things in a row spread out instead of queueing.
 */
export function freeSpot(occupied: Rect[], half: [number, number], side: Side = 'front', gap = 0.08): [number, number] | null {
  const spots: { cost: number; x: number; y: number }[] = [];
  for (let ring = 3; ring <= 60; ring++) {
    const r = ring * 0.05;
    for (const off of [0, 30, -30, 60, -60, 90, -90]) {
      const a = ((BEARING[side] + off) * Math.PI) / 180;
      spots.push({ cost: r * (1 + Math.abs(off) / 45), x: round(Math.cos(a) * r, 2), y: round(Math.sin(a) * r, 2) });
    }
  }
  spots.sort((p, q) => p.cost - q.cost);
  const free = spots.find(({ x, y }) => !occupied.some(([ox, oy, hx, hy]) => Math.abs(ox - x) < hx + half[0] + gap && Math.abs(oy - y) < hy + half[1] + gap));
  return free ? [free.x, free.y] : null;
}
