import { runPartScript } from './partScript';
import { buildSolid, layForPrint, partFacts } from './solid';
import type { BuiltPart, DesignMeta } from './types';

/** Script + parameters in, watertight mesh + print facts out. Pure and deterministic. */
export async function buildPart(meta: DesignMeta, script: string, wasmUrl?: string): Promise<BuiltPart> {
  const { params, values, tree, printTurn } = await runPartScript(script, meta.params);
  const solid = await buildSolid(tree, wasmUrl);
  const printMesh = layForPrint(solid.mesh, printTurn);
  return { id: meta.id, params, values, mesh: solid.mesh, printMesh, facts: partFacts(solid, printMesh, meta) };
}
