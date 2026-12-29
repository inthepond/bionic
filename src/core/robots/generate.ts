import { motorBody, massKg, type MotorBody } from '../../catalog/specs';
import type { PartRecord } from '../../catalog/types';
import { templateById } from '../design/templates';
import type { DesignMeta, ParamSpec } from '../design/types';
import { emptyManifest, type RobotManifest } from '../project/manifest';

/**
 * Robot families: a handful of numbers in, a complete robot out. Every one
 * comes with its physics model, a control script that moves it, the parts to
 * buy and the parts to print. All of it is ordinary project text afterwards.
 */

export type FamilyId = 'arm' | 'rover' | 'walker' | 'head';

export interface RobotSpec {
  family: FamilyId;
  params: Record<string, number>;
  /** Catalog id of the motor the printed parts are shaped around. */
  motor: string;
}

export interface FamilyInfo {
  id: FamilyId;
  name: string;
  line: string;
  motor: string;
  params: Record<string, ParamSpec>;
}

export const FAMILIES: FamilyInfo[] = [
  {
    id: 'arm',
    name: 'Desk arm',
    line: 'Picks things up and puts them down',
    motor: 'feetech-sts3215',
    params: {
      reach: { label: 'Reach', value: 360, min: 320, max: 520, step: 5, unit: 'mm' },
      gripper: { label: 'Gripper', value: 1, min: 0, max: 1, step: 1 },
    },
  },
  {
    id: 'walker',
    name: 'Walker',
    line: 'Four legs, trots across the floor',
    motor: 'feetech-sts3215',
    params: {
      leg: { label: 'Leg length', value: 165, min: 140, max: 230, step: 5, unit: 'mm' },
      length: { label: 'Body length', value: 210, min: 180, max: 300, step: 5, unit: 'mm' },
      width: { label: 'Body width', value: 104, min: 92, max: 160, step: 2, unit: 'mm' },
    },
  },
  {
    id: 'rover',
    name: 'Rover',
    line: 'Drives, turns, carries a payload',
    motor: 'feetech-sts3215',
    params: {
      length: { label: 'Body length', value: 180, min: 140, max: 320, step: 5, unit: 'mm' },
      width: { label: 'Body width', value: 120, min: 100, max: 220, step: 5, unit: 'mm' },
      wheel: { label: 'Wheel diameter', value: 84, min: 56, max: 150, step: 2, unit: 'mm' },
      pairs: { label: 'Drive wheels', value: 1, min: 1, max: 2, step: 1, unit: 'pairs' },
    },
  },
  {
    id: 'head',
    name: 'Desk companion',
    line: 'Looks around, nods, watches you work',
    motor: 'dynamixel-xl330-m288',
    params: {
      width: { label: 'Head width', value: 84, min: 64, max: 150, step: 2, unit: 'mm' },
      height: { label: 'Head height', value: 58, min: 44, max: 110, step: 2, unit: 'mm' },
    },
  },
];

export function familyById(id: string): FamilyInfo | undefined {
  return FAMILIES.find((f) => f.id === id);
}

export interface GeneratedDesign {
  meta: DesignMeta;
  script: string;
  /** Bodies this one print is used for. */
  bodies: string[];
}

export interface GeneratedRobot {
  spec: RobotSpec;
  name: string;
  /** Plain-shape model; the made parts are fitted into it afterwards. */
  robotXml: string;
  controlJs: string;
  manifest: RobotManifest;
  designs: GeneratedDesign[];
}

export const PRINT_RGBA = '0.95 0.94 0.90 1';
const MOTOR_RGBA = '0.09 0.17 0.18 1';
/** Thin limbs swing past the robot's own body and the floor without touching, but obstacles (conaffinity 3) do stop them. */
const LIMB = 'contype="2" conaffinity="0"';

const m = (mm: number) => String(Number((mm / 1000).toFixed(5)));
const v = (...mm: number[]) => mm.map(m).join(' ');

function design(id: string, templateId: string, name: string, params: Record<string, number>, bodies: string[], extra: Partial<DesignMeta> = {}): GeneratedDesign {
  const t = templateById(templateId);
  if (!t) throw new Error(`no part template "${templateId}"`);
  const rounded = Object.fromEntries(Object.entries(params).map(([k, x]) => [k, Number(x.toFixed(1))]));
  return {
    meta: {
      version: 1, id, name, purpose: t.purpose, template: templateId, material: 'pla', infill: 20, wall: 1.2, params: rounded, ...extra,
    },
    script: t.script,
    bodies,
  };
}

interface Motor extends MotorBody {
  /** Shaft to the near end of the case, mm. */
  a: number;
  kg: number;
}

function motorOf(part: PartRecord): Motor {
  const body = motorBody(part);
  if (!body) throw new Error(`${part.name} has no case size on record, so nothing can be shaped around it`);
  return { ...body, a: body.w / 2, kg: massKg(part) ?? 0.06 };
}

const motorParams = (k: Motor) => ({ motorW: k.w, motorL: k.l, motorD: k.d, axis: k.a });

function motorGeom(joint: string, k: Motor, pos: [number, number, number], half: [number, number, number]): string {
  return `<geom name="motor_${joint}" type="box" pos="${v(...pos)}" size="${v(...half)}" mass="${k.kg}" contype="0" conaffinity="0" group="1" rgba="${MOTOR_RGBA}"/>`;
}

const HEADER = (model: string) => `<mujoco model="${model}">
  <compiler angle="radian" autolimits="true"/>
  <!-- a fixed solver iteration count is part of bionic's determinism contract -->
  <option timestep="0.002" iterations="30" tolerance="0" cone="elliptic" impratio="10"/>
`;

const WORLD = `    <light name="key" pos="0.4 -0.6 1.2" dir="-0.3 0.5 -0.8"/>
    <geom name="floor" type="plane" size="1.5 1.5 0.1" rgba="0.80 0.88 0.85 1"/>
`;

/** Hub-to-hub length a link needs before its fork and its motor stop overlapping. */
function minLink(k: Motor): number {
  const web = Math.sqrt((k.w / 2 + 3.8) ** 2 + (k.a + 1) ** 2) + 2;
  return Math.ceil(web + 6 + (k.l - k.a) + 3.2);
}

// ---------------------------------------------------------------------------
// Arm
// ---------------------------------------------------------------------------

function arm(spec: RobotSpec, k: Motor): Omit<GeneratedRobot, 'spec'> {
  const gripper = spec.params.gripper >= 1;
  const finger = Math.max(56, k.l * 1.35);
  const palmL = Math.max(minLink(k), k.l * 1.5);
  const handL = gripper ? palmL + finger : Math.max(84, k.l * 1.9);
  const L = Math.max(minLink(k), Math.round((spec.params.reach - handL) / 2));
  const baseH = k.d + 5;
  const rise = Math.round(k.l - k.a + 8);
  const p = motorParams(k);
  const fork = { forkW: k.w, forkD: k.d };
  const horn = Math.max(9, Math.min(k.w * 0.56, 22));

  const half = { up: [k.w / 2, k.d / 2, k.l / 2] as [number, number, number], pan: [k.w / 2, k.l / 2, k.d / 2] as [number, number, number] };
  const nextMotorZ = (len: number) => len + k.a - k.l / 2;
  const limb = (name: string, len: number) => `<geom name="${name}_core" type="capsule" fromto="0 0 ${m(18)} 0 0 ${m(len - 12)}" size="${m(k.w / 2 + 2)}" mass="0.04"/>`;

  const hand = gripper
    ? `<body name="palm" pos="0 0 ${m(L)}">
              <joint name="wrist" type="hinge" axis="0 1 0" range="-2.2 2.2"/>
              <geom name="palm_core" type="box" pos="0 0 ${m(palmL * 0.62)}" size="${v(k.w / 2 + 3, k.d / 2 + 3, palmL * 0.34)}" mass="0.04"/>
              <geom name="finger_fixed" type="box" pos="${v(-2.8, 0, palmL + finger * 0.76)}" size="${v(2.2, 10, finger * 0.24)}" mass="0.004" friction="1.6 0.02 0.001" condim="4"/>
              ${motorGeom('jaw', k, [0, 0, nextMotorZ(palmL)], half.up)}
              <site name="grip" pos="${v(0, 0, palmL + finger * 0.8)}" size="0.004"/>
              <body name="jaw" pos="0 0 ${m(palmL)}">
                <joint name="jaw" type="hinge" axis="0 1 0" range="-0.05 1.1"/>
                <geom name="finger_moving" type="box" pos="${v(2.8, 0, finger * 0.76)}" size="${v(2.2, 10, finger * 0.24)}" mass="0.01" friction="1.6 0.02 0.001" condim="4"/>
              </body>
            </body>`
    : `<body name="tool" pos="0 0 ${m(L)}">
              <joint name="wrist" type="hinge" axis="0 1 0" range="-2.2 2.2"/>
              <geom name="tool_core" type="capsule" fromto="0 0 ${m(20)} 0 0 ${m(handL - 8)}" size="${m(8)}" mass="0.03"/>
              <site name="tip" pos="0 0 ${m(handL)}" size="0.004"/>
            </body>`;

  // Put the cube where the arm can both reach it and carry it over the table.
  const hold = palmL + finger * 0.8;
  const carry = 62;
  const climb = carry + hold - (baseH + 1 + rise);
  const cubeR = Math.round(Math.min((L * 2 + handL) * 0.5, Math.sqrt(Math.max(1, (2 * L - 5) ** 2 - climb ** 2)) - 13));
  const act = (name: string, kp: number, range: string) => `    <position name="${name}" joint="${name}" kp="${kp}" dampratio="1" ctrlrange="${range}"/>`;

  const robotXml = `${HEADER('desk-arm')}
  <default>
    <joint damping="0.1" armature="0.012" frictionloss="0.03"/>
    <geom friction="0.9 0.005 0.0001"/>
  </default>

  <worldbody>
${WORLD}
    <body name="base" pos="0 0 0">
      <geom name="base_core" type="cylinder" pos="0 0 ${m(baseH / 2 - 1)}" size="${m(k.l * 0.7)} ${m(baseH / 2 - 1)}" mass="0.2"/>
      ${motorGeom('pan', k, [0, k.a - k.l / 2, baseH - 1 - k.d / 2], half.pan)}
      <body name="shoulder" pos="0 0 ${m(baseH + 1)}">
        <joint name="pan" type="hinge" axis="0 0 1" range="-3 3"/>
        <geom name="shoulder_core" type="cylinder" pos="0 0 ${m(rise * 0.4)}" size="${m(k.d * 0.55)} ${m(rise * 0.36)}" mass="0.05" ${LIMB}/>
        ${motorGeom('lift', k, [0, 0, nextMotorZ(rise)], half.up)}
        <body name="upper_arm" pos="0 0 ${m(rise)}">
          <joint name="lift" type="hinge" axis="0 1 0" range="-1.9 1.9"/>
          ${limb('upper_arm', L)}
          ${motorGeom('elbow', k, [0, 0, nextMotorZ(L)], half.up)}
          <body name="forearm" pos="0 0 ${m(L)}">
            <joint name="elbow" type="hinge" axis="0 1 0" range="-2.4 2.4"/>
            ${limb('forearm', L)}
            ${motorGeom('wrist', k, [0, 0, nextMotorZ(L)], half.up)}
            ${hand}
          </body>
        </body>
      </body>
    </body>

    <body name="cube" pos="${m(cubeR)} 0 0.0125">
      <freejoint name="cube_free"/>
      <geom name="cube_box" type="box" size="0.0125 0.0125 0.0125" mass="0.02" friction="1.4 0.02 0.001" condim="4" rgba="0.66 0.31 0.17 1"/>
    </body>
  </worldbody>

  <actuator>
${act('pan', 18, '-3 3')}
${act('lift', 95, '-1.9 1.9')}
${act('elbow', 70, '-2.4 2.4')}
${act('wrist', 25, '-2.2 2.2')}${gripper ? `\n${act('jaw', 2, '-0.05 1.1')}` : ''}
  </actuator>

  <sensor>
    <framepos name="${gripper ? 'grip_pos' : 'tip_pos'}" objtype="site" objname="${gripper ? 'grip' : 'tip'}"/>
  </sensor>
</mujoco>
`;

  const shoulderZ = baseH + 1 + rise;
  const controlJs = gripper
    ? `// Desk arm: pick the cube up, carry it across, put it down, bring it back.
//
// control(t, obs) runs 50 times per simulated second and returns motor angles
// in radians. Lengths below are millimetres and match the robot model.

var SPEED = 1;                 // 2 = twice as fast
var UPPER = ${L}, FORE = ${L};       // joint to joint
var HAND = ${Math.round(hold)};                // wrist to the grip point
var SHOULDER = ${Math.round(shoulderZ)};           // table to the lifting joint
var REACH = ${cubeR};              // how far out the cube sits
var CARRY = ${carry};               // how high it carries the cube
var OPEN = 0.62, SHUT = 0.02;  // jaw angles

// where the hand should be: [seconds, turn, reach, height, jaw]
// It comes down 3 mm clear of the cube, and closing the jaw slides the cube
// over, so it is set down from HELD to land back where it started.
var HELD = REACH - 3;
var STEPS = [
  [0.0, 0.0, REACH, CARRY, OPEN],
  [1.4, 0.0, REACH, CARRY, OPEN],
  [2.6, 0.0, REACH, 16, OPEN],
  [3.4, 0.0, REACH, 16, SHUT],
  [4.6, 0.0, REACH, CARRY, SHUT],
  [6.4, 1.2, HELD, CARRY, SHUT],
  [7.6, 1.2, HELD, 17, SHUT],
  [8.2, 1.2, HELD, 17, OPEN],
  [9.4, 1.2, HELD, CARRY, OPEN],
  [10.4, 1.2, REACH, CARRY, OPEN],
  [11.4, 1.2, REACH, 16, OPEN],
  [12.2, 1.2, REACH, 16, SHUT],
  [13.4, 1.2, REACH, CARRY, SHUT],
  [15.2, 0.0, HELD, CARRY, SHUT],
  [16.4, 0.0, HELD, 17, SHUT],
  [17.0, 0.0, HELD, 17, OPEN],
  [18.2, 0.0, REACH, CARRY, OPEN]
];

function poseAt(t) {
  var end = STEPS[STEPS.length - 1][0];
  t = t % end;
  for (var i = 1; i < STEPS.length; i++) {
    if (t <= STEPS[i][0]) {
      var a = STEPS[i - 1], b = STEPS[i];
      var u = (t - a[0]) / (b[0] - a[0]);
      u = u * u * (3 - 2 * u);                   // ease in and out
      return a.map(function (x, k) { return x + (b[k] - x) * u; });
    }
  }
  return STEPS[0];
}

// Joint angles that hold the hand straight down over (reach, height).
function reachFor(r, h) {
  var x = r + 15;                                // the cube sits beside the fixed finger
  var z = h + HAND - SHOULDER;
  var d = Math.min(Math.sqrt(x * x + z * z), UPPER + FORE - 1);
  var bend = Math.acos((d * d - UPPER * UPPER - FORE * FORE) / (2 * UPPER * FORE));
  var lift = Math.atan2(x, z) - Math.atan2(FORE * Math.sin(bend), UPPER + FORE * Math.cos(bend));
  return { lift: lift, elbow: bend, wrist: Math.PI - lift - bend };
}

function control(t, obs) {
  var p = poseAt(t * SPEED);
  var q = reachFor(p[2], p[3]);
  var wake = Math.min(1, t / 1.3);               // unfold gently from straight up
  wake = wake * wake * (3 - 2 * wake);
  return { pan: p[1], lift: wake * q.lift, elbow: wake * q.elbow, wrist: wake * q.wrist, jaw: p[4] };
}
`
    : `// Desk arm with a tool tip: draws a slow figure of eight in the air.
//
// control(t, obs) runs 50 times per simulated second and returns motor angles
// in radians.

var SPEED = 1;                 // 2 = twice as fast

function control(t, obs) {
  var wake = Math.min(1, t / 1.3);               // unfold gently from straight up
  t = t * SPEED;
  return {
    pan: 0.7 * Math.sin(0.8 * t),
    lift: wake * (0.55 + 0.25 * Math.sin(1.6 * t)),
    elbow: wake * (1.2 + 0.3 * Math.sin(1.6 * t + 0.8)),
    wrist: wake * (0.7 + 0.2 * Math.sin(1.6 * t + 1.6))
  };
}
`;

  const foot = Math.max(k.l * 2.5, 96);
  const designs = [
    design('base', 'base', 'Base', { foot, height: baseH, ...p }, ['base']),
    design('shoulder', 'shoulder', 'Shoulder', { rise, plate: k.d * 1.5, horn, ...p }, ['shoulder']),
    design('upper-arm', 'link', 'Upper arm', { length: L, horn, ...p, ...fork }, ['upper_arm']),
    design('forearm', 'link', 'Forearm', { length: L, horn, ...p, ...fork }, ['forearm']),
    ...(gripper
      ? [
          design('palm', 'palm', 'Gripper palm', { length: palmL, finger, horn, ...p, ...fork }, ['palm']),
          design('jaw', 'jaw', 'Gripper jaw', { finger, axis: k.a, horn, ...fork }, ['jaw']),
        ]
      : [design('tool', 'tip', 'Tool tip', { length: handL, axis: k.a, horn, ...fork }, ['tool'])]),
  ];
  const manifest = emptyManifest();
  for (const j of ['pan', 'lift', 'elbow', 'wrist', ...(gripper ? ['jaw'] : [])]) manifest.assignments[`actuator:${j}`] = spec.motor;
  manifest.assignments['compute:main'] = 'esp32-devkit';
  return { name: 'desk-arm', robotXml, controlJs, manifest, designs };
}

// ---------------------------------------------------------------------------
// Rover
// ---------------------------------------------------------------------------

function rover(spec: RobotSpec, k: Motor): Omit<GeneratedRobot, 'spec'> {
  const pairs = spec.params.pairs >= 2 ? 2 : 1;
  const wheelR = spec.params.wheel / 2;
  const length = Math.max(spec.params.length, pairs === 2 ? 4 * k.l + 8 : k.l * 2 + 60);
  const width = Math.max(spec.params.width, 2 * k.d + 24);
  const wheelW = 16;
  const h = k.w + 5.6;
  const nose = 18;
  const shaftX = pairs === 2 ? length / 2 - k.a - 10 : length / 2 - k.l - 6;
  const track = width / 2 + 4 + wheelW / 2;
  const horn = Math.max(9, Math.min(k.w * 0.56, 22));
  const wheels = pairs === 2
    ? [['front_left', shaftX, 1], ['front_right', shaftX, -1], ['rear_left', -shaftX, 1], ['rear_right', -shaftX, -1]] as const
    : [['left', shaftX, 1], ['right', shaftX, -1]] as const;
  const casterX = -length / 2 + nose + 12;

  const wheelXml = wheels.map(([side, x, s]) => `      <body name="wheel_${side}" pos="${v(x, s * track, 0)}">
        <joint name="${side}" type="hinge" axis="0 1 0" damping="0.01" armature="0.01"/>
        <geom name="wheel_${side}_core" type="cylinder" euler="1.570796 0 0" size="${v(wheelR, wheelW / 2)}" mass="0.05" friction="1.2 0.01 0.0002"/>
      </body>`).join('\n');
  const motors = wheels.map(([side, x, s]) => {
    const dir = pairs === 2 && x < 0 ? 1 : -1;
    return `      ${motorGeom(side, k, [x + dir * (k.l / 2 - k.a), s * (width / 2 - k.d / 2), 0], [k.l / 2, k.d / 2, k.w / 2])}`;
  }).join('\n');

  const robotXml = `${HEADER('rover')}
  <default>
    <geom friction="0.9 0.005 0.0001"/>
  </default>

  <worldbody>
${WORLD}
    <body name="chassis" pos="0 0 ${m(wheelR + 1)}">
      <freejoint name="chassis_free"/>
      <geom name="chassis_core" type="box" size="${v(length / 2 - 4, width / 2 - 2, h / 2)}" mass="0.2"/>
      <geom name="payload" type="box" pos="${v(-6, 0, -1)}" size="${v(28, Math.max(8, width / 2 - k.d - 6), h / 2 - 6)}" mass="0.22" contype="0" conaffinity="0" group="3"/>${pairs === 1 ? `
      <geom name="caster_ball" type="sphere" pos="${v(casterX, 0, -wheelR + 8)}" size="0.008" mass="0.017" friction="0.02 0.001 0.0001" rgba="${MOTOR_RGBA}" group="1"/>` : ''}
${motors}
      <site name="motion" pos="0 0 0"/>
${wheelXml}
    </body>
  </worldbody>

  <actuator>
${wheels.map(([side]) => `    <velocity name="${side}" joint="${side}" kv="0.4" ctrlrange="-5 5"/>`).join('\n')}
  </actuator>

  <sensor>
    <gyro name="turn_rate" site="motion"/>
    <accelerometer name="acceleration" site="motion"/>
  </sensor>
</mujoco>
`;
  const lefts = wheels.filter((w) => w[2] === 1).map((w) => w[0]);
  const rights = wheels.filter((w) => w[2] === -1).map((w) => w[0]);
  const controlJs = `// Rover: drives a loop. Wheel speeds are radians per second.
//
// control(t, obs) runs 50 times per simulated second. obs.sensors.turn_rate
// is the motion sensor, so the robot can check how fast it is really turning.

var SPEED = 1;                 // 2 = twice as fast
var FORWARD = 3.2;             // wheel speed on the straights
var TURN = 1.4;                // how much slower the inside wheels go

function control(t, obs) {
  var phase = (t * SPEED) % 12;
  var start = Math.min(1, t);                    // pull away gently
  var steer = phase < 3 ? 0 : phase < 6 ? 1 : phase < 9 ? 0 : -1;
  var left = SPEED * start * (FORWARD - (steer > 0 ? TURN * 1.5 : 0));
  var right = SPEED * start * (FORWARD - (steer < 0 ? TURN * 1.5 : 0));
  return { ${lefts.map((n) => `${n}: left`).join(', ')}, ${rights.map((n) => `${n}: right`).join(', ')} };
}
`;
  const designs = [
    design('chassis', 'chassis', 'Chassis', { length, width, shaftX, pairs, nose, caster: pairs === 1 ? wheelR : 0, ...motorParams(k) }, ['chassis']),
    design('wheel', 'wheel', 'Wheel', { diameter: wheelR * 2, width: wheelW, horn }, wheels.map(([s]) => `wheel_${s}`)),
  ];
  const manifest = emptyManifest();
  for (const [side] of wheels) manifest.assignments[`actuator:${side}`] = spec.motor;
  manifest.assignments['compute:main'] = 'esp32-devkit';
  manifest.assignments['sensor:motion'] = 'bno085';
  return { name: 'rover', robotXml, controlJs, manifest, designs };
}

// ---------------------------------------------------------------------------
// Walker
// ---------------------------------------------------------------------------

function walker(spec: RobotSpec, k: Motor): Omit<GeneratedRobot, 'spec'> {
  const thigh = Math.max(Math.ceil(k.l - k.a + 3 + k.a + 8), Math.round(spec.params.leg * 0.47));
  const shin = Math.max(70, Math.round(spec.params.leg - thigh));
  const length = Math.max(spec.params.length, 4 * k.l + 10);
  const width = Math.max(spec.params.width, 2 * k.d + 20);
  const h = k.w + 5.6;
  const wall = 2.8;
  const footD = 18;
  const shaftX = Math.round(length / 2 - k.a - 12);
  const kneeY = wall + k.d / 2;
  const horn = Math.max(9, Math.min(k.w * 0.56, 22));
  const stand = 0.86;
  // Longer or heavier legs need stiffer motors and an unhurried step.
  const legScale = (thigh + shin) / 156;
  const kp = Math.round(14 * legScale ** 2 * Math.sqrt(k.kg / 0.055));
  const cadence = Number((1.9 / Math.sqrt(legScale)).toFixed(2));
  const legs = [['fl', 1, 1], ['fr', 1, -1], ['rl', -1, 1], ['rr', -1, -1]] as const;

  const legXml = legs.map(([id, fx, s]) => `      <body name="thigh_${id}" pos="${v(fx * shaftX, s * (width / 2 + 2), 0)}" euler="${s > 0 ? '0 3.14159265 0' : '3.14159265 0 0'}">
        <joint name="hip_${id}" type="hinge" axis="0 1 0" range="-1.5 1.5"/>
        <geom name="thigh_${id}_core" type="capsule" fromto="0 ${m(kneeY * 0.6)} ${m(6)} 0 ${m(kneeY)} ${m(thigh - 14)}" size="${m(k.w / 2 + 1)}" mass="0.03" ${LIMB}/>
        ${motorGeom(`knee_${id}`, k, [0, kneeY, thigh + k.a - k.l / 2], [k.w / 2, k.d / 2, k.l / 2])}
        <body name="shin_${id}" pos="0 ${m(kneeY)} ${m(thigh)}">
          <joint name="knee_${id}" type="hinge" axis="0 1 0" range="-2.4 2.4"/>
          <geom name="shin_${id}_core" type="capsule" fromto="0 0 ${m(24)} 0 0 ${m(shin - footD)}" size="${m(5)}" mass="0.015" ${LIMB}/>
          <geom name="foot_${id}" type="sphere" pos="0 0 ${m(shin - footD / 2)}" size="${m(footD / 2)}" mass="0.005" friction="1.3 0.02 0.001" condim="4"/>
        </body>
      </body>`).join('\n');
  const hipMotors = legs.map(([id, fx, s]) =>
    `      ${motorGeom(`hip_${id}`, k, [fx * shaftX - fx * (k.l / 2 - k.a), s * (width / 2 - k.d / 2), 0], [k.l / 2, k.d / 2, k.w / 2])}`).join('\n');

  const robotXml = `${HEADER('walker')}
  <default>
    <joint damping="0.08" armature="0.012" frictionloss="0.02"/>
    <geom friction="0.9 0.005 0.0001"/>
  </default>

  <worldbody>
${WORLD}
    <body name="trunk" pos="0 0 ${m(thigh + shin + 2)}">
      <freejoint name="trunk_free"/>
      <geom name="trunk_core" type="box" size="${v(length / 2 - 4, width / 2 - 2, h / 2)}" mass="0.25"/>
      <geom name="payload" type="box" size="${v(length * 0.2, Math.max(7, width / 2 - k.d - 4), h / 2 - 5)}" mass="0.2" contype="0" conaffinity="0" group="3"/>
${hipMotors}
      <site name="motion" pos="0 0 0"/>
${legXml}
    </body>
  </worldbody>

  <actuator>
${legs.flatMap(([id]) => [`hip_${id}`, `knee_${id}`]).map((n) => `    <position name="${n}" joint="${n}" kp="${kp}" dampratio="1" ctrlrange="${n.startsWith('hip') ? '-1.5 1.5' : '-2.4 2.4'}"/>`).join('\n')}
  </actuator>

  <sensor>
    <gyro name="turn_rate" site="motion"/>
    <accelerometer name="acceleration" site="motion"/>
  </sensor>
</mujoco>
`;
  const controlJs = `// Walker: a trot. Diagonal legs swing together.
//
// control(t, obs) runs 50 times per simulated second and returns motor angles
// in radians. Lengths are millimetres and match the robot model.

var SPEED = 1;                 // steps faster above 1
var STRIDE = 44;               // how far each foot travels
var LIFT = 20;                 // how high a swinging foot goes
var STEPS_PER_SECOND = ${cadence};
var THIGH = ${thigh}, SHIN = ${Math.round(shin - footD / 2)};
var STAND = ${Math.round((thigh + shin - footD / 2) * stand)};               // hip height above the foot

// [leg, side, step phase]. Right-hand legs are mirrored, so their angles flip.
var LEGS = [['fl', 1, 0], ['fr', -1, 0.5], ['rl', 1, 0.5], ['rr', -1, 0]];

function legAngles(x, down) {
  var d = Math.min(Math.sqrt(x * x + down * down), THIGH + SHIN - 1);
  var bend = Math.acos((d * d - THIGH * THIGH - SHIN * SHIN) / (2 * THIGH * SHIN));
  var hip = Math.atan2(x, down) - Math.atan2(SHIN * Math.sin(-bend), THIGH + SHIN * Math.cos(bend));
  return { hip: hip, knee: -bend };              // knees point back
}

function control(t, obs) {
  var crouch = Math.min(1, t / 0.9);             // bend the knees, then set off
  crouch = crouch * crouch * (3 - 2 * crouch);
  var go = Math.max(0, Math.min(1, (t - 1) / 1.2));
  var out = {};
  for (var i = 0; i < LEGS.length; i++) {
    var id = LEGS[i][0], side = LEGS[i][1];
    var phase = (t * STEPS_PER_SECOND * SPEED + LEGS[i][2]) % 1;
    var x, lift = 0;
    if (phase < 0.5) {
      x = STRIDE * (0.5 - phase * 2);            // on the ground, pushing back
    } else {
      var u = (phase - 0.5) * 2;
      var s = Math.sin(Math.PI * u);
      x = STRIDE * (-0.5 + u * u * (3 - 2 * u)); // in the air, reaching forward
      lift = LIFT * s * s;                       // lands softly
    }
    var q = legAngles(go * x - 6, STAND - go * lift);
    out['hip_' + id] = -side * q.hip * crouch;
    out['knee_' + id] = -side * q.knee * crouch;
  }
  return out;
}
`;
  const designs = [
    design('trunk', 'chassis', 'Body', { length, width, shaftX, pairs: 2, nose: 14, caster: 0, ...motorParams(k) }, ['trunk']),
    design('thigh', 'thigh', 'Upper leg', { length: thigh, wall, horn, ...motorParams(k) }, legs.map(([id]) => `thigh_${id}`)),
    design('shin', 'foot', 'Lower leg', { length: shin, foot: footD, forkW: k.w, forkD: k.d, axis: k.a, horn }, legs.map(([id]) => `shin_${id}`)),
  ];
  const manifest = emptyManifest();
  for (const [id] of legs) {
    manifest.assignments[`actuator:hip_${id}`] = spec.motor;
    manifest.assignments[`actuator:knee_${id}`] = spec.motor;
  }
  manifest.assignments['compute:main'] = 'esp32-devkit';
  manifest.assignments['sensor:motion'] = 'bno085';
  return { name: 'walker', robotXml, controlJs, manifest, designs };
}

// ---------------------------------------------------------------------------
// Desk companion
// ---------------------------------------------------------------------------

function head(spec: RobotSpec, k: Motor): Omit<GeneratedRobot, 'spec'> {
  const { width, height } = spec.params;
  const depth = Math.round(height * 0.86);
  const baseH = k.d + 5;
  const rise = Math.round(k.l - k.a + 8);
  const neck = Math.round(k.w / 2 + k.a);
  const cz = neck + height / 2;
  const horn = Math.max(9, Math.min(k.w * 0.56, 22));
  const eyeZ = cz + height * 0.04;
  const p = motorParams(k);

  const robotXml = `${HEADER('desk-companion')}
  <default>
    <joint damping="0.03" armature="0.004" frictionloss="0.01"/>
    <geom friction="0.9 0.005 0.0001"/>
  </default>

  <worldbody>
${WORLD}
    <body name="base" pos="0 0 0">
      <geom name="base_core" type="cylinder" pos="0 0 ${m(baseH / 2 - 1)}" size="${m(k.l * 0.7)} ${m(baseH / 2 - 1)}" mass="0.1"/>
      ${motorGeom('turn', k, [0, k.a - k.l / 2, baseH - 1 - k.d / 2], [k.w / 2, k.l / 2, k.d / 2])}
      <body name="neck" pos="0 0 ${m(baseH + 1)}">
        <joint name="turn" type="hinge" axis="0 0 1" range="-2.6 2.6"/>
        <geom name="neck_core" type="cylinder" pos="0 0 ${m(rise * 0.4)}" size="${m(k.d * 0.55)} ${m(rise * 0.36)}" mass="0.02" ${LIMB}/>
        ${motorGeom('nod', k, [0, 0, rise + k.a - k.l / 2], [k.w / 2, k.d / 2, k.l / 2])}
        <body name="head" pos="0 0 ${m(rise)}">
          <joint name="nod" type="hinge" axis="0 1 0" range="-0.5 0.7"/>
          <geom name="head_core" type="box" pos="0 0 ${m(cz)}" size="${v(depth / 2, width / 2, height / 2)}" mass="0.05"/>
          <geom name="eye_left" type="sphere" pos="${v(depth / 2 - 6, width * 0.25, eyeZ)}" size="0.0082" mass="0.001" contype="0" conaffinity="0" group="1" rgba="${MOTOR_RGBA}"/>
          <geom name="eye_right" type="sphere" pos="${v(depth / 2 - 6, -width * 0.25, eyeZ)}" size="0.0082" mass="0.001" contype="0" conaffinity="0" group="1" rgba="${MOTOR_RGBA}"/>
          <camera name="camera" pos="${v(depth / 2 - 3, 0, eyeZ)}" xyaxes="0 -1 0 0 0 1" fovy="55"/>
        </body>
      </body>
    </body>
  </worldbody>

  <actuator>
    <position name="turn" joint="turn" kp="2.4" dampratio="1" ctrlrange="-2.6 2.6"/>
    <position name="nod" joint="nod" kp="3.2" dampratio="1" ctrlrange="-0.5 0.7"/>
  </actuator>

  <sensor>
    <framepos name="camera_pos" objtype="camera" objname="camera"/>
  </sensor>
</mujoco>
`;
  const controlJs = `// Desk companion: glances around the room, then nods at you.
//
// control(t, obs) runs 50 times per simulated second and returns motor angles
// in radians. Math.random() is seeded, so every run looks around the same way.

var SPEED = 1;                 // livelier above 1
var looks = [];                // where it glances next, filled in as it goes
for (var i = 0; i < 40; i++) looks.push([(Math.random() - 0.5) * 2, Math.random() * 0.5 - 0.15]);

function control(t, obs) {
  t = t * SPEED;
  var beat = Math.floor(t / 1.6);
  var u = Math.min(1, (t / 1.6 - beat) * 2.4);   // quick glance, then hold
  u = u * u * (3 - 2 * u);
  var from = looks[beat % looks.length], to = looks[(beat + 1) % looks.length];
  if (beat % 6 === 5) to = [0, 0];               // back to you
  if (beat % 6 === 0) from = [0, 0];
  var turn = from[0] + (to[0] - from[0]) * u;
  var nod = from[1] + (to[1] - from[1]) * u;
  if (beat % 6 === 5) nod += 0.22 * Math.max(0, Math.sin((t % 1.6) * 9)) * (1 - Math.abs(turn));
  return { turn: turn, nod: nod };
}
`;
  const designs = [
    design('base', 'base', 'Base', { foot: Math.max(k.l * 2.4, 78), height: baseH, bolts: 0, ...p }, ['base']),
    design('neck', 'shoulder', 'Neck', { rise, plate: k.d * 1.5, horn, ...p }, ['neck']),
    design('head', 'head', 'Head', { width, height, depth, neck, horn, forkW: k.w, forkD: k.d }, ['head']),
  ];
  const manifest = emptyManifest();
  manifest.assignments['actuator:turn'] = spec.motor;
  manifest.assignments['actuator:nod'] = spec.motor;
  manifest.assignments['compute:main'] = 'rpi5';
  manifest.assignments['sensor:camera'] = 'rpi-camera-3';
  return { name: 'desk-companion', robotXml, controlJs, manifest, designs };
}

const BUILDERS = { arm, rover, walker, head };

/** Fills in defaults and keeps every number inside its range. */
export function normalizeSpec(spec: { family: FamilyId; params?: Record<string, number>; motor?: string }): RobotSpec {
  const info = familyById(spec.family);
  if (!info) throw new Error(`unknown robot family "${spec.family}"; choose from ${FAMILIES.map((x) => x.id).join(', ')}`);
  const params: Record<string, number> = {};
  for (const [key, p] of Object.entries(info.params)) {
    const x = spec.params?.[key];
    params[key] = typeof x === 'number' && Number.isFinite(x) ? Math.min(p.max, Math.max(p.min, x)) : p.value;
  }
  return { family: spec.family, params, motor: spec.motor || info.motor };
}

export function generateRobot(spec: RobotSpec, parts: PartRecord[]): GeneratedRobot {
  const motor = parts.find((p) => p.id === spec.motor);
  if (!motor) throw new Error(`motor "${spec.motor}" is not in the catalog`);
  const robot = BUILDERS[spec.family](spec, motorOf(motor));
  // 12 V motors run straight off the adapter; 5 V ones need the step-down too.
  const volts = motor.specs['operating voltage'] ?? '';
  robot.manifest.assignments['power:main'] = 'meanwell-gst60a12';
  if (/3\.7\s*~\s*6/.test(volts)) robot.manifest.assignments['power:5_volt_step_down'] = 'pololu-d36v50f5';
  return { spec, ...robot };
}
