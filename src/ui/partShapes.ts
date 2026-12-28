import { boxSolid, tubeSolid, type AsciiSolid } from '../core/ascii/render';
import { dimensionsMm, motorBody } from '../catalog/specs';
import type { PartRecord } from '../catalog/types';
import type { GeomMeta } from '../core/sim/engine';


/** mjtGeom values the simulation uses for plain shapes. */
const SPHERE = 2;
const CAPSULE = 3;
const ELLIPSOID = 4;
const BOX = 6;
const MESH = 7;
const COLLISION_GROUP = 3;

/** A shape spun around Z from [radius, height] points. */
function lathe(profile: [number, number][], n = 20): AsciiSolid {
  const vertices: number[] = [];
  const triangles: number[] = [];
  for (const [r, z] of profile) {
    for (let i = 0; i < n; i++) vertices.push(r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), z);
  }
  for (let k = 0; k + 1 < profile.length; k++) {
    for (let i = 0; i < n; i++) {
      const a = k * n + i;
      const b = k * n + ((i + 1) % n);
      triangles.push(a, b, b + n, a, b + n, a + n);
    }
  }
  return { vertices, triangles };
}

function shapeOf(g: GeomMeta): AsciiSolid {
  if (g.type === MESH && g.mesh) return { vertices: g.mesh.vertices, triangles: g.mesh.faces };
  const [a, b, c] = g.size;
  if (g.type === BOX) return boxSolid([2 * a, 2 * b, 2 * c]);
  const arc = (from: number, to: number, lift: number): [number, number][] =>
    Array.from({ length: 7 }, (_, i) => {
      const t = from + ((to - from) * i) / 6;
      return [a * Math.cos(t), a * Math.sin(t) + lift];
    });
  const quarter = Math.PI / 2;
  if (g.type === SPHERE) return lathe(arc(-quarter, quarter, 0));
  if (g.type === CAPSULE) return lathe([...arc(-quarter, 0, -b), ...arc(0, quarter, b)]);
  if (g.type === ELLIPSOID) {
    const ball = lathe(arc(-quarter, quarter, 0));
    return { ...ball, vertices: Array.from(ball.vertices, (v, i) => v * [1, b / a, c / a][i % 3]) };
  }
  return lathe([[0, -b], [a, -b], [a, b], [0, b]]);
}

/**
 * One piece of the robot exactly as the simulation has it, in millimetres:
 * what a piece looks like before anyone has designed it, or when it came with
 * a robot model.
 */
export function bodySolids(scene: GeomMeta[], body: string, xpos: ArrayLike<number>, xmat: ArrayLike<number>): AsciiSolid[] {
  const out: AsciiSolid[] = [];
  scene.forEach((g, n) => {
    if (g.body !== body || g.group === COLLISION_GROUP || g.name.startsWith('motor_')) return;
    const local = shapeOf(g);
    const vertices = new Float32Array(local.vertices.length);
    const p = n * 3;
    const m = n * 9;
    for (let i = 0; i < vertices.length; i += 3) {
      const [x, y, z] = [local.vertices[i], local.vertices[i + 1], local.vertices[i + 2]];
      for (let k = 0; k < 3; k++) vertices[i + k] = 1000 * (xpos[p + k] + xmat[m + 3 * k] * x + xmat[m + 3 * k + 1] * y + xmat[m + 3 * k + 2] * z);
    }
    out.push({ vertices, triangles: local.triangles });
  });
  return out;
}

/**
 * Simple outlines for parts bionic does not make. Where the record states a
 * size the outline has that size; otherwise it is only a picture of the kind
 * of thing it is, and the studio says so.
 */
export function outlineOf(part: PartRecord): { solids: AsciiSolid[]; measured: boolean } {
  const motor = motorBody(part);
  if (motor && part.kind === 'smart-servo') {
    const { w, l, d } = motor;
    return {
      measured: true,
      solids: [boxSolid([w, d, l], [0, 0, -(l / 2 - w / 2)]), tubeSolid(w * 0.36, 3, [0, d / 2 + 1.5, 0], 'y', 0.6), tubeSolid(w * 0.12, 5, [0, d / 2 + 2.5, 0], 'y', 1)],
    };
  }
  const dims = dimensionsMm(part);
  const [x, y, z] = dims ?? [60, 42, 10];
  switch (part.kind) {
    case 'camera':
    case 'depth-camera': {
      const [a, b, c] = dims ?? [90, 26, 26];
      return { measured: !!dims, solids: [boxSolid([a, c, b]), tubeSolid(Math.min(a, b) * 0.28, 5, [0, -c / 2 - 2, 0], 'y', 0.8)] };
    }
    case 'lidar-2d':
    case 'lidar-3d':
      return { measured: !!dims, solids: [boxSolid([x, x, (dims ? z : 40) * 0.4], [0, 0, -(dims ? z : 40) * 0.3]), tubeSolid(x * 0.42, (dims ? z : 40) * 0.6, [0, 0, (dims ? z : 40) * 0.2], 'z', 0.5)] };
    case 'psu':
      return { measured: !!dims, solids: [boxSolid([x, y, z]), tubeSolid(3, 26, [x / 2 + 13, 0, 0], 'x', 0.8)] };
    case 'gripper':
      return { measured: false, solids: [boxSolid([50, 40, 60]), boxSolid([10, 24, 50], [-18, 0, 55], 0.4), boxSolid([10, 24, 50], [18, 0, 55], 0.4)] };
    default: {
      const t = dims ? z : 3;
      return {
        measured: !!dims,
        solids: [boxSolid([x, y, Math.max(1.6, t * 0.25)]), boxSolid([x * 0.34, y * 0.42, t * 0.5], [-x * 0.12, 0, t * 0.35], 0.9), boxSolid([x * 0.14, y * 0.3, t * 0.7], [x * 0.38, y * 0.12, t * 0.4], 0.35)],
      };
    }
  }
}
