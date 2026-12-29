/**
 * How the built-in guide understands requests about what stands around the
 * robot. Rules, not a model: it either recognises a place or a shape it can
 * make, or says nothing and lets the other rules have a go.
 */
import { SHAPE_INFO, type DimKey, type ObstacleRequest, type ObstacleShape, type Side } from '../project/obstacles';
import type { SceneEdit, SceneObject } from '../project/scene';

/** What the panel's own text box puts in front, so everyone who reads it knows what it is about. */
export const AROUND = 'Put this around the robot:';

const PLACES: [string, string, RegExp][] = [
  ['obstacle-course', 'on the obstacle course', /\b(obstacle|assault) course\b/],
  ['maze', 'in the maze', /\b(maze|labyrinth)\b/],
  ['rough-ground', 'on rough ground', /\b(rough|bumpy|uneven|rocky)\s+(ground|terrain|floor|surface)\b|\bterrain\b/],
  ['warehouse', 'in the warehouse', /\bwarehouse\b/],
  ['desk', 'on a cluttered desk', /\b(cluttered|messy|busy|untidy)\s+(desk|table)\b/],
  ['room', 'in the living room', /\b(living ?room|bedroom|furniture|sofa)\b|\b(in|into) (a|the|my) (room|house|home)\b/],
];

const SHAPES: [ObstacleShape, RegExp][] = [
  ['ramp', /\b(ramps?|slopes?|inclines?)\b/],
  ['steps', /\b(steps|stairs?|staircase)\b/],
  ['wall', /\b(walls?|fences?|barriers?)\b/],
  ['bump', /\b(bumps?|sills?|thresholds?|cables?)\b/],
  ['patch', /\b(ice|icy|slippery|puddles?|carpet|rug)\b/],
  ['ball', /\b(balls?|marbles?)\b/],
  ['post', /\b(posts?|poles?|pillars?|columns?|cones?)\b/],
  ['table', /\b(?<!on the |on a |over the )(tables?|bench)\b/],
  ['box', /\b(box|boxes|crates?|blocks?|parcels?|bricks?)\b/],
];

const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, couple: 2, few: 3, some: 3, several: 4, many: 6, lots: 6,
};
const MOST = 8;

function countBefore(text: string, at: number, plural: boolean): number {
  // "A 5 cm box" is one box.
  const words = text.replace(LENGTH, (m) => ' '.repeat(m.length)).slice(0, at).trim().split(/\s+/).slice(-4).reverse();
  for (const w of words) {
    if (/^\d+$/.test(w)) return Math.min(MOST, Math.max(1, Number(w)));
    if (w in NUMBERS) return NUMBERS[w];
    if (/^(and|with|then|or|the)$|[,.;]$/.test(w)) break;
  }
  return plural ? 3 : 1;
}

const LENGTH = /(\d+(?:\.\d+)?)\s*(mm|cm|m|in|millimet\w*|centimet\w*|met(?:er|re)s?|inch(?:es)?)\b\s*(in front|ahead|away|from|to the|behind|high|tall|long|wide)?/g;

/** Lengths in the text, in metres, each with what it measures. */
function lengths(text: string): { metres: number; of: 'far' | 'height' | 'length' | 'width' | 'size' }[] {
  const unit: Record<string, number> = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254 };
  return [...text.matchAll(LENGTH)].map((m) => {
    const u = m[2].startsWith('mm') || m[2].startsWith('mil') ? 'mm' : m[2].startsWith('c') ? 'cm' : m[2].startsWith('in') ? 'in' : 'm';
    const what = m[3] ?? '';
    return { metres: Number(m[1]) * unit[u], of: /high|tall/.test(what) ? 'height' : what === 'long' ? 'length' : what === 'wide' ? 'width' : what ? 'far' : 'size' };
  });
}

function sizeFor(shape: ObstacleShape, text: string): Record<string, number> {
  const dims = SHAPE_INFO[shape].dims;
  const size: Record<string, number> = {};
  const put = (key: DimKey, metres: number) => {
    const d = dims[key];
    if (d) size[key] = Math.min(d.max, Math.max(d.min, metres));
  };
  const scale = /\b(tiny|small|little|low)\b/.test(text) ? 0.6 : /\b(big|large|huge|tall|high|steep)\b/.test(text) ? 1.6 : 1;
  if (scale !== 1) for (const [k, d] of Object.entries(dims)) if (k === 'height' || k === 'radius' || shape === 'box') put(k as DimKey, d.value * scale);
  for (const { metres, of } of lengths(text)) {
    if (of === 'far') continue;
    if (of !== 'size') put(of, metres);
    else if (shape === 'box') for (const k of ['length', 'width', 'height'] as const) put(k, metres);
    else if (shape === 'ball') put('radius', metres / 2);
    else if (shape === 'patch') for (const k of ['length', 'width'] as const) put(k, metres);
    else put('height', metres);
  }
  if (shape === 'patch') put('grip', /\b(carpet|rug)\b/.test(text) ? 1.2 : /\bpuddle/.test(text) ? 0.25 : 0.05);
  return size;
}

export interface SceneRequest {
  edit: SceneEdit;
  /** What was done, as the start of a reply. */
  said: string;
}

const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const plain = (name: string) => name.replace(/_/g, ' ');
const WHERE: Record<Side, string> = { front: 'in front of the robot', left: 'to its left', right: 'to its right', back: 'behind it' };

/**
 * Reads a request, lower case. Null means it is not about surroundings;
 * `blind` means it asks the robot to react to obstacles it cannot sense.
 */
export function sceneRequest(raw: string, now: SceneObject[]): SceneRequest | 'blind' | null {
  const prefix = AROUND.toLowerCase();
  const direct = raw.startsWith(prefix);
  const text = direct ? raw.slice(prefix.length).trim() : raw;
  const found = SHAPES.flatMap(([shape, re]) => {
    const m = re.exec(text);
    return m ? [{ shape, word: m[0], at: m.index }] : [];
  }).sort((a, b) => a.at - b.at);
  const obstacles = /\bobstacles?\b/.exec(text);
  const place = PLACES.find(([, , re]) => re.test(text));

  if (/\b(avoid|dodge|detect|see|sense|steer around|go around|find (its|the) way|solve)\b/.test(text) && (obstacles || place || found.length > 0)) return 'blind';

  // --- take things away
  if (/\b(remove|delete|clear|take away|take out|get rid of|no more|empty)\b/.test(text)) {
    if (now.length === 0 || /\b(motor|part|gripper|leg|wheel)s?\b/.test(text)) return null;
    const some = now.filter((o) => text.includes(plain(o.name)) || found.some((f) => f.shape === o.spec?.shape));
    const all = /\b(everything|all|obstacles|environment|surroundings|scene|around|floor)\b/.test(text) || place;
    if (some.length > 0 && !/\b(everything|obstacles|environment|surroundings|scene)\b/.test(text)) {
      return { edit: { remove: some.map((o) => o.name) }, said: `Took away ${list(some.map((o) => plain(o.name)))}.` };
    }
    return all ? { edit: { preset: 'empty' }, said: 'The floor is empty again.' } : null;
  }

  // --- change something that is there
  const resize = /\b(bigger|larger|higher|taller|steeper|longer|wider|smaller|lower|shallower|flatter|shorter|narrower)\b/.exec(text)?.[1];
  if (resize) {
    const which = now.filter((o) => o.spec && (text.includes(plain(o.name)) || found.some((f) => f.shape === o.spec!.shape)));
    if (which.length === 0) return null;
    const up = /bigger|larger|higher|taller|steeper|longer|wider/.test(resize);
    const change = which.map((o): ObstacleRequest => {
      const { shape, size } = o.spec!;
      const keys = (/longer/.test(resize) || (resize === 'shorter' && shape !== 'post') ? ['length'] : /wider|narrower/.test(resize) ? ['width', 'radius'] : /bigger|larger|smaller/.test(resize) ? ['length', 'width', 'height', 'radius'] : ['height', 'radius']) as DimKey[];
      const next = Object.fromEntries(keys.flatMap((k) => {
        const d = SHAPE_INFO[shape].dims[k];
        return d && size[k] !== undefined ? [[k, Number(Math.min(d.max, Math.max(d.min, size[k] * (up ? 1.4 : 0.7))).toFixed(4))]] : [];
      }));
      return { name: o.name, size: next };
    });
    return { edit: { change }, said: `Made ${list(which.map((o) => plain(o.name)))} ${resize}.` };
  }

  // --- a whole place
  if (place) return { edit: { preset: place[0] }, said: `The robot is now ${place[1]}.` };

  // --- single things
  const aPart = /\b(design|print|enclosure|bracket|mount|case|electronics|thick\w*|thin\w*|infill)\b/.test(text);
  const puts = /\b(add|put|place|drop|surround|throw|set up|give it|give the|in front|in its way|behind (it|the)|climbs?|cross(es)?|push(es)?|drives? (up|over|into)|walks? (up|over|into)|try|test it)\b/.test(text);
  const makes = /\b(make|build|create|want|need)\b/.test(text) && !found.some((f) => f.shape === 'box');
  const gait = /\b(its|take|bigger|longer|shorter|faster|slower)\s+(\w+\s+)?steps\b/.test(text);
  if (!direct && (aPart || gait || !(puts || makes))) return null;
  if (found.length === 0 && !obstacles) return null;

  const around = /\b(around|everywhere|all sides|surround)\b/.test(text);
  const side: Side = /\bbehind\b/.test(text) ? 'back' : /\bleft\b/.test(text) ? 'left' : /\bright\b/.test(text) ? 'right' : 'front';
  const far = lengths(text).find((l) => l.of === 'far')?.metres;
  const loose = /\b(push\w*|shov\w*|kick\w*|knock\w*|loose|movable|moveable|light)\b/.test(text);
  const wanted: { shape: ObstacleShape; count: number }[] = found.map(({ shape, word, at }) => ({
    shape, count: shape === 'patch' || shape === 'steps' ? 1 : countBefore(text, at, /s$/.test(word)),
  }));
  if (found.length === 0 && obstacles) {
    const n = countBefore(text, obstacles.index, /s$/.test(obstacles[0]));
    const mix: ObstacleShape[] = ['box', 'post', 'wall'];
    for (let i = 0; i < Math.min(n, mix.length); i++) wanted.push({ shape: mix[i], count: Math.ceil((n - i) / mix.length) });
  }
  const add: NonNullable<SceneEdit['add']> = [];
  for (const { shape, count } of wanted) {
    const size = sizeFor(shape, text);
    for (let i = 0; i < count && add.length < 12; i++) {
      const s: Side = around ? (['front', 'left', 'right', 'back'] as const)[add.length % 4] : side;
      add.push({
        shape, side: s,
        ...(Object.keys(size).length > 0 ? { size } : {}),
        ...(loose && SHAPE_INFO[shape].canMove ? { movable: true } : {}),
        // An exact distance only makes sense for one thing.
        ...(far !== undefined && wanted.length === 1 && count === 1 ? { pos: { front: [far, 0], left: [0, far], right: [0, -far], back: [-far, 0] }[s] } : {}),
      });
    }
  }
  const words = wanted.map(({ shape, count }) => {
    const one = shape === 'steps' ? 'some steps' : shape === 'patch' ? (/\b(carpet|rug)\b/.test(text) ? 'a patch of carpet' : 'a slippery patch') : `a ${shape}`;
    return count === 1 ? one : `${count} ${shape === 'box' ? 'boxes' : `${shape}s`}`;
  });
  return { edit: { add }, said: `Put ${list(words)} ${around ? 'around the robot' : WHERE[side]}.` };
}
