import type Anthropic from '@anthropic-ai/sdk';
import type { SimInfo } from '../sim/engine';
import { buildFeatures } from '../spec/features';
import type { CompileResult, FastForwardResult, TelemetryQuery } from '../sim/protocol';
import { MANIFEST_PATH, parseManifest } from '../project/manifest';
import { validatePartRecord } from '../../catalog/validate';
import { KIND_TO_CATEGORY } from '../../catalog/types';
import type { PartRecord } from '../../catalog/types';
import type { Check } from '../bom/checks';
import { shoppingList } from '../bom/slots';
import { choosePart, createRobot, editEnvironment, freeDesignId, saveDesign, setStatus, slotsOf, useDesign, type ProjectHost } from '../project/ops';
import { ENVIRONMENTS } from '../project/environments';
import { OBSTACLE_SHAPES, SHAPE_INFO, SIDES, type ObstacleRequest } from '../project/obstacles';
import { SCENE_PATH, sceneObjects, type SceneEdit, type SceneObject } from '../project/scene';
import { FAMILIES, normalizeSpec, type FamilyId } from '../robots/generate';
import { PART_TEMPLATES, templateById } from '../design/templates';
import { designIds, designMetaPath, designScriptPath, MATERIALS, parseDesignMeta, type DesignMeta, type MaterialId, type PartFacts } from '../design/types';

/**
 * What an agent can do to a robot. The first five come from DESIGN.md section
 * 3.7; the rest work on the parts list. Model edits go through
 * edit_robot_model, which compiles in MuJoCo before committing, and part edits
 * go through project/ops, which keeps model, list and meshes in step.
 */
const OBSTACLE_FIELDS = {
  name: { type: 'string', description: 'snake_case' },
  pos: { type: 'array', items: { type: 'number' }, description: '[x, y] on the floor or [x, y, z] for its underside, metres. The robot starts at 0, 0 facing +x; +y is its left' },
  turn_deg: { type: 'number', description: 'Counter-clockwise from above' },
  size: {
    type: 'object', additionalProperties: { type: 'number' },
    description: `Metres, whole lengths. ${OBSTACLE_SHAPES.map((s) => `${s}: ${Object.entries(SHAPE_INFO[s].dims).map(([k, d]) => `${k} ${d.value}`).join(', ')}`).join('; ')}`,
  },
  movable: { type: 'boolean', description: `The robot can push it. Only ${OBSTACLE_SHAPES.filter((s) => SHAPE_INFO[s].canMove).join(', ')}; a ball is unless you say false` },
  mass_kg: { type: 'number', description: 'Movable things only' },
  color: { type: 'string', description: '#rrggbb' },
};

export const AGENT_TOOLS: Anthropic.Tool[] = [
  {
    name: 'edit_file',
    description:
      'Edit or create a project file (control scripts, project.json). NOT for robot.xml or scene.xml: use edit_robot_model and edit_environment. ' +
      'Provide either `content` to write the whole file, or `old_string`+`new_string` for an exact single-occurrence replacement. ' +
      'Edits do not affect the running sim until run_sim is called.',
    input_schema: {
      type: 'object' as const,
      properties: {
        path: { type: 'string', description: 'File path, e.g. main.control.js' },
        content: { type: 'string', description: 'Full new file content (mutually exclusive with old_string)' },
        old_string: { type: 'string', description: 'Exact text to replace; must occur exactly once' },
        new_string: { type: 'string', description: 'Replacement text' },
      },
      required: ['path'],
    },
  },
  {
    name: 'edit_robot_model',
    description:
      'Edit robot.xml (the MJCF robot description). The edit is validated by compiling it in MuJoCo before it is committed; ' +
      'invalid MJCF is rejected with the compiler error and nothing changes. Provide either `mjcf` (full replacement) or ' +
      '`old_string`+`new_string` (exact single-occurrence replacement). Name every body, joint, geom, actuator, and sensor.',
    input_schema: {
      type: 'object' as const,
      properties: {
        mjcf: { type: 'string', description: 'Full new MJCF document' },
        old_string: { type: 'string', description: 'Exact text to replace; must occur exactly once' },
        new_string: { type: 'string', description: 'Replacement text' },
      },
      required: [],
    },
  },
  {
    name: 'run_sim',
    description:
      'Rebuild the simulation from the current files (deterministic: fixed seed from project.json) and run it for the given ' +
      'number of simulated seconds. Returns the final state checksum, a telemetry summary (per-joint min/max/final), and any ' +
      'script error. The 3D viewport shows the run. Always call this after editing to verify behavior.',
    input_schema: {
      type: 'object' as const,
      properties: {
        seconds: { type: 'number', description: 'Simulated seconds to run (0.1 to 120)' },
      },
      required: ['seconds'],
    },
  },
  {
    name: 'read_telemetry',
    description:
      'Query the recorded trace of the most recent run. With no arguments returns the summary. Pass `signals` for time series: ' +
      'joint names (e.g. "elbow"), sensor names, or actuator commands prefixed "ctrl:" (e.g. "ctrl:elbow").',
    input_schema: {
      type: 'object' as const,
      properties: {
        signals: { type: 'array', items: { type: 'string' }, description: 'Up to 12 names: joints, sensors, "ctrl:<actuator>", "effort:<actuator>" (N.m), "pos:<free body>.x|y|z" (metres)' },
        start_t: { type: 'number', description: 'Window start in simulated seconds' },
        end_t: { type: 'number', description: 'Window end in simulated seconds' },
        max_points: { type: 'number', description: 'Max points per series (default 50, max 500)' },
      },
      required: [],
    },
  },
  {
    name: 'query_robot',
    description:
      'Introspect the loaded robot: joints (with addresses), actuators (with ctrl ranges), sensors, timestep, project files, ' +
      'the part assignments from robot.manifest.json, and the parts catalog (built-in plus this project\'s custom records).',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'save_part',
    description:
      'Add a real-world part to this project\'s catalog as part.<id>.json (or update an existing one). The record is validated ' +
      'against the catalog contract before it is written. Integrity rules: every spec value must come from a source you actually ' +
      'read in this conversation (use web_search; prefer vendor pages and datasheets), listed in `sources`; `provenance` must say ' +
      'when and against what you verified; omit `priceUsd` unless a source states it. A sparse record is correct — a ' +
      'plausible-but-unverified number is a bug.',
    input_schema: {
      type: 'object' as const,
      properties: {
        record: {
          type: 'object',
          description: 'The full part record',
          properties: {
            id: { type: 'string', description: 'kebab-case identifier, e.g. "dynamixel-xl430-w250"' },
            name: { type: 'string' },
            manufacturer: { type: 'string' },
            category: { type: 'string', enum: ['actuation', 'sensing', 'compute', 'power', 'end-effector'] },
            kind: { type: 'string', enum: Object.keys(KIND_TO_CATEGORY) },
            summary: { type: 'string', description: 'One sentence: what it is and why you would pick it' },
            specs: {
              type: 'object',
              description: 'Flat map of verified spec lines; include units and measurement conditions',
              additionalProperties: { type: 'string' },
            },
            interfaces: { type: 'array', items: { type: 'string' } },
            priceUsd: { type: 'number' },
            priceNote: { type: 'string' },
            sources: {
              type: 'array',
              items: {
                type: 'object',
                properties: { label: { type: 'string' }, url: { type: 'string' } },
                required: ['label', 'url'],
              },
            },
            provenance: { type: 'string' },
            notes: { type: 'string' },
          },
          required: ['id', 'name', 'manufacturer', 'category', 'kind', 'summary', 'specs', 'interfaces', 'sources', 'provenance'],
        },
      },
      required: ['record'],
    },
  },
  {
    name: 'create_robot',
    description:
      'Replace the current robot with a complete one from a family: physics model, control script, parts to buy and printable parts. ' +
      `Families and their parameters: ${FAMILIES.map((f) => `${f.id} (${Object.entries(f.params).map(([k, p]) => `${k} ${p.min}-${p.max}`).join(', ')})`).join('; ')}. ` +
      'Use it as the starting point whenever one of the families is close to what the user described, then adapt the result.',
    input_schema: {
      type: 'object' as const,
      properties: {
        family: { type: 'string', enum: FAMILIES.map((f) => f.id) },
        params: { type: 'object', additionalProperties: { type: 'number' }, description: 'Millimetres unless the name says otherwise' },
        motor: { type: 'string', description: 'Catalog id of the motor to shape the parts around' },
      },
      required: ['family'],
    },
  },
  {
    name: 'choose_part',
    description:
      'Buy a slot from the catalog, or clear it with part_id null. Slots are listed by check_robot. For motors this also caps the ' +
      'simulated torque at the datasheet value and reshapes the printed parts that touch the motor. Set all_matching to swap every slot that uses the same part.',
    input_schema: {
      type: 'object' as const,
      properties: {
        slot: { type: 'string', description: 'e.g. "actuator:elbow" or "power:main"' },
        part_id: { type: ['string', 'null'] },
        all_matching: { type: 'boolean' },
      },
      required: ['slot', 'part_id'],
    },
  },
  {
    name: 'design_part',
    description:
      'Create or change a part that is made rather than bought. A part script defines `params` and `build(p, cad)` and returns a solid; ' +
      'units are millimetres. Start from a `template`, or pass a full `script`. Give `slot` to fit it to the robot (e.g. "structure:forearm"); ' +
      'leave it out for a part on its own. Returns size, mass, number of separate pieces (must be 1) and how much needs support.',
    input_schema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'Existing design to change; omit to create one' },
        name: { type: 'string' },
        purpose: { type: 'string' },
        slot: { type: 'string' },
        template: { type: 'string', enum: PART_TEMPLATES.map((t) => t.id) },
        script: { type: 'string' },
        params: { type: 'object', additionalProperties: { type: 'number' } },
        material: { type: 'string', enum: Object.keys(MATERIALS) },
        infill: { type: 'number' },
        wall: { type: 'number' },
      },
      required: [],
    },
  },
  {
    name: 'set_sourcing',
    description: 'Record what the user found out about a slot: "unavailable" (cannot be bought), "have" (on the desk), or null to clear.',
    input_schema: {
      type: 'object' as const,
      properties: { slot: { type: 'string' }, status: { type: ['string', 'null'], enum: ['unavailable', 'have', null] } },
      required: ['slot', 'status'],
    },
  },
  {
    name: 'edit_environment',
    description:
      'Change what stands around the robot: obstacles to meet, things to push, or a whole place. Kept in scene.xml, separate from the robot, and compiled before it is saved. ' +
      'Fields apply in this order: preset (start again from a ready-made place, or "empty"), remove (names), change (by name, only the fields given), add. ' +
      'Leave pos out and a thing goes to a free spot on `side` of the robot, turned to face it. Ramps and steps climb along their own +x, walls run along it, bumps lie across it. ' +
      'For what the shapes cannot express, pass `mjcf`: a full scene file with <include file="robot.xml"/>, no <option> or <compiler>, every body named, solid geoms with conaffinity="3" so thin legs touch them too. ' +
      'Returns what is there now and anything that starts inside the robot, which you should move. ' +
      'Obstacles do not make the robot see: scripts only know obs.sensors, so add a rangefinder to robot.xml if it must react. Run it afterwards.',
    input_schema: {
      type: 'object' as const,
      properties: {
        preset: { type: 'string', enum: ['empty', ...ENVIRONMENTS.map((e) => e.id)], description: ENVIRONMENTS.map((e) => `${e.id}: ${e.hint}`).join('; ') },
        remove: { type: 'array', items: { type: 'string' } },
        change: { type: 'array', items: { type: 'object', properties: OBSTACLE_FIELDS, required: ['name'] } },
        add: {
          type: 'array',
          items: {
            type: 'object',
            properties: { shape: { type: 'string', enum: [...OBSTACLE_SHAPES] }, side: { type: 'string', enum: [...SIDES] }, ...OBSTACLE_FIELDS },
            required: ['shape'],
          },
        },
        mjcf: { type: 'string', description: 'A full scene file instead of the fields above' },
      },
      required: [],
    },
  },
  {
    name: 'check_robot',
    description:
      'Run the robot and check it as something to build: every piece sourced, motors strong enough, voltages, print bed, staying upright. ' +
      'Also returns the parts list with each slot and its state. Call it before telling the user a robot is ready.',
    input_schema: {
      type: 'object' as const,
      properties: { seconds: { type: 'number', description: 'Simulated seconds to run first (default 8)' } },
      required: [],
    },
  },
];

export interface ToolContext {
  project: ProjectHost;
  /** Checks against the most recent run. */
  runChecks: () => Promise<Check[]>;
  getState: () => {
    files: Record<string, string>;
    info: SimInfo | null;
    apiKey: string;
    model: string;
  };
  writeFile: (path: string, content: string) => Promise<void>;
  initSim: (autoStart: boolean) => Promise<SimInfo>;
  rpc: <T>(msg: { type: 'fastForward'; ticks: number } | { type: 'getTelemetry'; query: TelemetryQuery }) => Promise<T>;
  /** Tries files out in the physics engine, with the meshes the project has now. */
  compile: (files: Record<string, string>) => Promise<CompileResult>;
}

function partSummary(f: PartFacts) {
  return {
    sizeMm: f.size.map((x) => Number(x.toFixed(1))),
    massG: Number(f.massG.toFixed(1)),
    pieces: f.pieces,
    needsSupportPercent: Math.round(f.overhang * 100),
  };
}

const objectSummary = (o: SceneObject) => ({
  name: o.name, shape: o.spec?.shape ?? 'custom', pos: o.pos, ...(o.turn ? { turn_deg: o.turn } : {}), ...(o.spec ? { size: o.spec.size } : {}), movable: o.movable,
});

function applyStringEdit(current: string, oldString: string, newString: string): string {
  const first = current.indexOf(oldString);
  if (first === -1) throw new Error('old_string not found in the file');
  if (current.indexOf(oldString, first + 1) !== -1) {
    throw new Error('old_string occurs more than once; provide a larger, unique snippet');
  }
  return current.slice(0, first) + newString + current.slice(first + oldString.length);
}

/** A slot that isn't there must be an error, or the caller believes the change was made. */
function knownSlot(ctx: ToolContext, slot: unknown): void {
  const keys = slotsOf(ctx.project).map((s) => s.key);
  if (!keys.includes(String(slot))) throw new Error(`no slot "${String(slot)}" on this robot. Slots: ${keys.join(', ')}`);
}

export async function executeTool(
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext,
): Promise<string> {
  switch (name) {
    case 'edit_file': {
      const path = String(input.path ?? '');
      if (!path || path.includes('/') || path.includes('..')) throw new Error(`invalid path "${path}"`);
      if (path === 'robot.xml') throw new Error('robot.xml must be edited with edit_robot_model');
      if (path === SCENE_PATH) throw new Error('scene.xml must be edited with edit_environment');
      const { files } = ctx.getState();
      let next: string;
      if (typeof input.content === 'string') {
        next = input.content;
      } else if (typeof input.old_string === 'string' && typeof input.new_string === 'string') {
        const current = files[path];
        if (current === undefined) throw new Error(`file "${path}" does not exist`);
        next = applyStringEdit(current, input.old_string, input.new_string);
      } else {
        throw new Error('provide either content, or old_string and new_string');
      }
      await ctx.writeFile(path, next);
      return JSON.stringify({ ok: true, path, bytes: next.length });
    }

    case 'edit_robot_model': {
      const { files } = ctx.getState();
      let next: string;
      if (typeof input.mjcf === 'string') {
        next = input.mjcf;
      } else if (typeof input.old_string === 'string' && typeof input.new_string === 'string') {
        next = applyStringEdit(files['robot.xml'] ?? '', input.old_string, input.new_string);
      } else {
        throw new Error('provide either mjcf, or old_string and new_string');
      }
      const result = await ctx.compile({ ...files, 'robot.xml': next });
      if (!result.valid) {
        throw new Error(`MJCF rejected by the MuJoCo compiler: ${result.error}`);
      }
      await ctx.writeFile('robot.xml', next);
      return JSON.stringify({ ok: true, committed: true, model: result.counts });
    }

    case 'run_sim': {
      const seconds = Math.min(Math.max(Number(input.seconds) || 0, 0.1), 120);
      const info = await ctx.initSim(false);
      const ticks = Math.round(seconds / info.controlDt);
      const result = await ctx.rpc<FastForwardResult>({ type: 'fastForward', ticks });
      return JSON.stringify(result);
    }

    case 'read_telemetry': {
      const query: TelemetryQuery = {
        signals: Array.isArray(input.signals) ? input.signals.map(String) : undefined,
        start_t: typeof input.start_t === 'number' ? input.start_t : undefined,
        end_t: typeof input.end_t === 'number' ? input.end_t : undefined,
        max_points: typeof input.max_points === 'number' ? input.max_points : undefined,
      };
      const result = await ctx.rpc<unknown>({ type: 'getTelemetry', query });
      return JSON.stringify(result);
    }

    case 'query_robot': {
      const { files } = ctx.getState();
      // A robot that was just built has not been loaded yet; describe that one, not the last.
      const info = ctx.getState().info ?? (await ctx.initSim(false));
      return JSON.stringify({
        interface: info,
        features: info ? buildFeatures(info) : null,
        files: Object.keys(files).sort(),
        project: files['project.json'] ?? null,
        environment: sceneObjects(files[SCENE_PATH]).map(objectSummary),
        partAssignments: parseManifest(files[MANIFEST_PATH]).assignments,
        catalog: ctx.project.parts().map((p) => ({
          id: p.id,
          name: p.name,
          category: p.category,
          kind: p.kind,
          priceUsd: p.priceUsd ?? null,
        })),
      });
    }

    case 'save_part': {
      const record = input.record as PartRecord;
      const errors = validatePartRecord(record);
      if (errors.length > 0) {
        throw new Error(`part record rejected: ${errors.join('; ')}`);
      }
      const path = `part.${record.id}.json`;
      await ctx.writeFile(path, JSON.stringify(record, null, 2) + '\n');
      return JSON.stringify({ ok: true, path, id: record.id });
    }

    case 'create_robot': {
      const spec = normalizeSpec({
        family: String(input.family) as FamilyId,
        params: (input.params ?? {}) as Record<string, number>,
        motor: typeof input.motor === 'string' ? input.motor : undefined,
      });
      const { robot, built } = await createRobot(ctx.project, spec);
      return JSON.stringify({
        ok: true,
        name: robot.name,
        params: spec.params,
        motor: spec.motor,
        printed: Object.fromEntries(Object.entries(built).map(([id, b]) => [id, partSummary(b.facts)])),
        slots: slotsOf(ctx.project).map((s) => s.key),
      });
    }

    case 'choose_part': {
      knownSlot(ctx, input.slot);
      const result = await choosePart(ctx.project, String(input.slot ?? ''), input.part_id === null ? null : String(input.part_id ?? ''), {
        alsoSame: input.all_matching === true,
      });
      return JSON.stringify({ ok: true, ...result });
    }

    case 'design_part': {
      if (input.slot !== undefined) knownSlot(ctx, input.slot);
      const files = ctx.project.files();
      const id = typeof input.id === 'string' && input.id ? input.id : '';
      const old = id ? parseDesignMeta(files[designMetaPath(id)], id) : null;
      const template = templateById(typeof input.template === 'string' ? input.template : undefined);
      const script = typeof input.script === 'string' ? input.script : (template?.script ?? (id ? files[designScriptPath(id)] : undefined));
      if (!script) throw new Error('give a template or a script to start a new part');
      const name = String(input.name ?? old?.name ?? template?.name ?? 'Part');
      const number = (x: unknown, fallback: number) => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);
      const meta: DesignMeta = {
        version: 1,
        id: old ? id : freeDesignId(files, id || name),
        name,
        purpose: String(input.purpose ?? old?.purpose ?? template?.purpose ?? ''),
        ...(typeof input.script !== 'string' && (template?.id ?? old?.template) ? { template: template?.id ?? old?.template } : {}),
        material: (typeof input.material === 'string' && input.material in MATERIALS ? input.material : (old?.material ?? 'pla')) as MaterialId,
        infill: number(input.infill, old?.infill ?? 20),
        wall: number(input.wall, old?.wall ?? 1.2),
        params: { ...(template || typeof input.script === 'string' ? {} : old?.params), ...((input.params ?? {}) as Record<string, number>) },
      };
      const part = await saveDesign(ctx.project, meta, script);
      const slot = typeof input.slot === 'string' ? input.slot : '';
      if (slot) {
        if (!slotsOf(ctx.project).some((s) => s.key === slot)) throw new Error(`the robot has no slot "${slot}"; the part was saved on its own as "${meta.id}"`);
        await useDesign(ctx.project, slot, meta.id);
      }
      return JSON.stringify({ ok: true, id: meta.id, fitted: slot || null, params: part.values, ...partSummary(part.facts) });
    }

    case 'set_sourcing': {
      knownSlot(ctx, input.slot);
      const status = input.status === 'unavailable' || input.status === 'have' ? input.status : null;
      await setStatus(ctx.project, String(input.slot ?? ''), status);
      return JSON.stringify({ ok: true });
    }

    case 'edit_environment': {
      const list = (x: unknown, what: string): unknown[] => {
        if (x === undefined) return [];
        if (!Array.isArray(x)) throw new Error(`${what} must be a list`);
        return x;
      };
      const objects = (x: unknown, what: string) =>
        list(x, what).map((o) => {
          if (typeof o !== 'object' || o === null) throw new Error(`${what} must be a list of objects`);
          return o as ObstacleRequest & { side?: string };
        });
      const edit: SceneEdit = {
        ...(typeof input.preset === 'string' ? { preset: input.preset } : {}),
        ...(typeof input.mjcf === 'string' ? { mjcf: input.mjcf } : {}),
        remove: list(input.remove, 'remove').map(String),
        change: objects(input.change, 'change'),
        add: objects(input.add, 'add'),
      };
      if (edit.preset === undefined && edit.mjcf === undefined && !edit.remove!.length && !edit.change!.length && !edit.add!.length) {
        throw new Error('nothing to do: give a preset, or things to add, change or remove');
      }
      const done = await editEnvironment(ctx.project, ctx.compile, edit);
      return JSON.stringify({ ok: true, added: done.added, startsInside: done.clashes, environment: done.objects.map(objectSummary) });
    }

    case 'check_robot': {
      const seconds = Math.min(Math.max(Number(input.seconds) || 8, 0.5), 60);
      const info = await ctx.initSim(false);
      const run = await ctx.rpc<FastForwardResult>({ type: 'fastForward', ticks: Math.round(seconds / info.controlDt) });
      const slots = slotsOf(ctx.project);
      const cost = shoppingList(slots, ctx.project.parts());
      return JSON.stringify({
        completed: run.completed,
        scriptError: run.scriptError,
        simTime: run.simTime,
        checksum: run.checksum,
        checks: await ctx.runChecks(),
        effortPeak: run.summary?.effortPeak,
        bodies: run.summary?.bodies,
        slots: slots.map((s) => ({ slot: s.key, state: s.state, part: s.partId ?? s.designId ?? (s.meshFiles[0] || null) })),
        designs: designIds(ctx.project.files()),
        knownCostUsd: cost.totalUsd,
        unpricedItems: cost.unpriced,
      });
    }

    default:
      throw new Error(`unknown tool: ${name}`);
  }
}
