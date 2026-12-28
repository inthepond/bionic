import { outputVolts, voltageRange } from '../../catalog/specs';
import type { PartRecord } from '../../catalog/types';
import type { RobotManifest } from '../project/manifest';

/** Voltages the chosen power parts put out, highest first. */
export function railVolts(manifest: RobotManifest, parts: PartRecord[]): number[] {
  const rails: number[] = [];
  for (const [key, id] of Object.entries(manifest.assignments)) {
    if (!key.startsWith('power:')) continue;
    const part = parts.find((p) => p.id === id);
    const volts = part ? outputVolts(part) : null;
    if (volts !== null) rails.push(volts);
  }
  return rails.sort((a, b) => b - a);
}

/** The best rail this part can run from, or null when nothing chosen fits it. */
export function supplyFor(part: PartRecord, manifest: RobotManifest, parts: PartRecord[]): number | null {
  const range = voltageRange(part);
  if (!range) return null;
  return railVolts(manifest, parts).find((r) => r >= range[0] - 0.05 && r <= range[1] + 0.05) ?? null;
}
