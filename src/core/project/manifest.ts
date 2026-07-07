/**
 * robot.manifest.json maps robot components to real catalog parts. It is a
 * sidecar of robot.xml: part/vendor metadata never leaks into the physics
 * file (architecture invariant 1). Keys are "<facet>:<name>", e.g.
 * "actuator:elbow" or "compute:main"; values are catalog part ids.
 */
export interface RobotManifest {
  version: number;
  assignments: Record<string, string>;
}

export const MANIFEST_PATH = 'robot.manifest.json';

export function parseManifest(json: string | undefined): RobotManifest {
  const fallback: RobotManifest = { version: 1, assignments: {} };
  if (!json) return fallback;
  try {
    const raw = JSON.parse(json) as { assignments?: unknown };
    const assignments: Record<string, string> = {};
    if (raw.assignments && typeof raw.assignments === 'object') {
      for (const [key, value] of Object.entries(raw.assignments)) {
        if (typeof value === 'string' && value) assignments[key] = value;
      }
    }
    return { version: 1, assignments };
  } catch {
    return fallback;
  }
}

export function serializeManifest(manifest: RobotManifest): string {
  const assignments = Object.fromEntries(
    Object.entries(manifest.assignments).sort(([a], [b]) => a.localeCompare(b)),
  );
  return JSON.stringify({ version: manifest.version, assignments }, null, 2) + '\n';
}

export function withAssignment(
  manifest: RobotManifest,
  key: string,
  partId: string | null,
): RobotManifest {
  const assignments = { ...manifest.assignments };
  if (partId === null) delete assignments[key];
  else assignments[key] = partId;
  return { version: manifest.version, assignments };
}
