import type { Manifold as ManifoldT, ManifoldToplevel } from 'manifold-3d';
import type { CadNode, DesignMeta, PartFacts, PartMesh } from './types';
import { MATERIALS } from './types';

let modulePromise: Promise<ManifoldToplevel> | null = null;

/**
 * Loads the Manifold WASM kernel (Apache-2.0). In the browser the bundler
 * supplies the .wasm URL; in Node the package finds its own file.
 */
export function loadSolidKernel(wasmUrl?: string): Promise<ManifoldToplevel> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const { default: Module } = await import('manifold-3d');
      const mod = await (Module as unknown as (o?: object) => Promise<ManifoldToplevel>)(
        wasmUrl ? { locateFile: () => wasmUrl } : undefined,
      );
      mod.setup();
      return mod;
    })();
    modulePromise.catch(() => {
      modulePromise = null;
    });
  }
  return modulePromise;
}

const MAX_NODES = 4000;

/** Segments that keep small holes round and big rims smooth, always a multiple of 4. */
function segmentsFor(radius: number, asked: number): number {
  if (asked >= 3) return Math.min(256, Math.round(asked));
  return Math.min(128, Math.max(24, Math.ceil((2 * Math.PI * radius) / 0.9 / 4) * 4));
}

export interface SolidResult {
  mesh: PartMesh;
  volumeMm3: number;
  areaMm2: number;
  pieces: number;
}

/** Turns a shape tree into a watertight triangle mesh, in millimetres. */
export async function buildSolid(tree: CadNode, wasmUrl?: string): Promise<SolidResult> {
  const k = await loadSolidKernel(wasmUrl);
  const { Manifold } = k;
  const made: ManifoldT[] = [];
  const keep = (m: ManifoldT): ManifoldT => {
    made.push(m);
    return m;
  };
  let nodes = 0;

  const build = (node: CadNode): ManifoldT => {
    if (++nodes > MAX_NODES) throw new Error(`part has more than ${MAX_NODES} shapes`);
    switch (node.op) {
      case 'box': {
        const [x, y, z] = node.size;
        let solid: ManifoldT;
        if (node.round > 0) {
          const r = node.round;
          const seg = segmentsFor(r, 0);
          const corners = [
            [r, r],
            [x - r, r],
            [r, y - r],
            [x - r, y - r],
          ].map(([cx, cy]) => keep(keep(Manifold.cylinder(z, r, r, seg)).translate([cx, cy, 0])));
          solid = keep(Manifold.hull(corners));
        } else {
          solid = keep(Manifold.cube([x, y, z]));
        }
        const [cx, cy, cz] = node.center;
        return cx || cy || cz ? keep(solid.translate([cx ? -x / 2 : 0, cy ? -y / 2 : 0, cz ? -z / 2 : 0])) : solid;
      }
      case 'cylinder':
        return keep(
          Manifold.cylinder(node.h, node.r1, node.r2, segmentsFor(Math.max(node.r1, node.r2), node.segments), node.center),
        );
      case 'sphere':
        return keep(Manifold.sphere(node.r, segmentsFor(node.r, node.segments)));
      case 'extrude':
        return keep(Manifold.extrude([counterClockwise(node.points)], node.h, 0, 0, [1, 1], node.center));
      case 'revolve':
        return keep(
          Manifold.revolve(
            [counterClockwise(node.points)],
            segmentsFor(Math.max(...node.points.map((p) => Math.abs(p[0]))), node.segments),
          ),
        );
      case 'union':
        return keep(Manifold.union(node.items.map(build)));
      case 'intersect':
        return keep(Manifold.intersection(node.items.map(build)));
      case 'hull':
        return keep(Manifold.hull(node.items.map(build)));
      case 'subtract':
        return keep(Manifold.difference(node.items.map(build)));
      case 'move':
        return keep(build(node.item).translate(node.by));
      case 'turn':
        return keep(build(node.item).rotate(node.by));
      case 'mirror':
        return keep(build(node.item).mirror(node.normal));
      default:
        throw new Error(`unknown shape "${String((node as { op?: unknown }).op)}"`);
    }
  };

  try {
    const solid = build(tree);
    const status = solid.status();
    if (status !== 'NoError') throw new Error(`the shape is not a valid solid (${status})`);
    if (solid.isEmpty()) throw new Error('the shape is empty: everything was cut away');
    const pieces = solid.decompose();
    const pieceCount = pieces.length;
    for (const p of pieces) p.delete();
    const m = solid.getMesh();
    const stride = m.numProp;
    const count = m.vertProperties.length / stride;
    const vertices = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      vertices[3 * i] = m.vertProperties[stride * i];
      vertices[3 * i + 1] = m.vertProperties[stride * i + 1];
      vertices[3 * i + 2] = m.vertProperties[stride * i + 2];
    }
    return {
      mesh: { vertices, triangles: new Uint32Array(m.triVerts) },
      volumeMm3: solid.volume(),
      areaMm2: solid.surfaceArea(),
      pieces: pieceCount,
    };
  } finally {
    for (const m of made) m.delete();
  }
}

function counterClockwise(points: [number, number][]): [number, number][] {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    area += x1 * y2 - x2 * y1;
  }
  return area < 0 ? [...points].reverse() : points;
}

/**
 * Finished mass. Printed parts are a solid skin `wall` thick with sparse
 * infill inside; the skin can never exceed the part's own volume. This is an
 * estimate a slicer will refine, usually within a few percent.
 */
export function estimateMassG(volumeMm3: number, areaMm2: number, meta: Pick<DesignMeta, 'material' | 'infill' | 'wall'>): number {
  const material = MATERIALS[meta.material];
  const volumeCm3 = volumeMm3 / 1000;
  if (material.solid) return volumeCm3 * material.density;
  const skin = Math.min(volumeCm3, (areaMm2 * meta.wall) / 1000);
  return (skin + (volumeCm3 - skin) * (meta.infill / 100)) * material.density;
}

/** Rotates about X, then Y, then Z (degrees) and drops the part onto z = 0. */
export function layForPrint(mesh: PartMesh, turn: [number, number, number]): PartMesh {
  const [rx, ry, rz] = turn.map((d) => ((((d % 360) + 360) % 360) * Math.PI) / 180);
  // Quarter turns are exact, so flat faces stay exactly flat.
  const trig = (a: number): [number, number] => {
    const q = Math.round(a / (Math.PI / 2));
    if (Math.abs(a - (q * Math.PI) / 2) < 1e-9) return [[1, 0, -1, 0][q % 4], [0, 1, 0, -1][q % 4]];
    return [Math.cos(a), Math.sin(a)];
  };
  const [cx, sx] = trig(rx);
  const [cy, sy] = trig(ry);
  const [cz, sz] = trig(rz);
  const out = new Float32Array(mesh.vertices.length);
  let minZ = Infinity;
  for (let i = 0; i < out.length; i += 3) {
    const x = mesh.vertices[i], y = mesh.vertices[i + 1], z = mesh.vertices[i + 2];
    const y1 = y * cx - z * sx, z1 = y * sx + z * cx;
    const x2 = x * cy + z1 * sy, z2 = -x * sy + z1 * cy;
    out[i] = x2 * cz - y1 * sz;
    out[i + 1] = x2 * sz + y1 * cz;
    out[i + 2] = z2;
    if (z2 < minZ) minZ = z2;
  }
  for (let i = 2; i < out.length; i += 3) out[i] -= minZ;
  return { vertices: out, triangles: mesh.triangles };
}

function bounds(v: Float32Array): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      if (v[i + a] < min[a]) min[a] = v[i + a];
      if (v[i + a] > max[a]) max[a] = v[i + a];
    }
  }
  return { min, max };
}

/** Share of the area facing down steeper than 45 degrees and not resting on the bed. */
function overhangShare(print: PartMesh): number {
  const { vertices: v, triangles: t } = print;
  let total = 0;
  let steep = 0;
  for (let i = 0; i < t.length; i += 3) {
    const a = 3 * t[i], b = 3 * t[i + 1], c = 3 * t[i + 2];
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    total += len;
    const onBed = v[a + 2] < 0.05 && v[b + 2] < 0.05 && v[c + 2] < 0.05;
    if (len > 0 && !onBed && nz / len < -0.7072) steep += len;
  }
  return total > 0 ? steep / total : 0;
}

export function partFacts(
  solid: SolidResult,
  print: PartMesh,
  meta: Pick<DesignMeta, 'material' | 'infill' | 'wall'>,
): PartFacts {
  const { min, max } = bounds(solid.mesh.vertices);
  const p = bounds(print.vertices);
  return {
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    min,
    max,
    volumeCm3: solid.volumeMm3 / 1000,
    areaCm2: solid.areaMm2 / 100,
    massG: estimateMassG(solid.volumeMm3, solid.areaMm2, meta),
    triangles: solid.mesh.triangles.length / 3,
    pieces: solid.pieces,
    printSize: [p.max[0] - p.min[0], p.max[1] - p.min[1], p.max[2] - p.min[2]],
    overhang: overhangShare(print),
  };
}
