/**
 * Validates every part record in src/catalog/parts against the contract in
 * catalog/part.schema.json (implemented in src/catalog/validate.ts).
 * Run with: npm run catalog:check
 */
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePartRecord } from '../src/catalog/validate';
import type { PartRecord } from '../src/catalog/types';

const PARTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'catalog', 'parts');

const files = readdirSync(PARTS_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort();
let failed = 0;
let priced = 0;

for (const file of files) {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(PARTS_DIR, file), 'utf8'));
  } catch (e) {
    console.error(`FAIL ${file}: invalid JSON (${e instanceof Error ? e.message : String(e)})`);
    failed++;
    continue;
  }
  const errors = validatePartRecord(raw);
  const rec = raw as Partial<PartRecord>;
  if (rec.id && rec.id !== basename(file, '.json')) {
    errors.push(`id "${rec.id}" does not match filename "${file}"`);
  }
  if (errors.length > 0) {
    failed++;
    for (const err of errors) console.error(`FAIL ${file}: ${err}`);
  } else if (rec.priceUsd !== undefined) {
    priced++;
  }
}

if (files.length === 0) {
  console.error('FAIL: no part records found');
  process.exit(1);
}
if (failed > 0) {
  console.error(`catalog: ${failed}/${files.length} records invalid`);
  process.exit(1);
}
console.log(`catalog OK: ${files.length} records (${priced} with verified prices)`);
