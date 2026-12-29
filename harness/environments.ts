/**
 * What stands around the robot, headless: every shape at its extremes, every
 * ready-made environment under every robot, edits in and out, and the same
 * run twice.
 *
 *   npm run test:environments
 *   npm run test:environments -- --update   rewrite harness/environments-golden.json
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finish, HERE, memoryHost, ok, section, type MemoryHost } from './kit';
import { ENVIRONMENTS } from '../src/core/project/environments';
import { find, parseXml, walk } from '../src/core/project/mjcf';
import {
  defaultSize, OBSTACLE_SHAPES, readObstacle, reachOf, renderObstacle, ROBOT_NAMES, SHAPE_INFO, SIDES, specFrom,
  type DimKey, type ObstacleSpec,
} from '../src/core/project/obstacles';
import { createRobot, editEnvironment } from '../src/core/project/ops';
import { modelSource, planScene, SCENE_PATH, sceneObjects, type SceneEdit } from '../src/core/project/scene';
import { sceneRequest, type SceneRequest } from '../src/core/agent/surroundings';
import { TEMPLATE_FILES } from '../src/core/project/template';
import { buildReplay, parseReplay } from '../src/core/replay/replay';
import { FAMILIES, normalizeSpec } from '../src/core/robots/generate';
import { SimEngine, tryModel, type TickRecord } from '../src/core/sim/engine';

const goldenPath = join(HERE, 'environments-golden.json');
const update = process.argv.includes('--update');
const golden: Record<string, string> = {};

const compile = (assets: Record<string, Uint8Array>) => (files: Record<string, string>) => {
  const { modelXml, assets: all } = modelSource(files, assets);
  return tryModel(modelXml, all);
};
const edit = (h: MemoryHost, e: SceneEdit) => editEnvironment(h, compile(h.assets), e);
async function refused(h: MemoryHost, e: SceneEdit, why: RegExp, what: string): Promise<void> {
  const before = h.text[SCENE_PATH];
  let message = '';
  try {
    await edit(h, e);
  } catch (x) {
    message = x instanceof Error ? x.message : String(x);
  }
  ok(why.test(message), `${what} (said: ${message || 'nothing'})`);
  ok(h.text[SCENE_PATH] === before, `${what}, and nothing is saved`);
}

async function run(h: MemoryHost, seconds: number): Promise<{ hash: string; last: TickRecord; first: TickRecord; tilt: number }> {
  const engine = await SimEngine.create({ ...modelSource(h.text, h.assets), script: h.text['main.control.js'], seed: 42, decimation: 10 }, () => {});
  const first = engine.step();
  let last = first;
  let tilt = 0;
  for (let i = 1; i < seconds * 50; i++) {
    last = engine.step();
    for (const n of ['trunk', 'chassis']) if (last.bodies[n]) tilt = Math.max(tilt, last.bodies[n][3]);
  }
  const hash = engine.checksum();
  engine.dispose();
  return { hash, last, first, tilt };
}

const robots: Record<string, MemoryHost> = {};
for (const f of FAMILIES) {
  robots[f.id] = memoryHost({ 'project.json': '{}' });
  await createRobot(robots[f.id], normalizeSpec({ family: f.id }));
}
const starter = memoryHost(Object.fromEntries(TEMPLATE_FILES.map((f) => [f.path, f.content])));
const vendored = join(HERE, '..', 'src', 'assets', 'robots', 'trs_so_arm100');
const soArm = memoryHost({ 'robot.xml': readFileSync(join(vendored, 'bionic.robot.xml'), 'utf8'), 'main.control.js': 'function control() { return null; }' });
for (const f of readdirSync(join(vendored, 'assets')).filter((n) => n.endsWith('.stl'))) soArm.assets[`assets/${f}`] = new Uint8Array(readFileSync(join(vendored, 'assets', f)));
const copyOf = (h: MemoryHost): MemoryHost => {
  const next = memoryHost(h.text);
  Object.assign(next.assets, h.assets);
  return next;
};
const everyRobot: [string, MemoryHost][] = [...Object.entries(robots), ['starter', starter], ['so-arm100', soArm]];

await section('shapes: what is written can be read back exactly', () => {
  for (const shape of OBSTACLE_SHAPES) {
    const { dims } = SHAPE_INFO[shape];
    const sizes = [defaultSize(shape), ...(['min', 'max'] as const).map((k) => Object.fromEntries(Object.entries(dims).map(([d, v]) => [d, v[k]])))];
    for (let i = 0; i < 12; i++) sizes.push(Object.fromEntries(Object.entries(dims).map(([d, v], j) => [d, Number((v.min + (v.max - v.min) * (((i * 7 + j * 5) % 13) / 13)).toFixed(4))])));
    sizes.forEach((size, i) => {
      const spec: ObstacleSpec = {
        shape, name: `thing_${i}`, size: size as Partial<Record<DimKey, number>>, pos: [0.1234 * i, -0.0567 * i, i % 3 ? 0 : 0.05], turn: [0, 37, 90, 180.25, 359.99][i % 5],
        loose: SHAPE_INFO[shape].canMove && i % 2 === 0, mass: SHAPE_INFO[shape].canMove && i % 2 === 0 ? 0.25 : SHAPE_INFO[shape].mass, color: ['#b98a4e', '#000000', '#ffffff', '#0f6f55'][i % 4],
      };
      spec.pos = spec.pos.map((v) => Number(v.toFixed(4))) as [number, number, number];
      const text = renderObstacle(spec);
      const back = readObstacle(find(parseXml(text), 'body')!, text);
      ok(JSON.stringify(back && Object.entries(back).sort()) === JSON.stringify(Object.entries(spec).sort()), `${shape} ${JSON.stringify(size)} reads back (${JSON.stringify(back)})`);
      ok(!/e-|NaN|undefined|Infinity/.test(text.replace(/name="[^"]*"/g, '')), `${shape}: plain numbers`);
    });
  }
});

await section('shapes: fixed ones stay, loose ones rest where they were put', async () => {
  for (const which of ['value', 'min', 'max'] as const) {
    const h = copyOf(robots.head);
    const add = OBSTACLE_SHAPES.map((shape, i) => ({
      shape, name: shape, pos: [5 * (i % 3) + 5, 5 * Math.floor(i / 3)], movable: SHAPE_INFO[shape].canMove, size: Object.fromEntries(Object.entries(SHAPE_INFO[shape].dims).map(([k, d]) => [k, d[which]])),
    }));
    const { clashes } = await edit(h, { add });
    ok(clashes.length === 0, `${which} sizes: nothing overlaps (${clashes.join('; ')})`);
    const { first, last } = await run(h, 3);
    for (const [name, b] of Object.entries(last.bodies)) {
      const slip = Math.hypot(...[0, 1, 2].map((k) => b[k] - first.bodies[name][k]));
      ok(slip < 0.002, `${which} ${name} rests (moved ${(slip * 1000).toFixed(2)} mm)`);
    }
    ok(Object.keys(last.bodies).length === 3, `${which}: box, ball and post are loose`);
  }
});

await section('edits: in, changed, out, and back to the bare robot', async () => {
  const h = copyOf(robots.rover);
  const bare = (await run(h, 2)).hash;
  const before = JSON.stringify(h.text);
  const { added } = await edit(h, { add: [{ shape: 'box' }, { shape: 'box', side: 'left' }, { shape: 'ramp', pos: [1, 0], turn_deg: -90 }] });
  ok(added.join() === 'box_1,box_2,ramp_1', `named after their shape (${added.join()})`);
  const at = (n: string) => sceneObjects(h.text[SCENE_PATH]).find((o) => o.name === n)!;
  ok(at('box_1').pos[0] > 0 && at('box_1').pos[1] === 0, `the first goes straight ahead (${at('box_1').pos.join()})`);
  ok(at('box_2').pos[1] > 0 && Math.abs(at('box_2').pos[0]) <= at('box_2').pos[1], `left is left (${at('box_2').pos.join()})`);
  ok(at('ramp_1').turn === 270, 'turns are kept between 0 and 360');
  await edit(h, { change: [{ name: 'box_1', pos: [0.5, 0.1], size: { height: 0.2 }, movable: true, mass_kg: 0.4 }] });
  const b = at('box_1').spec!;
  ok(b.pos.join() === '0.5,0.1,0' && b.size.height === 0.2 && b.size.length === 0.08 && b.loose && b.mass === 0.4, 'only what was asked changes');
  ok(h.text['robot.xml'] === robots.rover.text['robot.xml'], 'the robot file is never touched');
  ok((await run(h, 2)).hash !== bare, 'the run is a different one');
  await edit(h, { remove: ['box_1', 'box_2', 'ramp_1'] });
  ok(h.text[SCENE_PATH] === undefined && JSON.stringify(h.text) === before, 'taking everything away leaves no file behind');
  ok((await run(h, 2)).hash === bare, 'and the bare robot runs exactly as before');
  await edit(h, { preset: 'maze', add: [{ shape: 'ball', name: 'marble' }] });
  ok(at('marble') && at('north'), 'a preset and an extra in one go');
  await edit(h, { preset: 'empty' });
  ok(h.text[SCENE_PATH] === undefined, 'an empty floor needs no file');
});

await section('hand-written scenes are respected', async () => {
  const h = copyOf(robots.rover);
  const mine = `<mujoco model="mine">
  <include file="robot.xml"/>
  <!-- my own bridge -->
  <worldbody>
    <body name="bridge" pos="0.8 0 0.05" euler="0 0 0.3"><geom name="deck" type="box" size="0.2 0.1 0.005"/><geom name="rail" type="capsule" size="0.004" fromto="-0.2 0.1 0.03 0.2 0.1 0.03"/></body> <!-- keep -->
    <geom name="kerb" type="box" size="0.02 0.3 0.01" pos="1.5 0 0.01"/>
  </worldbody>
</mujoco>
`;
  await edit(h, { mjcf: mine });
  ok(h.text[SCENE_PATH] === mine, 'saved as written');
  ok(sceneObjects(mine).map((o) => `${o.name}:${o.spec === null}`).join() === 'bridge:true,kerb:true', 'listed, but not as one of our shapes');
  await edit(h, { change: [{ name: 'bridge', pos: [0.9, 0.1], turn_deg: 90 }], add: [{ shape: 'post', name: 'pole', pos: [1.2, 0.3] }] });
  const now = h.text[SCENE_PATH];
  ok(now.includes('pos="0.9 0.1 0.05"') && !now.includes('euler') && now.includes('<!-- my own bridge -->') && now.includes('<!-- keep -->') && now.includes('fromto'), 'moved and turned in place, comments kept');
  await refused(h, { change: [{ name: 'bridge', size: { length: 1 } }] }, /written by hand/, 'resizing it is refused');
  await edit(h, { remove: ['bridge', 'kerb', 'pole'] });
  ok(h.text[SCENE_PATH] === undefined || h.text[SCENE_PATH].includes('<!--'), 'and can be removed');
  // A default shape changed by hand stops being ours.
  await edit(h, { preset: 'empty', add: [{ shape: 'box', name: 'crate', pos: [1, 0] }] });
  h.text[SCENE_PATH] = h.text[SCENE_PATH].replace('type="box" size="0.04', 'type="box" solref="0.02 1" size="0.04');
  ok(sceneObjects(h.text[SCENE_PATH])[0].spec === null, 'a shape with an extra attribute is not rewritten behind your back');
});

await section('bad requests change nothing', async () => {
  const h = copyOf(robots.arm);
  await edit(h, { add: [{ shape: 'wall', name: 'fence', pos: [0.6, 0] }] });
  const cases: [SceneEdit, RegExp, string][] = [
    [{ add: [{ shape: 'pyramid' }] }, /unknown shape/, 'a shape that does not exist'],
    [{ add: [{ shape: 'box', name: 'fence', pos: [1, 1] }] }, /already used/, 'a name twice'],
    [{ add: [{ shape: 'box', name: 'trunk', pos: [1, 1] }] }, /kept for a robot/, 'a name another robot needs'],
    [{ add: [{ shape: 'box', name: 'a"/><option', pos: [1, 1] }] }, /names start/, 'markup in a name'],
    [{ add: [{ shape: 'wall', movable: true }] }, /always fixed/, 'a loose wall'],
    [{ add: [{ shape: 'ball', size: { height: 1 } }] }, /has no "height"/, 'a size the shape does not have'],
    [{ add: [{ shape: 'box', size: { height: -1 } }] }, /between/, 'a negative size'],
    [{ add: [{ shape: 'box', pos: [Number.NaN, 0] }] }, /pos is/, 'a place that is not a number'],
    [{ add: [{ shape: 'box', pos: [1, 1], color: 'red" evil="' }] }, /color/, 'a colour that is not one'],
    [{ add: [{ shape: 'box', side: 'above' }] }, /side is/, 'a side that does not exist'],
    [{ preset: 'moon' }, /no environment/, 'an environment that does not exist'],
    [{ remove: ['nobody'] }, /there is no "nobody".*fence/, 'removing what is not there'],
    [{ change: [{ name: 'fence', shape: 'box' }] }, /remove it and add/, 'turning a wall into a box'],
    [{ mjcf: '<mujoco><worldbody/></mujoco>' }, /include/, 'a scene without the robot'],
    [{ mjcf: '<mujoco><include file="robot.xml"/><option timestep="0.01"/></mujoco>' }, /belongs in robot\.xml/, 'a scene that changes the physics'],
    [{ mjcf: '<mujoco><include file="robot.xml"/><worldbody><body name="x"><geom type="nonsense"/></body></worldbody></mujoco>' }, /could not build/, 'a scene MuJoCo refuses'],
    [{ mjcf: '<mujoco><include file="robot.xml"/>' }, /not valid XML/, 'broken XML'],
  ];
  for (const [e, why, what] of cases) await refused(h, e, why, what);
});

await section('something inside the robot is noticed', async () => {
  const arm = copyOf(robots.arm);
  ok((await edit(arm, { add: [{ shape: 'post', name: 'spike', pos: [0, 0] }] })).clashes.join() === 'spike starts inside the robot', 'even when neither of them can move');
  const rover = copyOf(robots.rover);
  ok((await edit(rover, { add: [{ shape: 'box', name: 'crate', pos: [0.05, 0] }] })).clashes.length === 1, 'under a rover');
  ok((await edit(rover, { preset: 'empty', add: [{ shape: 'patch', pos: [0, 0], size: { length: 0.5, width: 0.5 } }] })).clashes.length === 0, 'but standing on a patch of floor is fine');
  ok((await edit(rover, { preset: 'empty', add: [{ shape: 'wall', name: 'a', pos: [1, 0] }, { shape: 'wall', name: 'b', pos: [1, 0], turn_deg: 90 }] })).clashes.length === 0, 'and so are two walls that meet');
});

await section('every environment works under every robot', async () => {
  for (const [name, robot] of everyRobot) {
    for (const env of ENVIRONMENTS) {
      const h = copyOf(robot);
      const { clashes, objects } = await edit(h, { preset: env.id });
      // This arm starts lying stretched out, 45 cm long. It does not fit between these walls, and the app must say so.
      if (name === 'so-arm100' && ['maze', 'warehouse'].includes(env.id)) ok(clashes.length > 0, `${name} in ${env.id}: said not to fit`);
      else ok(clashes.length === 0, `${name} in ${env.id}: starts clear (${clashes.join('; ')})`);
      ok(objects.length === env.objects.length && objects.every((o) => o.spec), `${name} in ${env.id}: all of it can be edited`);
      if (name === 'starter') continue;
      const { last, tilt, hash } = await run(h, 12);
      if (robots[name]) golden[`${env.id}/${name}`] = hash;
      ok(tilt < 35, `${name} in ${env.id}: does not fall over (${tilt.toFixed(0)} degrees)`);
      if (name === 'arm') ok(last.bodies.cube[2] < 0.1 && last.bodies.cube[1] > -0.03, `${name} in ${env.id}: still has its cube (${last.bodies.cube.map((x) => x.toFixed(2)).join()})`);
      if (process.env.SHOW && last.bodies[name === 'rover' ? 'chassis' : 'trunk']) console.log(`    ${name} in ${env.id}: ${last.bodies[name === 'rover' ? 'chassis' : 'trunk'].map((x) => x.toFixed(2)).join(' ')}, most tilt ${tilt.toFixed(0)}`);
    }
  }
});

await section('things find their own place, out of the arm\'s way', async () => {
  for (const [name, robot] of everyRobot) {
    for (const side of SIDES) {
      const h = copyOf(robot);
      const { clashes, objects } = await edit(h, { add: OBSTACLE_SHAPES.map((shape) => ({ shape, side })) });
      const spots = objects.map((o) => ({ name: o.name, pos: o.pos, half: reachOf(o.spec!) }));
      const touching = spots.flatMap((a, i) => spots.slice(i + 1).filter((b) => [0, 1].every((k) => Math.abs(a.pos[k] - b.pos[k]) < a.half[k] + b.half[k])).map((b) => `${a.name}+${b.name}`));
      ok(clashes.length === 0 && touching.length === 0, `one of everything on the ${side} of ${name} (${[...clashes, ...touching].join('; ')})`);
      ok(spots.every((s) => Math.hypot(s.pos[0], s.pos[1]) < 2.2), `all of it near ${name} (${spots.map((s) => s.pos.slice(0, 2).join()).join(' ')})`);
    }
  }
  const alone = await run(robots.arm, 9);
  for (const shape of OBSTACLE_SHAPES) {
    const h = copyOf(robots.arm);
    await edit(h, { add: [{ shape }] });
    const { cube } = (await run(h, 9)).last.bodies;
    ok(Math.hypot(cube[0] - alone.last.bodies.cube[0], cube[1] - alone.last.bodies.cube[1]) < 0.01, `the arm still moves its cube with a ${shape} about`);
  }
});

await section('obstacles do something', async () => {
  const far = async (add: SceneEdit['add']) => {
    const h = copyOf(robots.walker);
    if (add) await edit(h, { add });
    return (await run(h, 12)).last.bodies;
  };
  const free = (await far(undefined)).trunk[0];
  const wall = (await far([{ shape: 'wall', pos: [0.5, 0], turn_deg: 90 }])).trunk[0];
  ok(free > 1 && wall < 0.5, `a wall stops the walker (${free.toFixed(2)} m without, ${wall.toFixed(2)} m with)`);
  const rover = copyOf(robots.rover);
  await edit(rover, { add: [{ shape: 'box', name: 'crate', pos: [0.2, 0], movable: true, mass_kg: 0.05 }] });
  const pushed = (await run(rover, 4)).last.bodies.crate;
  ok(pushed[0] > 0.3, `the rover pushes a loose box along (from 0.20 to ${pushed[0].toFixed(2)} m)`);
  // Legs used to pass through anything that was not under a foot.
  const post = copyOf(robots.walker);
  await edit(post, { add: [{ shape: 'box', name: 'beam', pos: [0.3, 0, 0.04], size: { length: 0.02, width: 0.5, height: 0.02 } }] });
  const beam = await run(post, 12);
  ok(beam.last.bodies.trunk[0] < 0.4, `a beam at shin height stops the legs (${beam.last.bodies.trunk[0].toFixed(2)} m)`);
  const old = copyOf(robots.walker);
  old.text['robot.xml'] = old.text['robot.xml'].replace(/contype="2"/g, 'contype="0"');
  await edit(old, { add: [{ shape: 'box', name: 'beam', pos: [0.3, 0, 0.04], size: { length: 0.02, width: 0.5, height: 0.02 } }] });
  ok((await run(old, 12)).hash === beam.hash, 'also for a robot saved before there were obstacles');
  // "Put a ramp in front of it" is on a button. The first thing people try should not topple the robot.
  for (const shape of ['ramp', 'steps', 'bump', 'patch']) {
    const w = copyOf(robots.walker);
    await edit(w, { add: [{ shape }] });
    const { last, tilt } = await run(w, 14);
    ok(tilt < 30 && last.bodies.trunk[0] > 1.2, `the walker gets past a default ${shape} (${last.bodies.trunk[0].toFixed(2)} m, ${tilt.toFixed(0)} degrees)`);
  }
  const h = copyOf(robots.walker);
  await edit(h, { add: [{ shape: 'ramp', pos: [0.5, 0], size: { length: 0.5, height: 0.03 } }] });
  const engine = await SimEngine.create({ ...modelSource(h.text, h.assets), script: h.text['main.control.js'], seed: 42, decimation: 10 }, () => {});
  let top = 0;
  for (let i = 0; i < 600; i++) top = Math.max(top, engine.step().bodies.trunk[2]);
  engine.dispose();
  ok(top > 0.16, `it climbs a ramp (${(top * 1000).toFixed(0)} mm high, 140 on the flat)`);
});

await section('the maze has one way out, wide enough for a robot', () => {
  const walls = ENVIRONMENTS.find((e) => e.id === 'maze')!.objects.filter((o) => o.shape === 'wall').map((o) => {
    const s = specFrom(o);
    const [hx, hy] = reachOf(s);
    return [o.pos[0], o.pos[1], hx, hy];
  });
  const STEP = 0.05;
  const ROOM = 0.14; // half a robot
  const blocked = (x: number, y: number) => walls.some(([wx, wy, hx, hy]) => Math.abs(x - wx) < hx + ROOM && Math.abs(y - wy) < hy + ROOM);
  const seen = new Set(['0,0']);
  const queue: [number, number, number][] = [[0, 0, 0]];
  const exits: [number, number, number][] = [];
  for (let c = queue.shift(); c; c = queue.shift()) {
    const [i, j, d] = c;
    if (Math.abs(i * STEP) > 1.5 || Math.abs(j * STEP) > 1.5) {
      exits.push(c);
      continue;
    }
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const key = `${i + a},${j + b}`;
      if (seen.has(key) || blocked((i + a) * STEP, (j + b) * STEP)) continue;
      seen.add(key);
      queue.push([i + a, j + b, d + 1]);
    }
  }
  ok(exits.length > 0 && exits[0][0] * STEP > 1.4 && exits[0][1] * STEP < -0.6, `out at the front right (${exits[0]?.join()})`);
  ok((exits[0]?.[2] ?? 0) * STEP > 4, `and it takes some finding (${((exits[0]?.[2] ?? 0) * STEP).toFixed(1)} m)`);
});

await section('the guide understands plain requests', () => {
  const ask = (text: string, now: SceneEdit['add'] = []) =>
    sceneRequest(text.toLowerCase(), sceneObjects(planScene({ 'robot.xml': '' }, { add: now.map((o) => ({ pos: [1, 1], ...o })) }).xml ?? ''));
  const shapes = (text: string) => {
    const r = ask(text);
    return r && r !== 'blind' ? (r.edit.preset ?? r.edit.add?.map((o) => `${o.shape}${o.side === 'front' || !o.side ? '' : `@${o.side}`}${o.movable ? '*' : ''}`).join()) : r;
  };
  const cases: [string, string | null][] = [
    ['Put it in a maze', 'maze'], ['put it on a cluttered desk', 'desk'], ['a rover in a maze', 'maze'], ['set up an obstacle course', 'obstacle-course'],
    ['a robot vacuum for the living room', 'room'], ['test it on rough terrain', 'rough-ground'], ['drive around a warehouse', 'warehouse'],
    ['Put a ramp in front of it', 'ramp'], ['add three boxes', 'box,box,box'], ['add 2 posts on the left', 'post@left,post@left'], ['put a wall behind the robot', 'wall@back'],
    ['can it climb stairs?', 'steps'], ['give it a ball to push', 'ball*'], ['add some obstacles', 'box,post,wall'], ['put boxes around it', 'box,box@left,box@right'],
    ['add a wall and a couple of crates', 'wall,box,box'], ['add ice', 'patch'], ['put four loose crates in its way', 'box*,box*,box*,box*'],
    ['make a ramp', 'ramp'], ['Put this around the robot: two boxes and a ball', 'box,box,ball'], ['Put this around the robot: stairs', 'steps'],
    // Not about surroundings.
    ['build me a small robot dog', null], ['i want an arm that picks things up', null], ['make a rover with four wheels', null], ['a desk companion that looks around', null],
    ['the motor is out of stock', null], ['make the reach longer', null], ['design a box for the electronics', null], ['print a case', null], ['make the walls thicker', null],
    ['make its steps longer', null], ['take bigger steps', null], ['what does it cost?', null], ['make it wave hello', null], ['remove the gripper', null], ['an arm that can reach over the table', null],
    ['make it bigger', null], ['will the motors hold up?', null], ['drive slower', null], ['i want an arm that stacks blocks', null], ['make a box', null],
    ['Put this around the robot: a dragon', null],
  ];
  for (const [text, want] of cases) ok(shapes(text) === want, `"${text}": ${String(want)} (got ${String(shapes(text))})`);
  for (const text of ['make it avoid obstacles', 'can it find its way out of a maze?', 'teach it to steer around boxes']) ok(ask(text) === 'blind', `"${text}" is more than the guide can do`);
  const edit = (text: string, now?: SceneEdit['add']) => JSON.stringify((ask(text, now) as SceneRequest | null)?.edit ?? null);
  ok(edit('add a 5 cm box') === '{"add":[{"shape":"box","side":"front","size":{"length":0.05,"width":0.05,"height":0.05}}]}', `sizes (${edit('add a 5 cm box')})`);
  ok(edit('put a 10 cm high wall 40 cm in front of it') === '{"add":[{"shape":"wall","side":"front","size":{"height":0.1},"pos":[0.4,0]}]}', `heights and distances (${edit('put a 10 cm high wall 40 cm in front of it')})`);
  const there = [{ shape: 'ramp', name: 'ramp_1' }, { shape: 'box', name: 'box_1' }, { shape: 'box', name: 'box_2' }];
  ok(edit('remove the ramp', there) === '{"remove":["ramp_1"]}', 'one thing goes');
  ok(edit('take away the boxes', there) === '{"remove":["box_1","box_2"]}', 'or all of a kind');
  ok(edit('clear the obstacles', there) === '{"preset":"empty"}', 'or everything');
  ok(edit('make the ramp steeper', there) === '{"change":[{"name":"ramp_1","size":{"height":0.028}}]}', `or it changes (${edit('make the ramp steeper', there)})`);
  ok(edit('clear the obstacles') === 'null', 'nothing to clear on a bare floor');
});

await section('names, replays and swapped robots', async () => {
  for (const f of FAMILIES) for (const n of walk(parseXml(robots[f.id].text['robot.xml']))) if (n.tag === 'body') ok(ROBOT_NAMES.has(n.attrs.name), `${n.attrs.name} is kept for robots`);
  const bare = memoryHost({ 'project.json': '{}' });
  await createRobot(bare, normalizeSpec({ family: 'arm', params: { gripper: 0 } }));
  for (const n of walk(parseXml(bare.text['robot.xml']))) if (n.tag === 'body') ok(ROBOT_NAMES.has(n.attrs.name), `${n.attrs.name} is kept for robots`);
  const h = copyOf(robots.arm);
  await edit(h, { preset: 'desk' });
  const scene = h.text[SCENE_PATH];
  await createRobot(h, normalizeSpec({ family: 'walker' }));
  ok(h.text[SCENE_PATH] === scene && (await compile(h.assets)(h.text)).valid, 'a new robot stands in the same surroundings');
  const replay = parseReplay(JSON.stringify(buildReplay({
    files: h.text, name: 'x', seed: 42, decimation: 10, engine: {}, ticks: 1, controlDt: 0.02, finalTime: 0.02, checksum: '', checkpoints: [], created: '',
  })));
  ok(replay.files[SCENE_PATH] === scene, 'a replay carries its surroundings');
});

await section('same surroundings, same run', async () => {
  const h = copyOf(robots.rover);
  await edit(h, { preset: 'obstacle-course' });
  const [a, b] = [await run(h, 6), await run(h, 6)];
  ok(a.hash === b.hash, 'twice in a row');
  if (update) {
    writeFileSync(goldenPath, `${JSON.stringify(golden, null, 2)}\n`);
    console.log(`  golden updated: ${Object.keys(golden).length} hashes`);
    return;
  }
  let saved: Record<string, string> = {};
  try { saved = JSON.parse(readFileSync(goldenPath, 'utf8')) as Record<string, string>; } catch { /* reported below */ }
  for (const [k, hash] of Object.entries(golden)) ok(saved[k] === hash, `${k}: ${hash} matches ${saved[k] ?? 'nothing (run with --update)'}`);
});

finish();
