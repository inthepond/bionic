/**
 * Imports every ROBOTIS Dynamixel X-series servo into the catalog from the
 * e-Manual's structured data file (the same YAML that renders the vendor's
 * own specification tables) — the first structured-source importer.
 *
 * Run with: npm run catalog:import:dynamixel
 *
 * Behavior:
 * - Models missing core fields (stall torque, voltage, weight) are skipped
 *   and logged — no partial guesses.
 * - Existing records keep their curated `summary`, `notes`, `name`, and price
 *   fields; specs/interfaces/sources/provenance are overwritten from vendor
 *   data so re-running the importer refreshes them.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { validatePartRecord } from '../src/catalog/validate';
import type { PartRecord } from '../src/catalog/types';

const DATA_URL = 'https://raw.githubusercontent.com/ROBOTIS-GIT/emanual/master/_data/dxl_x_info.yml';
const PAGE_URL = (ref: string) => `https://emanual.robotis.com/docs/en/dxl/x/${ref}/`;
const PARTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'catalog', 'parts');

type ModelData = Record<string, unknown>;

/** e-Manual values carry Jekyll/HTML markup; reduce to plain text. */
function clean(value: unknown): string | undefined {
  if (typeof value !== 'string') return typeof value === 'number' ? String(value) : undefined;
  const text = value
    .replace(/<br\s*\/?>/gi, '; ')
    .replace(/\*\*/g, '')
    .replace(/&deg;/g, ' deg')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0 && text !== 'N/A' ? text : undefined;
}

function interfacesFrom(model: ModelData): string[] {
  const conn = clean(model.physicalconnection) ?? '';
  const list: string[] = [];
  if (/RS-?485/i.test(conn)) list.push('RS-485 multidrop bus');
  if (/TTL/i.test(conn)) list.push('TTL multidrop bus');
  return list.length > 0 ? list : conn ? [conn] : [];
}

const res = await fetch(DATA_URL);
if (!res.ok) {
  console.error(`FAIL: could not fetch ${DATA_URL} (${res.status})`);
  process.exit(1);
}
// Upstream data bug (checked 2026-07): one entry aliases *ttl_connection_5v_5v,
// an anchor that does not exist; Jekyll's parser tolerates it, strict YAML does not.
const text = (await res.text()).replace(/\*ttl_connection_5v_5v\b/g, '*ttl_connection_5v');
const data = parse(text) as Record<string, ModelData>;
const today = new Date().toISOString().slice(0, 10);

let written = 0;
let skipped = 0;

for (const [ref, model] of Object.entries(data)) {
  if (ref === 'common_x_specs') continue;

  const stallTorque = clean(model.stalltorque);
  const voltage = clean(model.voltage_en);
  const weight = clean(model.weight);
  if (!stallTorque || !voltage || !weight) {
    console.log(`skip ${ref}: missing core fields (stall torque / voltage / weight)`);
    skipped++;
    continue;
  }

  const specs: Record<string, string> = { 'stall torque': stallTorque };
  const optional: [string, unknown][] = [
    ['no-load speed', model.noloadspeed],
    ['operating voltage', model.voltage_en],
    ['resolution', model.resolution],
    ['backlash', model.backlash],
    ['gear ratio', model.gearratio],
    ['weight', model.weight],
    ['dimensions', model.dimensions],
    ['feedback', model.feedback],
  ];
  for (const [key, value] of optional) {
    const v = clean(value);
    if (v) specs[key] = v;
  }

  const id = `dynamixel-${ref}`;
  const file = join(PARTS_DIR, `${id}.json`);
  const existing: Partial<PartRecord> = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as PartRecord)
    : {};

  const record: PartRecord = {
    id,
    name: existing.name ?? `Dynamixel ${ref.toUpperCase()}`,
    manufacturer: 'ROBOTIS',
    category: 'actuation',
    kind: 'smart-servo',
    summary:
      existing.summary ??
      'ROBOTIS X-series smart bus servo with full position/velocity/current feedback; specs from the vendor e-Manual.',
    specs,
    interfaces: interfacesFrom(model),
    ...(existing.priceUsd !== undefined ? { priceUsd: existing.priceUsd } : {}),
    ...(existing.priceNote !== undefined ? { priceNote: existing.priceNote } : {}),
    sources: [{ label: `ROBOTIS e-Manual: ${ref.toUpperCase()}`, url: PAGE_URL(ref) }],
    provenance: `Imported ${today} from ROBOTIS-GIT/emanual _data/dxl_x_info.yml by harness/importDynamixel.ts.`,
    ...(existing.notes !== undefined ? { notes: existing.notes } : {}),
  };

  const errors = validatePartRecord(record);
  if (errors.length > 0) {
    console.error(`FAIL ${id}: ${errors.join('; ')}`);
    skipped++;
    continue;
  }
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
  written++;
}

console.log(`imported ${written} Dynamixel records (${skipped} skipped)`);
