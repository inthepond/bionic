import type { PartRecord } from '../../catalog/types';
import type { Check } from '../bom/checks';
import { shoppingList, type Slot } from '../bom/slots';
import { to3mf, toStl } from '../design/meshFiles';
import { MATERIALS, type BuiltPart, type DesignMeta, supportNeed } from '../design/types';
import { textBytes, zipStore, type ZipEntry } from './zip';

const csvCell = (x: string | number | null) => {
  const s = x === null ? '' : String(x);
  // Leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const csv = (rows: (string | number | null)[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

export function shoppingCsv(slots: Slot[], parts: PartRecord[]): string {
  const { lines } = shoppingList(slots, parts);
  return csv([
    ['Quantity', 'Part', 'Maker', 'Used for', 'Unit price USD', 'Price note', 'Where to look'],
    ...lines.map(({ part, count, slots: used }) => [
      count, part.name, part.manufacturer, used.map((s) => s.label).join('; '), part.priceUsd ?? null, part.priceNote ?? null,
      part.sources[0]?.url ?? null,
    ]),
  ]);
}

export interface MadePart {
  meta: DesignMeta;
  part: BuiltPart;
  /** How many the robot needs; 0 for loose parts. */
  count: number;
}

export function printCsv(made: MadePart[]): string {
  return csv([
    ['Quantity', 'Part', 'File', 'Material', 'Infill %', 'Size mm', 'Support', 'Grams each without support (estimate)'],
    ...made.map(({ meta, part, count }) => [
      Math.max(1, count), meta.name, `print/${meta.id}.3mf`, MATERIALS[meta.material].name,
      MATERIALS[meta.material].solid ? null : meta.infill,
      part.facts.printSize.map((x) => x.toFixed(1)).join(' x '), supportNeed(part.facts), Math.round(part.facts.massG),
    ]),
  ]);
}

export function buildReadme(name: string, slots: Slot[], parts: PartRecord[], made: MadePart[], checks: Check[]): string {
  const { lines, totalUsd, unpriced } = shoppingList(slots, parts);
  const grams = made.reduce((s, x) => s + x.part.facts.massG * Math.max(1, x.count), 0);
  const issues = checks.filter((c) => c.level !== 'pass');
  return [
    `# ${name}`,
    '',
    'A build pack from bionic.',
    '',
    '## Buy',
    '',
    ...(lines.length ? lines.map((l) => `- ${l.count} x ${l.part.name} (${l.slots.map((s) => s.label.toLowerCase()).join(', ')})`) : ['- nothing yet']),
    '',
    `Known prices add up to $${totalUsd} US${unpriced ? `; ${unpriced} item${unpriced === 1 ? ' has' : 's have'} no price on record` : ''}. Screws, wire and connectors are not listed.`,
    '',
    '## Print',
    '',
    ...(made.length ? made.map((x) => `- ${Math.max(1, x.count)} x ${x.meta.name}: print/${x.meta.id}.3mf, ${MATERIALS[x.meta.material].name}${supportNeed(x.part.facts) === 'needed' ? ', with support' : ''}`) : ['- nothing yet']),
    '',
    `About ${Math.round(grams)} g of material before support. Files are already laid the right way up for the bed.`,
    'Print one mount first and test it on the real motor: the pockets come from datasheet case sizes, and the horn screw circle and shaft position are defaults you should measure.',
    '',
    '## Before you build',
    '',
    ...(issues.length ? issues.map((c) => `- ${c.title}. ${c.detail}`) : ['- Every check passed in simulation.']),
    '',
    '## In this folder',
    '',
    '- shopping.csv and printing.csv: the two lists as spreadsheets',
    '- print/: 3MF and STL files, in millimetres',
    '- project/: the robot itself. Open the .zip in bionic to keep working on it.',
    '',
  ].join('\n');
}

export function buildPack(input: {
  name: string;
  files: Record<string, string>;
  assets: Record<string, Uint8Array>;
  slots: Slot[];
  parts: PartRecord[];
  made: MadePart[];
  checks: Check[];
}): Uint8Array {
  const { name, files, assets, slots, parts, made, checks } = input;
  const entries: ZipEntry[] = [
    { path: 'README.md', data: textBytes(buildReadme(name, slots, parts, made, checks)) },
    { path: 'shopping.csv', data: textBytes(shoppingCsv(slots, parts)) },
    { path: 'printing.csv', data: textBytes(printCsv(made)) },
  ];
  for (const { meta, part } of made) {
    entries.push({ path: `print/${meta.id}.3mf`, data: to3mf(part.printMesh, meta.name) });
    entries.push({ path: `print/${meta.id}.stl`, data: toStl(part.printMesh) });
  }
  for (const path of Object.keys(files).sort()) entries.push({ path: `project/${path}`, data: textBytes(files[path]) });
  for (const path of Object.keys(assets).sort()) entries.push({ path: `project/${path}`, data: assets[path] });
  return zipStore(entries);
}
