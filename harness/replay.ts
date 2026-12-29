/**
 * Replay verifier: re-runs a bionic-replay artifact headlessly with the same
 * engine the browser uses and checks every recorded state hash.
 *
 *   npm run replay -- path/to/my-robot.replay.json
 *
 * PASS means the artifact reproduces bit-for-bit on this machine.
 */
import { readFileSync } from 'node:fs';
import { SimEngine } from '../src/core/sim/engine';
import { parseReplay } from '../src/core/replay/replay';
import { modelSource } from '../src/core/project/scene';
import { parseProjectConfig, scriptLanguageFor } from '../src/core/project/template';

const path = process.argv[2];
if (!path) {
  console.error('usage: npm run replay -- <file.replay.json>');
  process.exit(2);
}

const artifact = parseReplay(readFileSync(path, 'utf8'));
const config = parseProjectConfig(artifact.files['project.json']);

if (config.seed !== artifact.project.seed || config.decimation !== artifact.project.decimation) {
  console.error('FAIL: project.json inside the artifact disagrees with the artifact header');
  process.exit(1);
}

console.log(
  `replay: ${artifact.project.name} — ${artifact.run.ticks} ticks, seed ${config.seed}, ` +
    `${artifact.run.checkpoints.length} checkpoints, recorded state ${artifact.run.checksum}`,
);

const assets: Record<string, Uint8Array> = {};
for (const [path, b64] of Object.entries(artifact.assets ?? {})) {
  assets[path] = new Uint8Array(Buffer.from(b64, 'base64'));
}

const engine = await SimEngine.create(
  {
    ...modelSource(artifact.files, assets),
    script: artifact.files[config.script] ?? '',
    scriptLanguage: scriptLanguageFor(config.script),
    seed: config.seed,
    decimation: config.decimation,
  },
  (level, text) => console.log(`[script:${level}] ${text}`),
);

const expected = new Map(artifact.run.checkpoints.map((c) => [c.tick, c.checksum]));
let failed = false;
for (let i = 0; i < artifact.run.ticks; i++) {
  engine.step();
  const want = expected.get(engine.tick);
  if (want !== undefined) {
    const got = engine.checksum();
    if (got === want) {
      console.log(`  tick ${engine.tick}: ${got} ok`);
    } else {
      console.error(`  tick ${engine.tick}: ${got} != recorded ${want} DIVERGED`);
      failed = true;
      break;
    }
  }
}

if (!failed) {
  const final = engine.checksum();
  if (final !== artifact.run.checksum) {
    console.error(`FAIL: final state ${final} != recorded ${artifact.run.checksum}`);
    failed = true;
  } else {
    console.log(`PASS: replay reproduces bit-for-bit (final state ${final} @ t=${engine.time.toFixed(3)}s)`);
  }
}
engine.dispose();
process.exit(failed ? 1 : 0);
