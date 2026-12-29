import type { ParamSpec } from '../core/design/types';

/** One number (or yes/no) of a part or an obstacle: a slider with the exact value next to it. */
export function ParamControl({ name, spec, value, onChange }: { name: string; spec: ParamSpec; value: number; onChange: (v: number, done: boolean) => void }) {
  if (spec.min === 0 && spec.max === 1 && spec.step === 1) {
    return (
      <label className="switch">
        <input type="checkbox" checked={value >= 1} onChange={(e) => onChange(e.target.checked ? 1 : 0, true)} />
        <span>{spec.label}</span>
      </label>
    );
  }
  return (
    <div className="slider">
      <label htmlFor={`p-${name}`}>{spec.label}</label>
      <span className="slider-number">
        <input
          type="number" aria-label={spec.label} min={spec.min} max={spec.max} step={spec.step} value={value}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && e.target.value !== '') onChange(Math.min(spec.max, Math.max(spec.min, v)), true);
          }}
        />
        {spec.unit && <span className="unit">{spec.unit}</span>}
      </span>
      <input
        id={`p-${name}`} type="range" min={spec.min} max={spec.max} step={spec.step} value={value}
        onChange={(e) => onChange(Number(e.target.value), false)}
      />
    </div>
  );
}
