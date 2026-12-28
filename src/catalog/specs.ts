import type { PartRecord } from './types';

/**
 * Reads engineering numbers out of the catalog's human-readable spec lines.
 * Nothing here guesses: a value that is not on the record comes back null.
 */

export interface TorquePoint {
  nm: number;
  volts: number | null;
}

/** Every "<x> N.m ... <v> V" pair on the stall torque line, lowest voltage first. */
export function stallTorquePoints(part: PartRecord): TorquePoint[] {
  const line = part.specs['stall torque'];
  if (!line) return [];
  const points: TorquePoint[] = [];
  for (const chunk of line.split(';')) {
    const nm = /([\d.]+)\s*N\.?m/i.exec(chunk);
    if (!nm) continue;
    const volts = /at\s*([\d.]+)\s*V/i.exec(chunk);
    points.push({ nm: Number(nm[1]), volts: volts ? Number(volts[1]) : null });
  }
  return points.sort((a, b) => (a.volts ?? 0) - (b.volts ?? 0));
}

/** Stall torque at the supply voltage: the best listed point that does not exceed it. */
export function stallTorque(part: PartRecord, supplyVolts?: number | null): TorquePoint | null {
  const points = stallTorquePoints(part);
  if (points.length === 0) return null;
  if (supplyVolts == null) {
    const rec = recommendedVolts(part);
    return points.find((p) => p.volts === rec) ?? points[points.length - 1];
  }
  const usable = points.filter((p) => p.volts === null || p.volts <= supplyVolts + 0.05);
  return usable[usable.length - 1] ?? points[0];
}

export function voltageRange(part: PartRecord): [number, number] | null {
  const line = part.specs['operating voltage'];
  if (!line) return null;
  const head = line.split('(')[0];
  const nums = [...head.matchAll(/([\d.]+)/g)].map((m) => Number(m[1])).filter((n) => n > 0);
  if (nums.length === 0) return null;
  return nums.length === 1 ? [nums[0], nums[0]] : [Math.min(...nums), Math.max(...nums)];
}

export function recommendedVolts(part: PartRecord): number | null {
  const m = /Recommended\s*:\s*([\d.]+)/i.exec(part.specs['operating voltage'] ?? '');
  return m ? Number(m[1]) : (voltageRange(part)?.[1] ?? null);
}

/** Output voltage of a supply or regulator. */
export function outputVolts(part: PartRecord): number | null {
  const m = /([\d.]+)\s*V/i.exec(part.specs['output voltage'] ?? part.specs['output'] ?? '');
  return m ? Number(m[1]) : null;
}

export function massKg(part: PartRecord): number | null {
  const line = part.specs.weight ?? part.specs.mass;
  const m = line ? /([\d.]+)\s*(kg|g)\b/i.exec(line) : null;
  if (!m) return null;
  return m[2].toLowerCase() === 'kg' ? Number(m[1]) : Number(m[1]) / 1000;
}

export function dimensionsMm(part: PartRecord): [number, number, number] | null {
  const m = /([\d.]+)\s*x\s*([\d.]+)\s*x\s*([\d.]+)\s*mm/i.exec(part.specs.dimensions ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export interface MotorBody {
  /** Across the case, mm. */
  w: number;
  /** Along the case, mm. The shaft sits near one end of this. */
  l: number;
  /** Along the shaft, mm. */
  d: number;
}

/** Case size of a servo, with its axes named. Smart servos are longest away from the shaft. */
export function motorBody(part: PartRecord): MotorBody | null {
  const dims = dimensionsMm(part);
  if (!dims || part.category !== 'actuation') return null;
  const [w, d, l] = [...dims].sort((a, b) => a - b);
  return { w, l, d };
}

/** Bus family, for spotting motors that cannot share a cable. */
export function busOf(part: PartRecord): string | null {
  const text = part.interfaces.join(' ').toLowerCase();
  const maker = part.manufacturer.toLowerCase();
  if (/rs-?485/.test(text) && !/ttl/.test(text)) return `${maker} RS-485`;
  if (/ttl/.test(text)) return `${maker} TTL`;
  if (/can-?fd/.test(text)) return 'CAN-FD';
  return null;
}
