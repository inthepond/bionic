/**
 * Films every robot family as text for the start screen: the real generated
 * robot, running its real control script, drawn by the same renderer the app
 * uses. Run after changing a robot family.
 *
 *   npm run ascii
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PartRecord } from '../../src/catalog/types';
import { boxSolid, renderAscii, tubeSolid, type AsciiSolid } from '../../src/core/ascii/render';
import { buildPart } from '../../src/core/design/build';
import { assembleRobot } from '../../src/core/robots/assemble';
import { FAMILIES, generateRobot, normalizeSpec, type FamilyId } from '../../src/core/robots/generate';
import { SimEngine } from '../../src/core/sim/engine';

const here = dirname(fileURLToPath(import.meta.url));
const partsDir = join(here, '..', '..', 'src', 'catalog', 'parts');
const parts = readdirSync(partsDir).map((f) => JSON.parse(readFileSync(join(partsDir, f), 'utf8')) as PartRecord);

const COLS = 46;
const ROWS = 24;
const FPS = 10;
/** start second, seconds filmed (a whole cycle, so it loops), camera, framing */
const SHOTS: Record<FamilyId, { from: number; seconds: number; yaw: number; pitch: number; centre: [number, number, number]; reach: number; follow?: string }> = {
  arm: { from: 1.4, seconds: 16.8, yaw: 28, pitch: 22, centre: [0.045, 0.03, 0.105], reach: 0.158 },
  walker: { from: 4.2, seconds: 20 / 1.9, yaw: 52, pitch: 18, centre: [0, 0, 0.09], reach: 0.165, follow: 'trunk' },
  rover: { from: 1.5, seconds: 1.4, yaw: 50, pitch: 26, centre: [0, 0, 0.035], reach: 0.118, follow: 'chassis' },
  head: { from: 1.6 * 5, seconds: 1.6 * 6, yaw: 98, pitch: 12, centre: [0, 0, 0.075], reach: 0.088 },
};

const out: Record<string, { cols: number; rows: number; fps: number; frames: string[] }> = {};

for (const fam of FAMILIES) {
  const shot = SHOTS[fam.id];
  const robot = await assembleRobot(generateRobot(normalizeSpec({ family: fam.id }), parts), parts, (m, s) => buildPart(m, s));
  const engine = await SimEngine.create(
    { modelXml: robot.files['robot.xml'], script: robot.files['main.control.js'], seed: 42, decimation: 10, assets: robot.assets },
    () => {},
  );
  const geoms = engine.sceneMeta();
  const solids = geoms.map((g): AsciiSolid | null => {
    if (g.group === 3 || g.type === 0) return null;
    const dark = g.rgba[0] < 0.3 ? 0.75 : g.name === 'cube_box' ? 0.9 : 0;
    if (g.type === 7 && g.mesh) return { vertices: g.mesh.vertices, triangles: g.mesh.faces, weight: dark };
    if (g.type === 6) return boxSolid([g.size[0] * 2, g.size[1] * 2, g.size[2] * 2], [0, 0, 0], dark);
    if (g.type === 2) return tubeSolid(g.size[0], g.size[0] * 1.6, [0, 0, 0], 'z', dark, 12);
    return tubeSolid(g.size[0], g.size[1] * 2, [0, 0, 0], 'z', dark, 16);
  });
  const place = (s: AsciiSolid, i: number, xpos: Float64Array, xmat: Float64Array, off: [number, number]): AsciiSolid => {
    const v = new Float32Array(s.vertices.length);
    for (let k = 0; k < v.length; k += 3) {
      const [x, y, z] = [s.vertices[k], s.vertices[k + 1], s.vertices[k + 2]];
      for (let a = 0; a < 3; a++) v[k + a] = xmat[9 * i + 3 * a] * x + xmat[9 * i + 3 * a + 1] * y + xmat[9 * i + 3 * a + 2] * z + xpos[3 * i + a];
      v[k] -= off[0];
      v[k + 1] -= off[1];
    }
    return { vertices: v, triangles: s.triangles, weight: s.weight };
  };
  for (let i = 0; i < shot.from * 50; i++) engine.step();
  const frames: string[] = [];
  const count = Math.round(shot.seconds * FPS);
  for (let n = 0; n < count; n++) {
    let last = null as ReturnType<typeof engine.step> | null;
    for (let i = 0; i < 50 / FPS; i++) last = engine.step();
    const f = engine.frame();
    const off: [number, number] = shot.follow && last ? [last.bodies[shot.follow][0], last.bodies[shot.follow][1]] : [0, 0];
    const scene = solids.flatMap((s, i) => (s ? [place(s, i, f.xpos, f.xmat, off)] : []));
    frames.push(renderAscii(scene, { cols: COLS, rows: ROWS, yaw: shot.yaw, pitch: shot.pitch, frame: { centre: shot.centre, reach: shot.reach } }));
  }
  engine.dispose();
  out[fam.id] = { cols: COLS, rows: ROWS, fps: FPS, frames };
  console.log(`${fam.id}: ${frames.length} frames`);
  if (process.argv.includes('--show')) console.log(frames[Math.floor(count * 0.3)]);
}

const target = join(here, '..', '..', 'src', 'assets', 'ascii-robots.json');
writeFileSync(target, JSON.stringify(out) + '\n');
console.log(`wrote ${target} (${Math.round(JSON.stringify(out).length / 1024)} KB)`);
