import type { NumberChange } from './kit';

/** The step grid of a number setting: values `base + n * step`. */
export type SettingGrid = { step: number; base: number };

/**
 * The value a change of a number setting stands for. A typed value is kept as typed; a drag lands
 * on the grid; a key or a ◂ ▸ click always reaches the next grid value, even when the field's own
 * step (1 % of its range) is shorter than the grid's and would round back to `current`.
 */
export function settingNumber(grid: SettingGrid, v: number, how: NumberChange, current: number): number {
  if (how === 'type' || how === 'reset') return v;
  const { step, base } = grid;
  // slack for float noise in a value that is already on the grid
  const at = (x: number) => Math.round(((x - base) / step) * 1e6) / 1e6;
  let n = Math.round(at(v));
  if (how === 'step' && v > current) n = Math.max(Math.floor(at(v)), Math.floor(at(current)) + 1);
  if (how === 'step' && v < current) n = Math.min(Math.ceil(at(v)), Math.ceil(at(current)) - 1);
  return base + n * step;
}
