/**
 * The built-in robot library: license-verified models vendored under
 * src/assets/robots/<id>/ (Menagerie pattern — per-directory LICENSE and a
 * SOURCE.json recording upstream + commit). Loading a robot writes its
 * project files and mesh assets into the current project.
 */
import soArm100Xml from '../../assets/robots/trs_so_arm100/bionic.robot.xml?raw';

const soArm100Meshes = import.meta.glob('../../assets/robots/trs_so_arm100/assets/*.stl', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export interface RobotEntry {
  id: string;
  name: string;
  license: string;
  source: string;
  robotXml: string;
  controlJs: string;
  /** manifest assignments for the robot's real-world parts */
  assignments: Record<string, string>;
  /** asset path in the project -> URL to fetch the bytes from */
  assetUrls: Record<string, string>;
}

const SO_ARM_CONTROL = `// SO-ARM100 demo: wave between the home pose and a reach pose.
//
// control(t, obs) runs at 50 Hz of simulated time; robot.spec lists the
// actuators and their ranges. Deterministic: same seed => identical run.

var HOME = { Rotation: 0, Pitch: -1.57, Elbow: 1.57, Wrist_Pitch: 1.57, Wrist_Roll: -1.57, Jaw: 0 };

var WAKE = 3; // seconds to ease from wherever the arm starts to the home pose
var from = null;

function control(t, obs) {
  if (!from) {
    from = {};
    for (var name in HOME) from[name] = obs.joints[name].pos;
  }
  var u = Math.min(1, t / WAKE);
  u = u * u * (3 - 2 * u);
  var blend = 0.5 - 0.5 * Math.cos(2 * Math.PI * 0.15 * Math.max(0, t - WAKE));
  var goal = {
    Rotation: HOME.Rotation + 0.9 * blend,
    Pitch: HOME.Pitch + 0.7 * blend,
    Elbow: HOME.Elbow - 0.6 * blend,
    Wrist_Pitch: HOME.Wrist_Pitch - 0.5 * blend,
    Wrist_Roll: HOME.Wrist_Roll,
    Jaw: 0.6 * blend,
  };
  for (var key in goal) goal[key] = from[key] + (goal[key] - from[key]) * u;
  return goal;
}
`;

function meshAssetUrls(glob: Record<string, string>): Record<string, string> {
  const urls: Record<string, string> = {};
  for (const [modulePath, url] of Object.entries(glob)) {
    const name = modulePath.slice(modulePath.lastIndexOf('/') + 1);
    urls[`assets/${name}`] = url;
  }
  return urls;
}

export const ROBOT_LIBRARY: RobotEntry[] = [
  {
    id: 'trs_so_arm100',
    name: 'SO-ARM100 (Menagerie)',
    license: 'Apache-2.0',
    source: 'https://github.com/google-deepmind/mujoco_menagerie/tree/main/trs_so_arm100',
    robotXml: soArm100Xml,
    controlJs: SO_ARM_CONTROL,
    assignments: {
      'actuator:Rotation': 'feetech-sts3215',
      'actuator:Pitch': 'feetech-sts3215',
      'actuator:Elbow': 'feetech-sts3215',
      'actuator:Wrist_Pitch': 'feetech-sts3215',
      'actuator:Wrist_Roll': 'feetech-sts3215',
      'actuator:Jaw': 'feetech-sts3215',
    },
    assetUrls: meshAssetUrls(soArm100Meshes),
  },
];

export function robotById(id: string): RobotEntry | undefined {
  return ROBOT_LIBRARY.find((r) => r.id === id);
}
