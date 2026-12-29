import { busOf, stallTorque, voltageRange } from '../../catalog/specs';
import type { PartRecord } from '../../catalog/types';
import type { PartFacts } from '../design/types';
import type { RobotManifest } from '../project/manifest';
import type { TelemetrySummary } from '../sim/protocol';
import { railVolts, supplyFor } from './power';
import type { Slot } from './slots';

export type CheckLevel = 'pass' | 'warn' | 'fail' | 'todo';

export interface Check {
  id: string;
  level: CheckLevel;
  title: string;
  detail: string;
  /** Slot to open when the check is pressed. */
  slot?: string;
  /** A motor that would clear this check, if the catalog has one. */
  suggestPart?: string;
}

/** Servos run hot and lose position well before they stall; half of stall is a common comfort line. */
export const COMFORT = 0.5;

/** A stronger motor is usually a heavier one, so a new motor needs this much more than was measured. */
export const SPARE = 1.2;

/** The gentlest motor that would do this job comfortably, on the same bus and supply where possible. */
export function suggestMotor(
  effortNm: number,
  current: PartRecord | undefined,
  parts: PartRecord[],
  manifest: RobotManifest,
  exclude: Set<string> = new Set(),
): PartRecord | undefined {
  const room = (slack: number) => parts.filter((p) => {
    if (p.kind !== 'smart-servo' || p.id === current?.id || exclude.has(p.id)) return false;
    if (/^2x/i.test(p.id.replace('dynamixel-', ''))) return false; // two-axis modules do not drop in
    const supply = supplyFor(p, manifest, parts);
    const t = stallTorque(p, supply);
    return supply !== null && t !== null && t.nm * COMFORT >= effortNm * slack;
  });
  const roomy = room(SPARE);
  const fits = roomy.length > 0 ? roomy : room(1);
  const currentBus = current ? busOf(current) : null;
  const score = (p: PartRecord) => {
    const t = stallTorque(p, supplyFor(p, manifest, parts))!.nm;
    return (busOf(p) === currentBus ? 0 : 100) + (p.priceUsd !== undefined ? 0 : 5) + t;
  };
  return fits.sort((a, b) => score(a) - score(b) || a.id.localeCompare(b.id))[0];
}

const nm = (x: number) => `${x < 0.1 ? x.toFixed(2) : x.toFixed(1)} N·m`;

export function runChecks(input: {
  slots: Slot[];
  manifest: RobotManifest;
  parts: PartRecord[];
  summary: TelemetrySummary | null;
  facts: Record<string, PartFacts>;
  designNames: Record<string, string>;
  bed: [number, number, number];
  /** Things around the robot that start inside it, in words. */
  clashes?: string[];
}): Check[] {
  const { slots, manifest, parts, summary, facts, designNames, bed, clashes = [] } = input;
  const byId = (id: string | null) => parts.find((p) => p.id === id);
  const checks: Check[] = [];

  // Every piece has a source.
  const open = slots.filter((s) => s.state === 'open');
  const blocked = slots.filter((s) => s.state === 'blocked');
  if (blocked.length > 0) {
    checks.push({
      id: 'blocked', level: 'fail', slot: blocked[0].key,
      title: blocked.length === 1 ? `${blocked[0].label} can't be bought` : `${blocked.length} parts can't be bought`,
      detail: 'Swap in another part, or design one that lets a different part fit.',
    });
  }
  checks.push(
    open.length === 0
      ? { id: 'complete', level: 'pass', title: 'Every piece has a source', detail: 'Each part of the robot is either bought or made.' }
      : {
          id: 'complete', level: 'todo', slot: open[0].key,
          title: open.length === 1 ? `${open[0].label} still needs a part` : `${open.length} pieces still need a part`,
          detail: open.slice(0, 4).map((s) => s.label).join(', ') + (open.length > 4 ? ', and more' : ''),
        },
  );

  // Motors against the work the simulation actually asked of them.
  const motors = slots.filter((s) => s.facet === 'actuator');
  if (motors.length > 0 && !summary) {
    checks.push({ id: 'effort', level: 'todo', title: 'Motors not tested yet', detail: 'Run the simulation to see how hard each motor works.' });
  } else if (summary) {
    let worst: { slot: Slot; ratio: number; need: number; have: number; part: PartRecord } | null = null;
    for (const s of motors) {
      const part = byId(s.partId);
      const need = summary.effortPeak[s.name];
      const t = part ? stallTorque(part, supplyFor(part, manifest, parts)) : null;
      if (!part || !t || need === undefined) continue;
      const ratio = need / t.nm;
      if (!worst || ratio > worst.ratio) worst = { slot: s, ratio, need, have: t.nm, part };
    }
    if (worst) {
      const { slot, ratio, need, have, part } = worst;
      const better = ratio > COMFORT ? suggestMotor(need, part, parts, manifest) : undefined;
      const base = { id: 'effort', slot: slot.key, ...(better ? { suggestPart: better.id } : {}) };
      if (ratio >= 0.98) {
        checks.push({ ...base, level: 'fail', title: `${slot.label} is not strong enough`, detail: `It hit its ${nm(have)} limit in this run, so the robot moved less than you asked.` });
      } else if (ratio > COMFORT) {
        checks.push({ ...base, level: 'warn', title: `${slot.label} works hard`, detail: `It needed ${nm(need)} of its ${nm(have)} stall torque. Staying under half keeps it cool.` });
      } else {
        checks.push({ ...base, level: 'pass', title: 'Motors are strong enough', detail: `The busiest, ${slot.label.toLowerCase()}, needed ${nm(need)} of its ${nm(have)} stall torque.` });
      }
    }
  }

  if (clashes.length > 0) {
    checks.push({
      id: 'start', level: 'fail', title: clashes.length === 1 ? 'Something starts in the wrong place' : `${clashes.length} things start in the wrong place`,
      detail: `${clashes.slice(0, 3).join(', ').replace(/_/g, ' ')}${clashes.length > 3 ? ', and more' : ''}. Move it apart in Environment, or this run means nothing.`,
    });
  }

  // A mobile robot that ends on its side has failed, whatever the numbers say.
  if (summary) {
    const robotRoot = slots.find((s) => s.facet === 'structure' && s.body && summary.bodies[s.body]);
    const b = robotRoot?.body ? summary.bodies[robotRoot.body] : undefined;
    if (robotRoot && b) {
      const moved = Math.hypot(b.final[0] - b.start[0], b.final[1] - b.start[1]);
      checks.push(
        b.tiltMax > 50
          ? { id: 'upright', level: 'fail', title: 'It fell over', detail: `It tipped ${Math.round(b.tiltMax)} degrees during the run.` }
          : { id: 'upright', level: 'pass', title: 'It stays upright', detail: `It moved ${moved.toFixed(2)} m and never tipped more than ${Math.ceil(b.tiltMax)} degrees.` },
      );
    }
  }

  // Power.
  const rails = railVolts(manifest, parts);
  const powered = motors.map((s) => ({ s, part: byId(s.partId) })).filter((x): x is { s: Slot; part: PartRecord } => !!x.part);
  if (powered.length > 0) {
    if (rails.length === 0) {
      checks.push({ id: 'power', level: 'todo', slot: 'power:main', title: 'No power supply chosen', detail: 'Pick one so the voltages can be checked.' });
    } else {
      const starved = powered.find(({ part }) => voltageRange(part) !== null && supplyFor(part, manifest, parts) === null);
      const have = rails.map((r) => `${r} V`).join(' and ');
      if (starved) {
        const r = voltageRange(starved.part)!;
        checks.push({
          id: 'power', level: 'fail', slot: starved.s.key, title: `${starved.part.name} can't run on ${have}`,
          detail: `It needs ${r[0] === r[1] ? r[0] : `${r[0]} to ${r[1]}`} V. Add a step-down or choose another motor.`,
        });
      } else {
        checks.push({ id: 'power', level: 'pass', title: 'Voltages match', detail: `Every motor runs from the ${have} you chose.` });
      }
    }
    const buses = [...new Set(powered.map(({ part }) => busOf(part)).filter((b): b is string => b !== null))];
    if (buses.length > 1) {
      checks.push({ id: 'bus', level: 'warn', title: 'Motors speak different languages', detail: `They use ${buses.join(' and ')}, so each kind needs its own cable run and driver.` });
    }
  }

  // Printing.
  const usedDesigns = [...new Set(slots.map((s) => s.designId).filter((d): d is string => d !== null))];
  const measured = usedDesigns.filter((d) => facts[d]);
  if (measured.length > 0) {
    const sorted = (x: readonly number[]) => [...x].sort((a, b) => a - b);
    const fitsBed = (d: string) => {
      const s = facts[d].printSize;
      const flat = sorted([s[0], s[1]]);
      const plate = sorted([bed[0], bed[1]]);
      return flat[0] <= plate[0] && flat[1] <= plate[1] && s[2] <= bed[2];
    };
    const tooBig = measured.find((d) => !fitsBed(d));
    const broken = measured.find((d) => facts[d].pieces > 1);
    const slotOf = (d: string) => slots.find((s) => s.designId === d)?.key;
    if (tooBig) {
      checks.push({
        id: 'bed', level: 'fail', slot: slotOf(tooBig), title: `${designNames[tooBig] ?? tooBig} is too big for the printer`,
        detail: `It is ${facts[tooBig].printSize.map((x) => Math.round(x)).join(' x ')} mm and the bed is ${bed.join(' x ')} mm.`,
      });
    } else {
      checks.push({ id: 'bed', level: 'pass', title: 'Printed parts fit the bed', detail: `${measured.length === 1 ? 'It fits' : `All ${measured.length} designs fit`} a ${bed[0]} x ${bed[1]} mm printer.` });
    }
    if (broken) {
      checks.push({ id: 'pieces', level: 'warn', slot: slotOf(broken), title: `${designNames[broken] ?? broken} is in ${facts[broken].pieces} pieces`, detail: 'Some of the shape is not connected and would come off the printer loose.' });
    }
  }

  const rank: Record<CheckLevel, number> = { fail: 0, warn: 1, todo: 2, pass: 3 };
  return checks.sort((a, b) => rank[a.level] - rank[b.level]);
}
