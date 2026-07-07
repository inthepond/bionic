import type { PartRecord } from './types';
import { validatePartRecord } from './validate';

/**
 * The catalog is git-native and local: built-in records are one JSON file per
 * part under parts/ (bundled at build time), and a project can add its own as
 * part.<id>.json files in the project root (written by the agent's save_part
 * tool or by hand). No hosted database; if the built-in set ever outgrows
 * bundling, the move is a local index built from these same files.
 */
const modules = import.meta.glob<{ default: PartRecord }>('./parts/*.json', { eager: true });

export const CATALOG: PartRecord[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.id.localeCompare(b.id));

export const CUSTOM_PART_RE = /^part\.([a-z0-9][a-z0-9-]*)\.json$/;

/** Valid part.<id>.json records from the project files; invalid ones are ignored. */
export function customParts(files: Record<string, string>): PartRecord[] {
  const records: PartRecord[] = [];
  for (const [path, content] of Object.entries(files)) {
    const match = CUSTOM_PART_RE.exec(path);
    if (!match) continue;
    try {
      const raw = JSON.parse(content) as PartRecord;
      if (raw.id === match[1] && validatePartRecord(raw).length === 0) records.push(raw);
    } catch {
      // unparseable custom records are simply not merged
    }
  }
  return records;
}

/** Built-in catalog plus the project's custom parts; a custom id shadows a built-in one. */
export function mergedCatalog(files: Record<string, string>): PartRecord[] {
  const custom = customParts(files);
  if (custom.length === 0) return CATALOG;
  const customIds = new Set(custom.map((p) => p.id));
  return [...CATALOG.filter((p) => !customIds.has(p.id)), ...custom].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
}

export function partById(parts: PartRecord[], id: string): PartRecord | undefined {
  return parts.find((p) => p.id === id);
}

/** Same kind, different part — what "swap this component" offers. */
export function alternativesFor(parts: PartRecord[], part: PartRecord): PartRecord[] {
  return parts.filter((p) => p.kind === part.kind && p.id !== part.id);
}

export function partsInCategory(parts: PartRecord[], category: PartRecord['category']): PartRecord[] {
  return parts.filter((p) => p.category === category);
}

export function formatPrice(part: PartRecord): string | null {
  return part.priceUsd !== undefined ? `$${part.priceUsd}` : null;
}
