export type PartCategory = 'actuation' | 'sensing' | 'compute' | 'power' | 'end-effector';

export type PartKind =
  | 'smart-servo'
  | 'bldc-driver'
  | 'encoder'
  | 'imu'
  | 'lidar-2d'
  | 'lidar-3d'
  | 'depth-camera'
  | 'camera'
  | 'mcu'
  | 'sbc'
  | 'ai-edge'
  | 'regulator'
  | 'psu'
  | 'gripper';

export const KIND_TO_CATEGORY: Record<PartKind, PartCategory> = {
  'smart-servo': 'actuation',
  'bldc-driver': 'actuation',
  encoder: 'sensing',
  imu: 'sensing',
  'lidar-2d': 'sensing',
  'lidar-3d': 'sensing',
  'depth-camera': 'sensing',
  camera: 'sensing',
  mcu: 'compute',
  sbc: 'compute',
  'ai-edge': 'compute',
  regulator: 'power',
  psu: 'power',
  gripper: 'end-effector',
};

export interface PartSource {
  label: string;
  url: string;
}

/**
 * One real-world part. Every spec value must be verifiable against the listed
 * sources, and `provenance` records when and against what it was verified.
 * A sparse record is correct; a plausible-but-unverified number is a bug.
 */
export interface PartRecord {
  id: string;
  name: string;
  manufacturer: string;
  category: PartCategory;
  kind: PartKind;
  summary: string;
  specs: Record<string, string>;
  interfaces: string[];
  priceUsd?: number;
  priceNote?: string;
  openSource?: { hardware: boolean; firmware: boolean; license: string };
  sources: PartSource[];
  provenance: string;
  notes?: string;
}
