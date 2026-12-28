/**
 * Part designs: parts of the robot that are made, not bought.
 *
 * A design is two text files in the project root:
 *   design.<id>.json   who the part is: name, material, chosen parameter values
 *   design.<id>.js     how it is built: `params` plus `build(p, cad)`
 *
 * The mesh is always derived. It is never the source, so a design stays
 * diffable, re-buildable, and identical on every machine.
 */

export interface ParamSpec {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export type MaterialId = 'pla' | 'petg' | 'abs' | 'tpu' | 'resin' | 'aluminium';

export interface MaterialInfo {
  id: MaterialId;
  name: string;
  /** g/cm3, typical for the bulk material. */
  density: number;
  /** Solid materials ignore infill. */
  solid: boolean;
  hint: string;
}

export const MATERIALS: Record<MaterialId, MaterialInfo> = {
  pla: { id: 'pla', name: 'PLA', density: 1.24, solid: false, hint: 'Easiest to print. Softens in a hot car.' },
  petg: { id: 'petg', name: 'PETG', density: 1.27, solid: false, hint: 'Tougher than PLA, takes more heat.' },
  abs: { id: 'abs', name: 'ABS', density: 1.04, solid: false, hint: 'Light and heat resistant. Needs an enclosure.' },
  tpu: { id: 'tpu', name: 'TPU', density: 1.21, solid: false, hint: 'Rubber-like. Tyres, feet, grips.' },
  resin: { id: 'resin', name: 'Resin', density: 1.15, solid: true, hint: 'Fine detail, printed solid.' },
  aluminium: { id: 'aluminium', name: 'Aluminium', density: 2.7, solid: true, hint: 'Machined, not printed.' },
};

export interface DesignMeta {
  version: 1;
  id: string;
  name: string;
  /** One line on what the part does. */
  purpose: string;
  /** Template the script came from, if it still matches one. */
  template?: string;
  material: MaterialId;
  /** Percent, FDM materials only. */
  infill: number;
  /** Solid outer wall thickness in mm, FDM materials only. */
  wall: number;
  /** Parameter values that differ from (or confirm) the script defaults. */
  params: Record<string, number>;
}

/** The constructive tree a script returns. Plain JSON, millimetres, degrees. */
export type CadNode =
  | { op: 'box'; size: [number, number, number]; center: [boolean, boolean, boolean]; round: number }
  | { op: 'cylinder'; r1: number; r2: number; h: number; center: boolean; segments: number }
  | { op: 'sphere'; r: number; segments: number }
  | { op: 'extrude'; points: [number, number][]; h: number; center: boolean }
  | { op: 'revolve'; points: [number, number][]; segments: number }
  | { op: 'union' | 'subtract' | 'intersect' | 'hull'; items: CadNode[] }
  | { op: 'move'; by: [number, number, number]; item: CadNode }
  | { op: 'turn'; by: [number, number, number]; item: CadNode }
  | { op: 'mirror'; normal: [number, number, number]; item: CadNode };

export interface PartMesh {
  /** xyz per vertex, millimetres. */
  vertices: Float32Array;
  /** three vertex indices per triangle. */
  triangles: Uint32Array;
}

export interface PartFacts {
  /** mm, [x, y, z] */
  size: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
  /** cm3 of enclosed solid */
  volumeCm3: number;
  areaCm2: number;
  /** Estimated finished mass in grams, from material, wall and infill. */
  massG: number;
  triangles: number;
  /** Separate solid pieces. More than one usually means a design mistake. */
  pieces: number;
  /** Bounding box in the printing position, mm. */
  printSize: [number, number, number];
  /** Share of the surface that would need support in the printing position, 0..1. */
  overhang: number;
}

/**
 * How much support a slicer will add. The lines come from slicing every
 * starter part in PrusaSlicer 2.7: under 0.02 it added under 1 g, up to 0.08
 * a gram or two, and from 0.1 at least half the part's own weight again.
 */
export function supportNeed(facts: Pick<PartFacts, 'overhang'>): 'none needed' | 'a little' | 'needed' {
  return facts.overhang < 0.02 ? 'none needed' : facts.overhang < 0.08 ? 'a little' : 'needed';
}

export interface BuiltPart {
  id: string;
  params: Record<string, ParamSpec>;
  values: Record<string, number>;
  /** In the robot's frame, for the simulation. */
  mesh: PartMesh;
  /** The same part laid down for printing, resting on z = 0. */
  printMesh: PartMesh;
  facts: PartFacts;
}

export const DESIGN_META_RE = /^design\.([a-z0-9][a-z0-9-]*)\.json$/;
export const designMetaPath = (id: string) => `design.${id}.json`;
export const designScriptPath = (id: string) => `design.${id}.js`;
/** Derived mesh, relative to the project root (and to MJCF without a meshdir). */
export const designMeshPath = (id: string) => `assets/made_${id}.stl`;

export function parseDesignMeta(json: string | undefined, id: string): DesignMeta | null {
  if (!json) return null;
  try {
    const raw = JSON.parse(json) as Partial<DesignMeta>;
    const material = raw.material && raw.material in MATERIALS ? raw.material : 'pla';
    const params: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw.params ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v)) params[k] = v;
    }
    return {
      version: 1,
      id,
      name: typeof raw.name === 'string' && raw.name ? raw.name : id,
      purpose: typeof raw.purpose === 'string' ? raw.purpose : '',
      ...(typeof raw.template === 'string' ? { template: raw.template } : {}),
      material,
      infill: clamp(num(raw.infill, 20), 0, 100),
      wall: clamp(num(raw.wall, 1.2), 0.4, 10),
      params,
    };
  } catch {
    return null;
  }
}

export function serializeDesignMeta(meta: DesignMeta): string {
  return JSON.stringify(meta, null, 2) + '\n';
}

export function designIds(files: Record<string, string>): string[] {
  const ids: string[] = [];
  for (const path of Object.keys(files)) {
    const m = DESIGN_META_RE.exec(path);
    if (m && files[designScriptPath(m[1])] !== undefined) ids.push(m[1]);
  }
  return ids.sort();
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
