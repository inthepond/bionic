import { KIND_TO_CATEGORY, type PartKind, type PartRecord } from './types';

/**
 * The single implementation of the part-record contract (mirrors
 * catalog/part.schema.json). Used by the Node validator (catalog:check), the
 * Dynamixel importer, and the agent's save_part tool — a record the agent
 * researches at runtime passes exactly the checks a committed record does.
 */
export const ALLOWED_KEYS = new Set([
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

export function validatePartRecord(raw: unknown): string[] {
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
