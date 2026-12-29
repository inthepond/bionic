/** What the Node test files share: counting checks, the parts catalog, and a project kept in memory. */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PartRecord } from '../src/catalog/types';
import { buildPart } from '../src/core/design/build';
import type { ProjectHost } from '../src/core/project/ops';

export const HERE = dirname(fileURLToPath(import.meta.url));
const partsDir = join(HERE, '..', 'src', 'catalog', 'parts');
export const PARTS = readdirSync(partsDir).map((f) => JSON.parse(readFileSync(join(partsDir, f), 'utf8')) as PartRecord);

let failures = 0;
let passed = 0;
export function ok(cond: unknown, what: string): void {
  if (cond) passed++;
  else {
    failures++;
    console.error(`  FAIL ${what}`);
  }
}
/** Set ONLY to part of a name to run just those sections. */
export async function section(name: string, fn: () => Promise<void> | void): Promise<void> {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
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
export function finish(): never {
  console.log(`\n${passed} checks passed, ${failures} failed`);
  process.exit(failures > 0 ? 1 : 0);
}

export type MemoryHost = ProjectHost & { text: Record<string, string>; assets: Record<string, Uint8Array> };

export function memoryHost(initial: Record<string, string> = {}): MemoryHost {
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
