/**
 * The pure part of ParamRow (ParamRow.tsx): what a change commits.
 *
 * The committed values are the ones the old range + number row (InspectorPanel's ParamSlider)
 * committed: a typed number is kept as typed and only clamped (the number input did that), while
 * a drag or a key step lands on the def's step grid counted from `min` (the range input did
 * that), and a reset commits the default as it is.
 */

/** Where a number field's change came from (kit NumberField `onChange`). */
export type NumberChange = 'drag' | 'type' | 'step' | 'reset';

/** Decimals of a step (0.01 → 2, 0.5 → 1, 1 → 0). */
export function decimalsOf(step: number): number {
  if (!Number.isFinite(step) || Number.isInteger(step)) return 0;
  const s = String(step);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Number(e[1]);
  return s.split('.')[1]?.length ?? 0;
}

/** A parameter row's range and default; OpParamDef (engine/graph/ops.ts) fits it. */
export type ParamDef = {
  label: string;
  min: number;
  max: number;
  step: number;
  /** Absent: the value has no default (a spot's radius), so there is nothing to reset to. */
  default?: number;
  /** Logarithmic positions (Kelvin temperature); typed values and steps stay in real units. */
  scale?: 'log';
  /** A CSS gradient along the range (white balance, HSL): the colour the value moves towards,
   * drawn as a strip at the field's bottom edge instead of the accent bar. */
  gradient?: string;
  /** Decimals shown; default: the decimals of `step`. */
  precision?: number;
  /** Shown after the value in the inert grey. */
  unit?: string;
};

export const clampToDef = (def: ParamDef, v: number): number => Math.min(def.max, Math.max(def.min, v));

/** `v` on the step grid from `min`, without float noise beyond the step's decimals. */
export function snapToStep(def: ParamDef, v: number): number {
  if (!(def.step > 0)) return v;
  const n = Math.round((v - def.min) / def.step);
  const digits = Math.max(decimalsOf(def.step), decimalsOf(def.min));
  return Number((def.min + n * def.step).toFixed(digits));
}

/** One press of ↑ ↓ or ▸ ◂, with Alt (`fine`), or a longer one: Shift + ↑ ↓, PageUp / PageDown, Home / End. */
export type StepSize = 'step' | 'fine' | 'coarse';

/** Key steps from end to end of a `scale: 'log'` row (its former range input ran over 0..1000). */
const LOG_STEPS = 1000;

/**
 * The value a key step or a ▸ ◂ click reaches from `current`, where vernia-ui proposes `v`. Its one
 * step is 1 % of the range, so only the direction of `step` and `fine` is used: they move by the
 * row's own step, to the next value of its grid (a log row by one of LOG_STEPS positions, and by its
 * step with Alt). A coarse one keeps vernia-ui's length. Each moves by at least one grid step, so no
 * row is stuck on a value.
 */
export function steppedValue(
  d: { step: number; min?: number; max?: number; scale?: 'log' },
  current: number,
  v: number,
  size: StepSize
): number {
  if (!(d.step > 0) || v === current) return v;
  const min = d.min ?? -Infinity;
  const max = d.max ?? Infinity;
  const def = { label: '', step: d.step, min: d.min ?? 0, max };
  const up = v > current;
  if (size === 'step' && d.scale === 'log') {
    const span = Math.log(max / min);
    const at = Math.round((LOG_STEPS * Math.log(Math.max(min, current) / min)) / span) + (up ? 1 : -1);
    v = min * Math.exp((at / LOG_STEPS) * span);
  }
  // in grid steps from the base; the rounding is slack for float noise in a value on the grid
  const at = (x: number) => Math.round(((x - def.min) / d.step) * 1e6) / 1e6;
  const next = up ? Math.floor(at(current)) + 1 : Math.ceil(at(current)) - 1;
  const proposed = Math.round(at(v));
  const n = size === 'fine' || (size === 'step' && d.scale !== 'log') ? next : up ? Math.max(next, proposed) : Math.min(next, proposed);
  return Math.min(max, Math.max(min, snapToStep(def, def.min + n * d.step)));
}

/**
 * The value a change commits. `dragStart` is the value the current drag started from: vernia-ui
 * hands it back on Escape, and it is restored exactly even when it is off the grid (typed).
 */
export function committedValue(def: ParamDef, v: number, how: NumberChange, dragStart: number | null): number {
  if (!Number.isFinite(v)) return v;
  if (how === 'type' || how === 'reset') return clampToDef(def, v);
  if (how === 'drag' && dragStart !== null && v === dragStart) return v;
  return clampToDef(def, snapToStep(def, clampToDef(def, v)));
}
