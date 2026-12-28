import type { PartRecord } from '../../catalog/types';
import { applyMotorPart, fitDesign } from '../bom/physics';
import { supplyFor } from '../bom/power';
import { toStl } from '../design/meshFiles';
import {
  designMeshPath, designMetaPath, designScriptPath, serializeDesignMeta, type BuiltPart, type DesignMeta,
} from '../design/types';
import { serializeManifest } from '../project/manifest';
import { PRINT_RGBA, type GeneratedRobot } from './generate';

export interface AssembledRobot {
  /** Project text files, ready to write. */
  files: Record<string, string>;
  /** Derived meshes, ready to write. */
  assets: Record<string, Uint8Array>;
  built: Record<string, BuiltPart>;
}

/** Builds every made part of a generated robot and fits it into the physics model. */
export async function assembleRobot(
  robot: GeneratedRobot,
  parts: PartRecord[],
  build: (meta: DesignMeta, script: string) => Promise<BuiltPart>,
): Promise<AssembledRobot> {
  const files: Record<string, string> = {};
  const assets: Record<string, Uint8Array> = {};
  const built: Record<string, BuiltPart> = {};
  const manifest = { ...robot.manifest, designs: { ...robot.manifest.designs } };
  let xml = robot.robotXml;
  for (const d of robot.designs) {
    const part = await build(d.meta, d.script);
    built[d.meta.id] = part;
    files[designMetaPath(d.meta.id)] = serializeDesignMeta(d.meta);
    files[designScriptPath(d.meta.id)] = d.script;
    assets[designMeshPath(d.meta.id)] = toStl(part.mesh);
    for (const body of d.bodies) {
      xml = fitDesign(xml, body, d.meta.id, part.facts, PRINT_RGBA);
      manifest.designs[`structure:${body}`] = d.meta.id;
    }
  }
  for (const [key, partId] of Object.entries(manifest.assignments)) {
    if (!key.startsWith('actuator:')) continue;
    const part = parts.find((p) => p.id === partId);
    if (part) xml = applyMotorPart(xml, key.slice('actuator:'.length), part, supplyFor(part, manifest, parts));
  }
  files['robot.xml'] = xml;
  files['main.control.js'] = robot.controlJs;
  files['robot.manifest.json'] = serializeManifest(manifest);
  return { files, assets, built };
}
