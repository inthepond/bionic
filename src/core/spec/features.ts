import type { SimInfo } from '../sim/engine';

/**
 * Named Observation/Action feature dicts generated from the robot model
 * (DESIGN.md invariant 5, LeRobot semantics). The same spec describes a
 * simulated robot and a real one, so sim-to-real is a RobotBackend swap:
 * get_observation() fills these keys, send_action() consumes them.
 */

export interface FeatureSpec {
  dtype: 'float64';
  shape: [number];
  /** One name per element, in order. */
  names: string[];
  /** Per-element [lo, hi]; only present when the model bounds the value. */
  range?: ([number, number] | null)[];
}

export interface RobotFeatures {
  observation: Record<string, FeatureSpec>;
  action: Record<string, FeatureSpec>;
}

export function buildFeatures(info: SimInfo): RobotFeatures {
  const observation: Record<string, FeatureSpec> = {};
  const action: Record<string, FeatureSpec> = {};

  if (info.joints.length > 0) {
    observation['observation.state'] = {
      dtype: 'float64',
      shape: [info.joints.length * 2],
      names: [
        ...info.joints.map((j) => `${j.name}.pos`),
        ...info.joints.map((j) => `${j.name}.vel`),
      ],
    };
  }
  for (const s of info.sensors) {
    observation[`observation.sensor.${s.name}`] = {
      dtype: 'float64',
      shape: [s.dim],
      names: s.dim === 1 ? [s.name] : Array.from({ length: s.dim }, (_, i) => `${s.name}[${i}]`),
    };
  }
  if (info.actuators.length > 0) {
    action['action'] = {
      dtype: 'float64',
      shape: [info.actuators.length],
      names: info.actuators.map((a) => a.name),
      range: info.actuators.map((a) => (a.limited ? a.ctrlrange : null)),
    };
  }
  return { observation, action };
}
