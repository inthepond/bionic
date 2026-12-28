/**
 * robot.manifest.json says where every piece of the robot comes from. It is a
 * sidecar of robot.xml: sourcing and vendor metadata never leak into the
 * physics file (architecture invariant 1).
 *
 * Keys are "<facet>:<name>", e.g. "actuator:elbow", "structure:link2" or
 * "compute:main". A slot is bought (assignments -> catalog part id) or made
 * (designs -> design id); `status` records what the builder found out.
 */
export type SlotStatus = 'unavailable' | 'have';

export interface RobotManifest {
  version: number;
  assignments: Record<string, string>;
  designs: Record<string, string>;
  status: Record<string, SlotStatus>;
}

export const MANIFEST_PATH = 'robot.manifest.json';

function stringMap(raw: unknown, allowed?: Set<string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string' && value && (!allowed || allowed.has(value))) out[key] = value;
    }
  }
  return out;
}

export function emptyManifest(): RobotManifest {
  return { version: 2, assignments: {}, designs: {}, status: {} };
}

export function parseManifest(json: string | undefined): RobotManifest {
  if (!json) return emptyManifest();
  try {
    const raw = JSON.parse(json) as { assignments?: unknown; designs?: unknown; status?: unknown };
    return {
      version: 2,
      assignments: stringMap(raw.assignments),
      designs: stringMap(raw.designs),
      status: stringMap(raw.status, new Set(['unavailable', 'have'])) as Record<string, SlotStatus>,
    };
  } catch {
    return emptyManifest();
  }
}

const sorted = (o: Record<string, string>) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

export function serializeManifest(manifest: RobotManifest): string {
  const { assignments, designs, status } = manifest;
  return (
    JSON.stringify(
      {
        version: 2,
        assignments: sorted(assignments),
        ...(Object.keys(designs).length ? { designs: sorted(designs) } : {}),
        ...(Object.keys(status).length ? { status: sorted(status) } : {}),
      },
      null,
      2,
    ) + '\n'
  );
}

/** Buy this slot from the catalog (null clears it). Choosing a new part clears old findings. */
export function withAssignment(manifest: RobotManifest, key: string, partId: string | null): RobotManifest {
  const assignments = { ...manifest.assignments };
  const designs = { ...manifest.designs };
  const status = { ...manifest.status };
  if (partId === null) delete assignments[key];
  else {
    assignments[key] = partId;
    delete designs[key];
  }
  delete status[key];
  return { version: 2, assignments, designs, status };
}

/** Make this slot from a design (null clears it). */
export function withDesign(manifest: RobotManifest, key: string, designId: string | null): RobotManifest {
  const assignments = { ...manifest.assignments };
  const designs = { ...manifest.designs };
  const status = { ...manifest.status };
  if (designId === null) delete designs[key];
  else {
    designs[key] = designId;
    delete assignments[key];
  }
  delete status[key];
  return { version: 2, assignments, designs, status };
}

export function withStatus(manifest: RobotManifest, key: string, value: SlotStatus | null): RobotManifest {
  const status = { ...manifest.status };
  if (value === null) delete status[key];
  else status[key] = value;
  return { ...manifest, status };
}
