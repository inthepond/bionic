import type Anthropic from '@anthropic-ai/sdk';
import type { SimInfo } from '../sim/engine';
import { buildFeatures } from '../spec/features';
import type { FastForwardResult, TelemetryQuery } from '../sim/protocol';
import { MANIFEST_PATH, parseManifest } from '../project/manifest';
import { mergedCatalog } from '../../catalog';
import { validatePartRecord } from '../../catalog/validate';
import { KIND_TO_CATEGORY } from '../../catalog/types';
import type { PartRecord } from '../../catalog/types';

/**
 * The five tools from DESIGN.md section 3.7. Robot-model edits go through
 * edit_robot_model, which validates by compiling in MuJoCo before committing —
 * the component tree and the sim can never desync from the file.
 */
export const AGENT_TOOLS: Anthropic.Tool[] = [
  {
    name: 'edit_file',
    description:
      'Edit or create a project file (control scripts, project.json). NOT for robot.xml — use edit_robot_model for that. ' +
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
        signals: { type: 'array', items: { type: 'string' }, description: 'Up to 12 signal names' },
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
];

export interface ToolContext {
  getState: () => {
    files: Record<string, string>;
    info: SimInfo | null;
    apiKey: string;
    model: string;
  };
  writeFile: (path: string, content: string) => Promise<void>;
  initSim: (autoStart: boolean) => Promise<SimInfo>;
  rpc: <T>(msg: { type: 'fastForward'; ticks: number } | { type: 'getTelemetry'; query: TelemetryQuery } | { type: 'validateModel'; xml: string }) => Promise<T>;
}

function applyStringEdit(current: string, oldString: string, newString: string): string {
  const first = current.indexOf(oldString);
  if (first === -1) throw new Error('old_string not found in the file');
  if (current.indexOf(oldString, first + 1) !== -1) {
    throw new Error('old_string occurs more than once; provide a larger, unique snippet');
  }
  return current.slice(0, first) + newString + current.slice(first + oldString.length);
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
      const result = await ctx.rpc<{ valid: boolean; error?: string; counts?: Record<string, number> }>({
        type: 'validateModel',
        xml: next,
      });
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
      const { files, info } = ctx.getState();
      return JSON.stringify({
        interface: info,
        features: info ? buildFeatures(info) : null,
        files: Object.keys(files).sort(),
        project: files['project.json'] ?? null,
        partAssignments: parseManifest(files[MANIFEST_PATH]).assignments,
        catalog: mergedCatalog(files).map((p) => ({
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

    default:
      throw new Error(`unknown tool: ${name}`);
  }
}
