/**
 * Parts and robots, headless: every template at its extremes, every robot
 * family with several motors, motor swaps, files for the printer, and the
 * guide's language. Runs the same code the browser does.
 *
 *   npm run test:parts
 *   npm run test:parts -- --update   rewrite harness/parts-golden.json
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks } from '../src/core/bom/checks';
import { deriveSlots, shoppingList } from '../src/core/bom/slots';
import { buildPart } from '../src/core/design/build';
import { fromStl, to3mf, toStl } from '../src/core/design/meshFiles';
import { PART_TEMPLATES } from '../src/core/design/templates';
import { designIds, designScriptPath, designMetaPath, parseDesignMeta, type BuiltPart, type DesignMeta } from '../src/core/design/types';
import { buildPack } from '../src/core/pack/pack';
import { unzipStore, zipStore } from '../src/core/pack/zip';
import { applyEdits, find, parseXml, setAttrs } from '../src/core/project/mjcf';
import { MANIFEST_PATH, parseManifest } from '../src/core/project/manifest';
import { choosePart, createLoosePart, createRobot, deleteDesign, makePartFor, saveDesign, setStatus, slotsOf, type ProjectHost } from '../src/core/project/ops';
import { TEMPLATE_FILES } from '../src/core/project/template';
import { FAMILIES, normalizeSpec, type FamilyId } from '../src/core/robots/generate';
import { familyIn, lengthIn, specFromIdea } from '../src/core/agent/guide';
import { Fnv1a64 } from '../src/core/sim/checksum';
import { SimEngine } from '../src/core/sim/engine';
import { stallTorque, voltageRange, motorBody } from '../src/catalog/specs';
import type { PartRecord } from '../src/catalog/types';

const here = dirname(fileURLToPath(import.meta.url));
const partsDir = join(here, '..', 'src', 'catalog', 'parts');
const PARTS = readdirSync(partsDir).map((f) => JSON.parse(readFileSync(join(partsDir, f), 'utf8')) as PartRecord);
const goldenPath = join(here, 'parts-golden.json');
const update = process.argv.includes('--update');

let failures = 0;
let passed = 0;
function ok(cond: unknown, what: string): void {
  if (cond) passed++;
  else {
    failures++;
    console.error(`  FAIL ${what}`);
  }
}
async function section(name: string, fn: () => Promise<void> | void): Promise<void> {
  const before = failures;
  const t = Date.now();
  try {
    await fn();
  } catch (e) {
    failures++;
    console.error(`  FAIL ${name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
  console.log(`${failures === before ? 'PASS' : 'FAIL'}  ${name}  (${((Date.now() - t) / 1000).toFixed(1)}s)`);
}

const meta = (id: string, params: Record<string, number> = {}): DesignMeta => ({
  version: 1, id, name: id, purpose: '', material: 'pla', infill: 20, wall: 1.2, params,
});

/** Edges must each be shared by exactly two triangles, in opposite directions. */
function isWatertight(p: BuiltPart): boolean {
  const seen = new Map<string, number>();
  const t = p.mesh.triangles;
  // Vertices split for sharp normals share a position, so key by position.
  const v = p.mesh.vertices;
  const at = (i: number) => `${v[3 * i]},${v[3 * i + 1]},${v[3 * i + 2]}`;
  for (let i = 0; i < t.length; i += 3) {
    for (const [a, b] of [[t[i], t[i + 1]], [t[i + 1], t[i + 2]], [t[i + 2], t[i]]]) {
      const ka = at(a), kb = at(b);
      seen.set(`${ka}|${kb}`, (seen.get(`${ka}|${kb}`) ?? 0) + 1);
      seen.set(`${kb}|${ka}`, (seen.get(`${kb}|${ka}`) ?? 0) - 1);
    }
  }
  return [...seen.values()].every((n) => n === 0);
}

function memoryHost(initial: Record<string, string> = {}): ProjectHost & { text: Record<string, string>; assets: Record<string, Uint8Array> } {
  const text = { ...initial };
  const assets: Record<string, Uint8Array> = {};
  return {
    text, assets,
    files: () => text,
    parts: () => PARTS,
    build: (m, s) => buildPart(m, s),
    write: async (files, bin = {}) => {
      for (const [k, val] of Object.entries(files)) val === null ? delete text[k] : (text[k] = val);
      for (const [k, val] of Object.entries(bin)) val === null ? delete assets[k] : (assets[k] = val);
    },
  };
}

async function simulate(h: ReturnType<typeof memoryHost>, seconds: number) {
  const engine = await SimEngine.create(
    { modelXml: h.text['robot.xml'], script: h.text['main.control.js'], seed: 42, decimation: 10, assets: h.assets },
    () => {},
  );
  const peak: Record<string, number> = {};
  let tilt = 0;
  let last = engine.step();
  const first = last;
  let highest: Record<string, number> = {};
  for (let i = 1; i < seconds * 50; i++) {
    last = engine.step();
    engine.info.actuators.forEach((a, k) => (peak[a.name] = Math.max(peak[a.name] ?? 0, last.effort[k])));
    for (const [n, b] of Object.entries(last.bodies)) {
      tilt = n === 'cube' ? tilt : Math.max(tilt, b[3]);
      highest[n] = Math.max(highest[n] ?? 0, b[2]);
    }
  }
  const out = { hash: engine.checksum(), peak, tilt, highest, first, last };
  engine.dispose();
  return out;
}

const hashOf = (bytes: Uint8Array) => {
  const h = new Fnv1a64();
  h.updateBytes(bytes);
  return h.digest();
};

const golden: Record<string, string> = {};

await section('part templates: one watertight piece at every extreme', async () => {
  for (const t of PART_TEMPLATES) {
    const base = await buildPart(meta(t.id), t.script);
    ok(base.facts.pieces === 1, `${t.id}: default is one piece (got ${base.facts.pieces})`);
    ok(isWatertight(base), `${t.id}: default mesh is watertight`);
    ok(base.facts.massG > 0.5 && base.facts.massG < 2000, `${t.id}: plausible mass ${base.facts.massG.toFixed(1)} g`);
    ok(Math.abs(Math.min(...base.printMesh.vertices.filter((_, i) => i % 3 === 2))) < 1e-4, `${t.id}: print mesh rests on the bed`);
    golden[`part:${t.id}`] = hashOf(toStl(base.mesh));
    for (const [key, p] of Object.entries(base.params)) {
      for (const value of [p.min, p.max]) {
        try {
          const b = await buildPart(meta(t.id, { [key]: value }), t.script);
          ok(b.facts.volumeCm3 > 0, `${t.id} ${key}=${value}: has volume`);
          ok(b.facts.pieces === 1, `${t.id} ${key}=${value}: one piece (got ${b.facts.pieces})`);
        } catch (e) {
          ok(false, `${t.id} ${key}=${value}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }
});

await section('part scripts: sandboxed, bounded, clear errors', async () => {
  const fails = async (script: string, re: RegExp) => {
    try {
      await buildPart(meta('x'), script);
      return false;
    } catch (e) {
      return re.test(e instanceof Error ? e.message : String(e));
    }
  };
  ok(await fails('function build(p, cad) { while (true) {} }', /longer than/), 'endless loop is stopped');
  ok(await fails('var params = {};', /must define build/), 'missing build() is explained');
  ok(await fails('function build(p, cad) { return cad.box([1, -2, 3]); }', /more than 0/), 'bad size is explained');
  ok(await fails('function build(p, cad) { return cad.subtract(cad.box([1,1,1]), cad.box([9,9,9],{center:true})); }', /empty/), 'nothing left is explained');
  ok(await fails('function build() { return typeof fetch === "undefined" && typeof process === "undefined" ? 5 : null; }', /must return a shape/), 'no network or process in the sandbox');
});

await section('printer files: STL and 3MF', async () => {
  const b = await buildPart(meta('bracket'), PART_TEMPLATES[0].script);
  const stl = toStl(b.printMesh);
  ok(stl.length === 84 + 50 * b.facts.triangles, 'binary STL has the right length');
  const back = fromStl(stl);
  ok(back.triangles.length === b.printMesh.triangles.length, 'STL reads back');
  const files = unzipStore(to3mf(b.printMesh, 'A <b> & "c"'));
  const model = new TextDecoder().decode(files.find((f) => f.path === '3D/3dmodel.model')!.data);
  ok(model.includes('unit="millimeter"'), '3MF states millimetres');
  parseXml(model);
  ok((model.match(/<triangle /g) ?? []).length === b.facts.triangles, '3MF has every triangle');
  ok(files.some((f) => f.path === '[Content_Types].xml') && files.some((f) => f.path === '_rels/.rels'), '3MF package parts present');
  let refused = false;
  const damaged = zipStore([{ path: 'a', data: new Uint8Array([1, 2, 3]) }]);
  damaged[31 + 1] ^= 0xff;
  try { unzipStore(damaged); } catch { refused = true; }
  ok(refused, 'a damaged ZIP is refused');
});

await section('MJCF edits touch only what they mean to', () => {
  const src = '<mujoco>\n  <!-- keep <b> me -->\n  <geom name="a" size="1 2"/>\n  <body name="b"><geom name=\'c\'/></body>\n</mujoco>';
  const root = parseXml(src);
  const out = applyEdits(src, [setAttrs(src, find(root, 'geom', 'a')!, { size: '3', rgba: '1 0 0 1' }), setAttrs(src, find(root, 'geom', 'c')!, { mass: '2' })]);
  ok(out.includes('<!-- keep <b> me -->'), 'comments survive');
  ok(out.includes('<geom name="a" size="3" rgba="1 0 0 1"/>') && out.includes(`<geom name='c' mass="2"/>`), 'attributes set in place');
  ok(applyEdits(out, [setAttrs(out, find(parseXml(out), 'geom', 'a')!, { size: null })]).includes('<geom name="a" rgba='), 'attribute removed');
});

await section('spec reader', () => {
  const get = (id: string) => PARTS.find((p) => p.id === id)!;
  ok(stallTorque(get('feetech-sts3215'), 12)?.nm === 2.94, 'STS3215 at 12 V');
  ok(stallTorque(get('dynamixel-xl330-m288'), 5)?.nm === 0.52, 'XL330 at 5 V');
  ok(stallTorque(get('dynamixel-xl430-w250'), 12)?.nm === 1.5, 'XL430 at 12 V');
  ok(JSON.stringify(voltageRange(get('dynamixel-xl330-m288'))) === '[3.7,6]', 'XL330 voltage range');
  ok(JSON.stringify(motorBody(get('feetech-sts3215'))) === '{"w":24.7,"l":45.2,"d":35}', 'STS3215 case');
});

const MOTORS: Record<FamilyId, string[]> = {
  arm: ['feetech-sts3215', 'dynamixel-xl430-w250', 'dynamixel-xm430-w350'],
  walker: ['feetech-sts3215', 'dynamixel-xm430-w350'],
  rover: ['feetech-sts3215', 'dynamixel-xl330-m288'],
  head: ['dynamixel-xl330-m288', 'feetech-sts3215'],
};

for (const fam of FAMILIES) {
  await section(`robot: ${fam.name.toLowerCase()} at every size, with ${MOTORS[fam.id].length} motors`, async () => {
    const variants: { label: string; params: Record<string, number>; motor: string }[] = [];
    for (const motor of MOTORS[fam.id]) variants.push({ label: motor, params: {}, motor });
    for (const [k, p] of Object.entries(fam.params)) {
      variants.push({ label: `${k} min`, params: { [k]: p.min }, motor: fam.motor });
      variants.push({ label: `${k} max`, params: { [k]: p.max }, motor: fam.motor });
    }
    for (const vr of variants) {
      const h = memoryHost({ 'project.json': '{}' });
      const { built } = await createRobot(h, normalizeSpec({ family: fam.id, params: vr.params, motor: vr.motor }));
      for (const [id, b] of Object.entries(built)) ok(b.facts.pieces === 1, `${vr.label}: ${id} is one piece (got ${b.facts.pieces})`);
      const slots = slotsOf(h);
      ok(slots.length > 5 && slots.every((s) => s.state === 'buy' || s.state === 'make'), `${vr.label}: every slot has a source (${slots.filter((s) => s.state === 'open').map((s) => s.key)})`);
      const run = await simulate(h, fam.id === 'arm' ? 9 : 8);
      const limit = stallTorque(PARTS.find((p) => p.id === vr.motor)!, vr.motor.includes('xl330') ? 5 : 12)!.nm;
      const worst = Math.max(...Object.values(run.peak));
      // The size people get first must be comfortable. Extremes may work the
      // motors hard (the app says so), but must never run into the stop.
      const line = vr.label === fam.motor ? 0.5 : 0.95;
      if (vr.motor === fam.motor) ok(worst < limit * line, `${vr.label}: motors have room to spare (${worst.toFixed(2)} of ${limit} N.m)`);
      ok(run.tilt < 45, `${vr.label}: stays upright (tilted ${run.tilt.toFixed(0)} degrees)`);
      if (fam.id === 'arm' && vr.params.gripper !== 0) {
        ok(run.highest.cube > 0.05, `${vr.label}: lifts the cube (highest ${run.highest.cube.toFixed(3)} m)`);
        ok(run.last.bodies.cube[1] > 0.05, `${vr.label}: carries the cube across (y ${run.last.bodies.cube[1].toFixed(3)} m)`);
      }
      if (fam.id === 'walker') {
        const d = run.last.bodies.trunk[0] - run.first.bodies.trunk[0];
        ok(d > 0.12, `${vr.label}: walks forward (${d.toFixed(2)} m)`);
      }
      if (fam.id === 'rover') {
        const d = Math.hypot(run.last.bodies.chassis[0], run.last.bodies.chassis[1]);
        ok(d > 0.2, `${vr.label}: drives (${d.toFixed(2)} m)`);
      }
      if (vr.label === fam.motor) golden[`robot:${fam.id}`] = run.hash;
    }
  });
}

await section('swapping a motor reshapes the parts that touch it', async () => {
  const h = memoryHost({ 'project.json': '{}' });
  await createRobot(h, normalizeSpec({ family: 'arm' }));
  const before = parseDesignMeta(h.text[designMetaPath('forearm')], 'forearm')!;
  const one = await choosePart(h, 'actuator:wrist', 'dynamixel-xl430-w250');
  ok(one.slots.length === 1, 'only one motor swapped');
  const forearm = parseDesignMeta(h.text[designMetaPath('forearm')], 'forearm')!;
  const palm = parseDesignMeta(h.text[designMetaPath('palm')], 'palm')!;
  ok(before.params.motorL === 45.2 && forearm.params.motorL === 46.5 && forearm.params.motorW === 28.5, 'the forearm pocket follows the new case');
  ok(forearm.params.forkD === 35, 'the end that still holds the old motor does not change');
  ok(palm.params.forkD === 34 && palm.params.motorL === 45.2, 'the palm fork follows, its own motor pocket does not');
  ok(/name="wrist" joint="wrist"[^>]*forcerange="-1.5 1.5"/.test(h.text['robot.xml']), 'the simulated push is capped at the datasheet torque');
  const run = await simulate(h, 9);
  ok(run.highest.cube > 0.05, 'the arm still lifts the cube');
  const all = await choosePart(h, 'actuator:lift', 'dynamixel-xm430-w350', { alsoSame: true });
  ok(all.slots.length === 4, `the other four go together (got ${all.slots.length})`);

  const w = memoryHost({ 'project.json': '{}' });
  await createRobot(w, normalizeSpec({ family: 'walker' }));
  await choosePart(w, 'actuator:knee_fl', 'dynamixel-xl430-w250');
  const m = parseManifest(w.text[MANIFEST_PATH]);
  ok(m.designs['structure:thigh_fl'] !== m.designs['structure:thigh_fr'], 'a shared print is branched, not bent, when one corner differs');
  ok(parseDesignMeta(w.text[designMetaPath('thigh')], 'thigh')!.params.motorL === 45.2, 'the other three keep their shape');
  ok((await simulate(w, 5)).tilt < 45, 'the walker still stands');
});

await section('starting from a robot with no printed parts', async () => {
  const h = memoryHost(Object.fromEntries(TEMPLATE_FILES.map((f) => [f.path, f.content])));
  const open = slotsOf(h).filter((s) => s.facet === 'structure');
  ok(open.length === 4 && open.every((s) => s.state === 'open'), `four structural pieces, all open (got ${open.map((s) => s.key)})`);
  for (const s of open) {
    const { part } = await makePartFor(h, s.key);
    ok(part.facts.pieces === 1, `${s.key}: drafted as one piece`);
  }
  ok(slotsOf(h).filter((s) => s.facet === 'structure').every((s) => s.state === 'make'), 'all four are now made');
  ok(parseDesignMeta(h.text[designMetaPath('link2')], 'link2')!.params.length === 190, 'link2 is measured from the model');
  const engine = await SimEngine.create({ modelXml: h.text['robot.xml'], script: h.text['main.control.js'], seed: 42, decimation: 10, assets: h.assets }, () => {});
  ok(engine.info.bodyMass.link2 > 0.02 && engine.info.bodyMass.link2 < 0.2, `link2 weighs what the print weighs (${engine.info.bodyMass.link2} kg)`);
  engine.dispose();
  // Heavier print, heavier robot.
  const id = parseManifest(h.text[MANIFEST_PATH]).designs['structure:link2'];
  const m = parseDesignMeta(h.text[designMetaPath(id)], id)!;
  const solid = await saveDesign(h, { ...m, material: 'aluminium' }, h.text[`design.${id}.js`]);
  const e2 = await SimEngine.create({ modelXml: h.text['robot.xml'], script: h.text['main.control.js'], seed: 42, decimation: 10, assets: h.assets }, () => {});
  ok(Math.abs(e2.info.bodyMass.link2 * 1000 - solid.facts.massG) < 0.1, 'changing the material changes the simulated weight');
  e2.dispose();
});

await section('reshaping keeps the builder\'s choices', async () => {
  const h = memoryHost({ 'project.json': '{"bed":[180,180,180]}' });
  await createRobot(h, normalizeSpec({ family: 'arm' }));
  await choosePart(h, 'compute:main', 'teensy41');
  await setStatus(h, 'compute:main', 'have');
  const m = parseDesignMeta(h.text[designMetaPath('forearm')], 'forearm')!;
  await saveDesign(h, { ...m, material: 'petg', params: { ...m.params, wall: 3.6 } }, h.text['design.forearm.js']);
  h.text['main.control.js'] += '\n// mine\n';
  await createRobot(h, normalizeSpec({ family: 'arm', params: { reach: 420 } }));
  const after = parseManifest(h.text[MANIFEST_PATH]);
  ok(after.assignments['compute:main'] === 'teensy41' && after.status['compute:main'] === 'have', 'chosen part and "have it" survive');
  const f = parseDesignMeta(h.text[designMetaPath('forearm')], 'forearm')!;
  ok(f.material === 'petg' && f.params.wall === 3.6 && f.params.length !== m.params.length, 'design edits survive, length follows');
  ok(h.text['main.control.js'].includes('// mine'), 'an edited script is kept');
  ok(JSON.parse(h.text['project.json']).bed[0] === 180, 'project settings survive');
  await createRobot(h, normalizeSpec({ family: 'rover' }));
  ok(!h.text['design.forearm.json'] && !Object.keys(h.assets).some((a) => a.includes('forearm')), 'the old robot\'s parts are cleared away');
});

await section('checks', async () => {
  const h = memoryHost({ 'project.json': '{}' });
  const { built } = await createRobot(h, normalizeSpec({ family: 'arm' }));
  const facts = Object.fromEntries(Object.entries(built).map(([id, b]) => [id, b.facts]));
  const run = await simulate(h, 9);
  const summary = { ticks: 1, duration: 1, joints: {}, ctrlFinal: {}, sensorsFinal: {}, effortPeak: run.peak, bodies: {} };
  const input = () => ({ slots: slotsOf(h), manifest: parseManifest(h.text[MANIFEST_PATH]), parts: PARTS, summary, facts, designNames: {}, bed: [220, 220, 250] as [number, number, number] });
  const level = (id: string) => runChecks(input()).find((c) => c.id === id)?.level;
  ok(level('complete') === 'pass' && level('power') === 'pass' && level('bed') === 'pass', `default arm passes (${JSON.stringify(runChecks(input()).map((c) => [c.id, c.level]))})`);
  await setStatus(h, 'actuator:elbow', 'unavailable');
  ok(level('blocked') === 'fail', 'a part you cannot get is flagged');
  await choosePart(h, 'actuator:elbow', 'dynamixel-xh430-v350');
  ok(level('power') === 'fail', 'a 24 V motor on a 12 V supply is flagged');
  ok(level('bus') === 'warn', 'mixed motor buses are flagged');
  ok(runChecks({ ...input(), bed: [80, 80, 80] }).find((c) => c.id === 'bed')?.level === 'fail', 'too big for a tiny bed');
  ok(runChecks({ ...input(), summary: null }).find((c) => c.id === 'effort')?.level === 'todo', 'untested motors are not claimed to work');
  await choosePart(h, 'power:main', null);
  ok(slotsOf(h).find((s) => s.key === 'power:main')?.state === 'open', 'clearing a part opens the slot again');
});

await section('loose parts, shopping list and build pack', async () => {
  const h = memoryHost({ 'project.json': '{}' });
  const { built } = await createRobot(h, normalizeSpec({ family: 'walker' }));
  const loose = await createLoosePart(h, 'case');
  ok(h.text[designMetaPath(loose.id)] !== undefined, 'a loose part is saved with the project');
  const slots = slotsOf(h);
  const cost = shoppingList(slots, PARTS);
  ok(cost.lines.find((l) => l.part.id === 'feetech-sts3215')?.count === 8, 'eight motors on one line');
  const made = Object.entries(built).map(([id, part]) => ({
    meta: parseDesignMeta(h.text[designMetaPath(id)], id)!, part, count: slots.filter((s) => s.designId === id).length,
  }));
  const zip = unzipStore(buildPack({ name: 'walker', files: h.text, assets: h.assets, slots, parts: PARTS, made, checks: [] }));
  const names = zip.map((e) => e.path);
  for (const p of ['README.md', 'shopping.csv', 'printing.csv', 'print/thigh.3mf', 'print/thigh.stl', 'project/robot.xml']) ok(names.includes(p), `pack has ${p}`);
  const text = (p: string) => new TextDecoder().decode(zip.find((e) => e.path === p)!.data);
  ok(/^4,Upper leg/m.test(text('printing.csv')), 'four upper legs to print');
  await deleteDesign(h, loose.id);
  ok(h.text[designMetaPath(loose.id)] === undefined, 'a loose part can be deleted');
  let kept = false;
  try { await deleteDesign(h, 'thigh'); } catch { kept = true; }
  ok(kept, 'a part the robot uses cannot be deleted by accident');
});

await section('a new robot never deletes your own parts', async () => {
  const h = memoryHost({ 'project.json': '{}' });
  await createRobot(h, normalizeSpec({ family: 'walker' }));
  const mine = await createLoosePart(h, 'wheel');
  await saveDesign(h, { ...parseDesignMeta(h.text[designMetaPath(mine.id)], mine.id)!, name: 'My wheel' }, h.text[designScriptPath(mine.id)]);
  await createRobot(h, normalizeSpec({ family: 'rover' }));
  const names = designIds(h.text).map((id) => parseDesignMeta(h.text[designMetaPath(id)], id)!.name);
  ok(names.includes('My wheel'), `a part designed on its own survives a new robot (${names.join(', ')})`);
  ok(names.includes('Wheel') && !names.includes('Upper leg'), 'and the old robot\'s parts are gone');
});

await section('the guide understands plain requests', () => {
  const cases: [string, FamilyId][] = [
    ['build me a small robot dog', 'walker'], ['i want an arm that picks things up', 'arm'], ['make a rover with four wheels', 'rover'],
    ['a desk companion that looks around', 'head'], ['something that draws with a pen', 'arm'], ['a little car', 'rover'],
  ];
  for (const [t, f] of cases) ok(familyIn(t) === f, `"${t}" is a ${f} (got ${familyIn(t)})`);
  ok(lengthIn('an arm with 45 cm reach') === 450 && lengthIn('30mm') === 30 && Math.round(lengthIn('12 inches')!) === 305, 'lengths');
  ok(specFromIdea('make a rover with four wheels', 'rover').pairs === 2, 'four wheels');
  ok(specFromIdea('an arm that draws', 'arm').gripper === 0, 'drawing needs no gripper');
  ok(deriveSlots('<broken', parseManifest('{')).length === 0, 'broken files give an empty list, not a crash');
});

if (update) {
  writeFileSync(goldenPath, JSON.stringify(golden, null, 2) + '\n');
  console.log(`golden updated: ${Object.keys(golden).length} hashes`);
} else {
  await section('same shapes and same motion on every machine', () => {
    let saved: Record<string, string> = {};
    try { saved = JSON.parse(readFileSync(goldenPath, 'utf8')) as Record<string, string>; } catch { /* reported below */ }
    for (const [k, hash] of Object.entries(golden)) ok(saved[k] === hash, `${k}: ${hash} matches ${saved[k] ?? 'nothing (run with --update)'}`);
  });
}

console.log(`\n${passed} checks passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
