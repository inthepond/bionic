import type { PartRecord } from './types';

/**
 * The catalog is git-native: one JSON record per part under parts/, bundled
 * at build time. Records carry only source-verified specs (see types.ts and
 * catalog/part.schema.json); `npm run catalog:check` enforces the shape.
 */
const modules = import.meta.glob<{ default: PartRecord }>('./parts/*.json', { eager: true });

export const CATALOG: PartRecord[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.id.localeCompare(b.id));

const byId = new Map(CATALOG.map((p) => [p.id, p]));

export function partById(id: string): PartRecord | undefined {
  return byId.get(id);
}

/** Same kind, different part — what "swap this component" offers. */
export function alternativesFor(part: PartRecord): PartRecord[] {
  return CATALOG.filter((p) => p.kind === part.kind && p.id !== part.id);
}

export function partsInCategory(category: PartRecord['category']): PartRecord[] {
  return CATALOG.filter((p) => p.category === category);
}

export function formatPrice(part: PartRecord): string | null {
  return part.priceUsd !== undefined ? `$${part.priceUsd}` : null;
}
