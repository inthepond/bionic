export interface ProjectFile {
  path: string;
  content: string;
}

const ROBOT_XML = `<mujoco model="bionic-arm">
  <compiler angle="radian" autolimits="true"/>
  <!-- tolerance=0 forces a fixed solver iteration count: part of the determinism contract -->
  <option timestep="0.002" iterations="30" tolerance="0"/>

  <default>
    <joint damping="0.4"/>
    <geom friction="0.9 0.005 0.0001" density="1200"/>
  </default>

  <worldbody>
    <light name="key" pos="0.4 -0.6 1.2" dir="-0.3 0.5 -0.8"/>
    <geom name="floor" type="plane" size="1.5 1.5 0.1" rgba="0.13 0.15 0.19 1"/>

    <body name="base" pos="0 0 0.05">
      <geom name="base_puck" type="cylinder" size="0.07 0.05" rgba="0.28 0.32 0.38 1"/>
      <body name="link1" pos="0 0 0.05">
        <joint name="shoulder_pan" type="hinge" axis="0 0 1" range="-3.1 3.1"/>
        <geom name="link1_capsule" type="capsule" fromto="0 0 0 0 0 0.12" size="0.038" rgba="0.92 0.55 0.12 1"/>
        <body name="link2" pos="0 0 0.12">
          <joint name="shoulder_lift" type="hinge" axis="0 1 0" range="-1.9 1.9"/>
          <geom name="link2_capsule" type="capsule" fromto="0 0 0 0 0 0.19" size="0.032" rgba="0.92 0.55 0.12 1"/>
          <body name="link3" pos="0 0 0.19">
            <joint name="elbow" type="hinge" axis="0 1 0" range="-2.4 2.4"/>
            <geom name="link3_capsule" type="capsule" fromto="0 0 0 0 0 0.17" size="0.026" rgba="0.82 0.85 0.92 1"/>
            <site name="tcp" pos="0 0 0.17" size="0.01"/>
          </body>
        </body>
      </body>
    </body>

    <body name="cube" pos="0.28 0.05 0.03">
      <freejoint name="cube_free"/>
      <geom name="cube_box" type="box" size="0.028 0.028 0.028" rgba="0.22 0.6 0.9 1"/>
    </body>
  </worldbody>

  <actuator>
    <position name="shoulder_pan" joint="shoulder_pan" kp="25" ctrlrange="-3.1 3.1"/>
    <position name="shoulder_lift" joint="shoulder_lift" kp="25" ctrlrange="-1.9 1.9"/>
    <position name="elbow" joint="elbow" kp="12" ctrlrange="-2.4 2.4"/>
  </actuator>

  <sensor>
    <jointpos name="shoulder_pan_pos" joint="shoulder_pan"/>
    <jointpos name="shoulder_lift_pos" joint="shoulder_lift"/>
    <jointpos name="elbow_pos" joint="elbow"/>
  </sensor>
</mujoco>
`;

const CONTROL_JS = `// bionic control script
//
// control(t, obs) runs at a fixed 50 Hz of SIMULATED time (never wall time).
// - t: simulated seconds since start
// - obs.joints:  { name: { pos, vel } } for every hinge/slide joint
// - obs.sensors: { name: value }
// - return: actuator targets by name (or null to hold the previous command)
// - robot.spec (global): named Observation/Action feature dicts generated
//   from the robot model — actuator names, ranges, observation keys
//
// The loop is deterministic: same script + same seed => a bit-identical run
// on every machine. Math.random() is seeded; Date.now() is sim time.

function control(t, obs) {
  return {
    shoulder_pan: 0.6 * Math.sin(2 * Math.PI * 0.2 * t),
    shoulder_lift: 0.55 + 0.35 * Math.sin(2 * Math.PI * 0.35 * t),
    elbow: -0.9 + 0.45 * Math.sin(2 * Math.PI * 0.5 * t + 1.0),
  };
}
`;

const CONTROL_PY = `# bionic control script (Python tier)
#
# Same contract as main.control.js: control(t, obs) at 50 Hz of simulated
# time, deterministic (random is seeded, time.time() is sim time).
# To use it, set "script": "main.control.py" in project.json and Run.

import math

def control(t, obs):
    return {
        'shoulder_pan': 0.6 * math.sin(2 * math.pi * 0.2 * t),
        'shoulder_lift': 0.55 + 0.35 * math.sin(2 * math.pi * 0.35 * t),
        'elbow': -0.9 + 0.45 * math.sin(2 * math.pi * 0.5 * t + 1.0),
    }
`;

const PROJECT_JSON = `{
  "name": "my-robot",
  "seed": 42,
  "decimation": 10,
  "engine": {
    "@mujoco/mujoco": "3.10.0"
  }
}
`;

const MANIFEST_JSON = `{
  "version": 1,
  "assignments": {
    "actuator:elbow": "feetech-sts3215",
    "actuator:shoulder_lift": "feetech-sts3215",
    "actuator:shoulder_pan": "feetech-sts3215",
    "compute:main": "esp32-devkit"
  }
}
`;

export const TEMPLATE_FILES: ProjectFile[] = [
  { path: 'robot.xml', content: ROBOT_XML },
  { path: 'main.control.js', content: CONTROL_JS },
  { path: 'main.control.py', content: CONTROL_PY },
  { path: 'project.json', content: PROJECT_JSON },
  { path: 'robot.manifest.json', content: MANIFEST_JSON },
];

export interface ProjectConfig {
  name: string;
  seed: number;
  decimation: number;
  /** Control script file; .py selects the Pyodide tier. */
  script: string;
  /** Set when the robot came from a family, so its shape can still be changed. */
  robot?: { family: string; params: Record<string, number>; motor: string };
  /** Printer bed, mm. */
  bed: [number, number, number];
}

export const DEFAULT_BED: [number, number, number] = [220, 220, 250];

export function scriptLanguageFor(script: string): 'js' | 'py' {
  return script.endsWith('.py') ? 'py' : 'js';
}

export function parseProjectConfig(json: string | undefined): ProjectConfig {
  const fallback: ProjectConfig = { name: 'my-robot', seed: 42, decimation: 10, script: 'main.control.js', bed: DEFAULT_BED };
  if (!json) return fallback;
  try {
    const raw = JSON.parse(json) as Partial<ProjectConfig>;
    return {
      name: typeof raw.name === 'string' ? raw.name : fallback.name,
      seed: Number.isFinite(raw.seed) ? Number(raw.seed) : fallback.seed,
      decimation:
        Number.isFinite(raw.decimation) && Number(raw.decimation) >= 1
          ? Math.floor(Number(raw.decimation))
          : fallback.decimation,
      script: typeof raw.script === 'string' && raw.script ? raw.script : fallback.script,
      ...(raw.robot && typeof raw.robot.family === 'string' ? { robot: raw.robot } : {}),
      bed:
        Array.isArray(raw.bed) && raw.bed.length === 3 && raw.bed.every((x) => Number.isFinite(x) && x > 0)
          ? raw.bed
          : fallback.bed,
    };
  } catch {
    return fallback;
  }
}

/** Rewrites chosen project.json fields and leaves the rest as the user had them. */
export function patchProjectConfig(json: string | undefined, patch: Record<string, unknown>): string {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(json ?? '{}') as Record<string, unknown>;
  } catch {
    // an unreadable file is replaced
  }
  const next = { ...raw, ...patch };
  for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
  return JSON.stringify(next, null, 2) + '\n';
}
