/**
 * Validates every part record in src/catalog/parts against the contract in
 * catalog/part.schema.json (hand-rolled checks — no schema-validator
 * dependency). Run with: npm run catalog:check
 */
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KIND_TO_CATEGORY, type PartKind, type PartRecord } from '../src/catalog/types';

const PARTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'catalog', 'parts');

const ALLOWED_KEYS = new Set([
  'id',
  'name',
  'manufacturer',
  'category',
  'kind',
  'summary',
  'specs',
  'interfaces',
  'priceUsd',
  'priceNote',
  'openSource',
  'sources',
  'provenance',
  'notes',
]);

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function validate(file: string, raw: unknown): string[] {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return ['record is not a JSON object'];
  }
  const rec = raw as Partial<PartRecord> & Record<string, unknown>;

  for (const key of Object.keys(rec)) {
    if (!ALLOWED_KEYS.has(key)) errors.push(`unknown key "${key}"`);
  }

  if (!isNonEmptyString(rec.id) || !/^[a-z0-9][a-z0-9-]*$/.test(rec.id)) {
    errors.push('id must be kebab-case');
  } else if (rec.id !== basename(file, '.json')) {
    errors.push(`id "${rec.id}" does not match filename "${file}"`);
  }

  for (const key of ['name', 'manufacturer', 'summary', 'provenance'] as const) {
    if (!isNonEmptyString(rec[key])) errors.push(`${key} must be a non-empty string`);
  }

  const kind = rec.kind as PartKind | undefined;
  if (!kind || !(kind in KIND_TO_CATEGORY)) {
    errors.push(`unknown kind "${String(rec.kind)}"`);
  } else if (rec.category !== KIND_TO_CATEGORY[kind]) {
    errors.push(`kind "${kind}" belongs to category "${KIND_TO_CATEGORY[kind]}", not "${String(rec.category)}"`);
  }

  if (typeof rec.specs !== 'object' || rec.specs === null || Array.isArray(rec.specs)) {
    errors.push('specs must be an object');
  } else {
    if (Object.keys(rec.specs).length === 0) errors.push('specs must have at least one entry');
    for (const [k, v] of Object.entries(rec.specs)) {
      if (!isNonEmptyString(v)) errors.push(`spec "${k}" must be a non-empty string`);
    }
  }

  if (!Array.isArray(rec.interfaces) || rec.interfaces.length === 0 || !rec.interfaces.every(isNonEmptyString)) {
    errors.push('interfaces must be a non-empty array of strings');
  }

  if (rec.priceUsd !== undefined && (!Number.isFinite(rec.priceUsd) || (rec.priceUsd as number) <= 0)) {
    errors.push('priceUsd must be a positive number (omit it rather than guess)');
  }

  if (rec.openSource !== undefined) {
    const os = rec.openSource as Record<string, unknown>;
    if (
      typeof os !== 'object' ||
      os === null ||
      typeof os.hardware !== 'boolean' ||
      typeof os.firmware !== 'boolean' ||
      !isNonEmptyString(os.license)
    ) {
      errors.push('openSource must be { hardware: boolean, firmware: boolean, license: string }');
    }
  }

  if (!Array.isArray(rec.sources) || rec.sources.length === 0) {
    errors.push('sources must be a non-empty array — every record cites where its specs came from');
  } else {
    for (const s of rec.sources as { label?: unknown; url?: unknown }[]) {
      if (!isNonEmptyString(s?.label) || !isNonEmptyString(s?.url) || !/^https?:\/\//.test(String(s.url))) {
        errors.push('every source needs a label and an http(s) url');
      }
    }
  }

  return errors;
}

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
  const errors = validate(file, raw);
  if (errors.length > 0) {
    failed++;
    for (const err of errors) console.error(`FAIL ${file}: ${err}`);
  } else if ((raw as PartRecord).priceUsd !== undefined) {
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
