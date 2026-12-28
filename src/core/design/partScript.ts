import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten';
import type { CadNode, ParamSpec } from './types';

const CPU_BUDGET_MS = 1500;
const MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;

/**
 * The `cad` API part scripts see. It only builds a plain JSON tree; the solid
 * modelling happens outside the sandbox. Units are millimetres and degrees.
 */
const CAD_PRELUDE = `
(function () {
  function n(v, what) {
    v = Number(v);
    if (!isFinite(v)) throw new Error(what + ' must be a number');
    return v;
  }
  function pos(v, what) {
    v = n(v, what);
    if (v <= 0) throw new Error(what + ' must be more than 0 (got ' + v + ')');
    return v;
  }
  function v3(v, what) {
    if (typeof v === 'number') return [v, v, v];
    if (!v || v.length !== 3) throw new Error(what + ' must be [x, y, z]');
    return [n(v[0], what), n(v[1], what), n(v[2], what)];
  }
  function pts(p, what) {
    if (!p || p.length < 3) throw new Error(what + ' needs at least 3 points');
    return p.map(function (q) { return [n(q[0], what), n(q[1], what)]; });
  }
  function list(args) {
    var out = [];
    for (var i = 0; i < args.length; i++) {
      if (Array.isArray(args[i])) out = out.concat(list(args[i]));
      else if (args[i]) out.push(args[i]);
    }
    return out;
  }
  function group(op, args) {
    var items = list(args);
    if (items.length === 0) throw new Error(op + ' needs at least one shape');
    return items.length === 1 && op !== 'hull' ? items[0] : { op: op, items: items };
  }
  function centering(c) {
    if (c === true) return [true, true, true];
    if (c === 'xy') return [true, true, false];
    return [false, false, false];
  }
  var cad = {
    // box([x, y, z], { center: true | 'xy', round: mm on the vertical edges })
    box: function (size, o) {
      o = o || {};
      var s = v3(size, 'box size').map(function (v) { return pos(v, 'box size'); });
      var r = Math.min(n(o.round || 0, 'round'), Math.min(s[0], s[1]) / 2 - 0.01);
      return { op: 'box', size: s, center: centering(o.center), round: Math.max(0, r) };
    },
    // cylinder({ d, h, d2?, center?, segments? }), axis along Z
    cylinder: function (o) {
      var r = pos(o.d, 'cylinder d') / 2;
      return { op: 'cylinder', r1: r, r2: o.d2 === undefined ? r : n(o.d2, 'cylinder d2') / 2,
        h: pos(o.h, 'cylinder h'), center: !!o.center, segments: o.segments ? n(o.segments, 'segments') : 0 };
    },
    sphere: function (o) { return { op: 'sphere', r: pos(o.d, 'sphere d') / 2, segments: o.segments || 0 }; },
    // extrude([[x, y], ...] counter-clockwise, height)
    extrude: function (points, h, o) {
      return { op: 'extrude', points: pts(points, 'extrude'), h: pos(h, 'extrude height'), center: !!(o && o.center) };
    },
    // revolve([[radius, z], ...]) around Z
    revolve: function (points, o) {
      return { op: 'revolve', points: pts(points, 'revolve'), segments: (o && o.segments) || 0 };
    },
    union: function () { return group('union', arguments); },
    subtract: function () { return group('subtract', arguments); },
    intersect: function () { return group('intersect', arguments); },
    hull: function () { return group('hull', arguments); },
    move: function (by, item) { return { op: 'move', by: v3(by, 'move'), item: cad.union(item) }; },
    turn: function (by, item) { return { op: 'turn', by: v3(by, 'turn'), item: cad.union(item) }; },
    mirror: function (normal, item) { return { op: 'mirror', normal: v3(normal, 'mirror'), item: cad.union(item) }; },
    // n copies of a shape spaced around the Z axis
    ring: function (count, d, item) {
      var out = [];
      for (var i = 0; i < count; i++) {
        out.push(cad.turn([0, 0, (360 / count) * i], cad.move([d / 2, 0, 0], item)));
      }
      return cad.union(out);
    },
    // one copy at each [x, y] or [x, y, z]
    at: function (points, item) {
      return cad.union(points.map(function (p) { return cad.move([p[0], p[1], p[2] || 0], item); }));
    }
  };
  globalThis.cad = cad;
  var s = 1;
  Math.random = function () { s = (s * 16807) % 2147483647; return s / 2147483647; };
  Date.now = function () { return 0; };
})();
`;

export interface PartScriptResult {
  params: Record<string, ParamSpec>;
  values: Record<string, number>;
  tree: CadNode;
  /** Degrees about X, Y, Z that lay the part in its printing position. */
  printTurn: [number, number, number];
}

/** Runs a part script in QuickJS and returns its parameters and shape tree. */
export async function runPartScript(
  script: string,
  overrides: Record<string, number>,
): Promise<PartScriptResult> {
  const QuickJS = await getQuickJS();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(1024 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + CPU_BUDGET_MS));
  const ctx = runtime.newContext();
  try {
    ctx.unwrapResult(ctx.evalCode(CAD_PRELUDE, 'cad.js')).dispose();
    ctx.unwrapResult(ctx.evalCode(script, 'part.js')).dispose();
    const overridesHandle = ctx.newString(JSON.stringify(overrides));
    ctx.setProp(ctx.global, '__overrides', overridesHandle);
    overridesHandle.dispose();
    const out = ctx.unwrapResult(
      ctx.evalCode(
        `(function () {
  if (typeof build !== 'function') throw new Error('the part script must define build(p, cad)');
  var specs = typeof params === 'object' && params ? params : {};
  var over = JSON.parse(__overrides);
  var clean = {}, values = {};
  Object.keys(specs).forEach(function (k) {
    var s = specs[k];
    var value = Number(s.value);
    if (!isFinite(value)) throw new Error('parameter "' + k + '" needs a numeric value');
    var min = isFinite(Number(s.min)) ? Number(s.min) : Math.min(0, value);
    var max = isFinite(Number(s.max)) ? Number(s.max) : Math.max(value * 3, 1);
    var step = Number(s.step) > 0 ? Number(s.step) : 1;
    clean[k] = { label: String(s.label || k), value: value, min: min, max: max, step: step, unit: s.unit ? String(s.unit) : undefined };
    var v = typeof over[k] === 'number' ? over[k] : value;
    values[k] = Math.min(max, Math.max(min, v));
  });
  var tree = build(Object.assign({}, values), cad);
  if (Array.isArray(tree)) tree = cad.union(tree);
  if (!tree || typeof tree.op !== 'string') throw new Error('build(p, cad) must return a shape');
  var turn = typeof printTurn === 'object' && printTurn && printTurn.length === 3 ? printTurn.map(Number) : [0, 0, 0];
  return JSON.stringify({ params: clean, values: values, tree: tree, printTurn: turn });
})()`,
        'run.js',
      ),
    );
    const json = ctx.getString(out);
    out.dispose();
    return JSON.parse(json) as PartScriptResult;
  } catch (e) {
    throw scriptError(e);
  } finally {
    ctx.dispose();
    runtime.dispose();
  }
}

function scriptError(e: unknown): Error {
  const message = e instanceof Error ? e.message : String(e);
  if (/interrupted/i.test(message)) {
    return new Error(`part script ran longer than ${CPU_BUDGET_MS} ms and was stopped`);
  }
  return new Error(message);
}
