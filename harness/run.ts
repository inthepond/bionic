/**
 * Determinism harness: runs the exact same engine (MuJoCo WASM + QuickJS
 * sandbox) that the browser runs, headless in Node, and checks the chained
 * state hash against a golden value.
 *
 *   npm run determinism            verify against harness/golden.json
 *   npm run determinism -- --update  rewrite the golden file
 *
 * The run is double-executed in-process; both engines must agree before the
 * golden comparison even happens.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SimEngine } from '../src/core/sim/engine';
import { TEMPLATE_FILES, parseProjectConfig } from '../src/core/project/template';

const TICKS = 500; // 10 simulated seconds at 50 Hz

const here = dirname(fileURLToPath(import.meta.url));
const goldenPath = join(here, 'golden.json');
const update = process.argv.includes('--update');

const file = (path: string) => TEMPLATE_FILES.find((f) => f.path === path)?.content ?? '';
const project = parseProjectConfig(file('project.json'));

async function runOnce(label: string): Promise<string> {
  const engine = await SimEngine.create(
    {
      modelXml: file('robot.xml'),
      script: file('main.control.js'),
      seed: project.seed,
      decimation: project.decimation,
    },
    (level, text) => console.log(`[script:${level}] ${text}`),
  );
  for (let i = 0; i < TICKS; i++) engine.step();
  const digest = engine.checksum();
  console.log(`${label}: t=${engine.time.toFixed(3)}s ticks=${engine.tick} state=${digest}`);
  engine.dispose();
  return digest;
}

const a = await runOnce('run A');
const b = await runOnce('run B');

if (a !== b) {
  console.error('FAIL: two identical runs diverged in the same process — determinism is broken');
  process.exit(1);
}

if (update) {
  writeFileSync(
    goldenPath,
    JSON.stringify({ ticks: TICKS, seed: project.seed, decimation: project.decimation, checksum: a }, null, 2) + '\n',
  );
  console.log(`golden updated: ${a}`);
  process.exit(0);
}

let golden: { ticks: number; seed: number; checksum: string };
try {
  golden = JSON.parse(readFileSync(goldenPath, 'utf8'));
} catch {
  console.error(`no golden file at ${goldenPath} — run with --update to create it`);
  process.exit(1);
}

if (golden.ticks !== TICKS || golden.seed !== project.seed) {
  console.error('FAIL: golden file parameters do not match the harness configuration');
  process.exit(1);
}

if (a !== golden.checksum) {
  console.error(`FAIL: state hash ${a} does not match golden ${golden.checksum}`);
  console.error('If a determinism-relevant change was intentional (engine bump, model edit), re-run with --update.');
  process.exit(1);
}

console.log('PASS: deterministic, matches golden');
