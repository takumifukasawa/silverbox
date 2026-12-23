import { describe, expect, it } from 'vitest';
import {
  clampToDef,
  committedValue,
  decimalsOf,
  snapToStep,
  steppedValue,
  type ParamDef,
} from './paramRowModel';

const exposure: ParamDef = { label: 'Exposure', min: -5, max: 5, step: 0.01, default: 0 };
const contrast: ParamDef = { label: 'Contrast', min: -100, max: 100, step: 1, default: 0 };
const radius: ParamDef = { label: 'Radius', min: 0.5, max: 3, step: 0.1, default: 1 };
const temp: ParamDef = { label: 'Temp', min: 2000, max: 50000, step: 1, default: 0, scale: 'log', gradient: 'x' };

describe('decimalsOf', () => {
  it('counts the decimals of a step', () => {
    expect(decimalsOf(1)).toBe(0);
    expect(decimalsOf(0.1)).toBe(1);
    expect(decimalsOf(0.01)).toBe(2);
    expect(decimalsOf(1e-7)).toBe(7);
  });
});

describe('committedValue', () => {
  it('keeps a typed number as typed, clamped like the old number input', () => {
    expect(committedValue(contrast, 12.5, 'type', null)).toBe(12.5);
    expect(committedValue(exposure, 2, 'type', null)).toBe(2);
    expect(committedValue(exposure, 9, 'type', null)).toBe(5);
    expect(committedValue(contrast, -300, 'type', null)).toBe(-100);
  });

  it('puts drags and key steps on the step grid from min, like the old range input', () => {
    expect(committedValue(contrast, 12.4, 'drag', 0)).toBe(12);
    expect(committedValue(exposure, 0.123456, 'drag', 0)).toBe(0.12);
    expect(committedValue(exposure, 0.01, 'step', null)).toBe(0.01);
    expect(committedValue(contrast, 140, 'drag', 0)).toBe(100);
  });

  it('commits a reset as the default, even off the grid (an as-shot white balance)', () => {
    expect(committedValue(contrast, 12.5, 'reset', null)).toBe(12.5);
    expect(committedValue(temp, 6496.4, 'reset', null)).toBe(6496.4);
  });

  it('restores the start of a drag exactly on Escape, even off the grid', () => {
    expect(committedValue(contrast, 12.5, 'drag', 12.5)).toBe(12.5);
  });
});

describe('steppedValue', () => {
  // what vernia-ui proposes for one press: 1 % of a range, Alt a tenth of that, Shift ten times it
  const press = (def: ParamDef, v: number, dir: 1 | -1, size: 'step' | 'fine' | 'coarse' = 'step') => {
    const pct = (def.max - def.min) / 100;
    const raw = clampToDef(def, v + dir * pct * { step: 1, fine: 0.1, coarse: 10 }[size]);
    const next = steppedValue(def, v, raw, size);
    // nothing after it (ParamField) may change the value again
    expect(committedValue(def, next, 'step', null)).toBe(next);
    return next;
  };

  it("one press is the row's own step, also where 1 % of the range is shorter or longer", () => {
    expect([press(radius, 1, 1), press(radius, 1, -1)]).toEqual([1.1, 0.9]);
    expect([press(exposure, 0, 1), press(exposure, 0, -1)]).toEqual([0.01, -0.01]);
    expect([press(contrast, 2, 1), press(contrast, 2, -1)]).toEqual([3, 1]);
  });

  it('no row is stuck: every value of the grid is reached, up and down', () => {
    for (const def of [radius, exposure, contrast, { ...radius, min: 0, max: 3, step: 1 }]) {
      const count = Math.round((def.max - def.min) / def.step);
      let v = def.min;
      for (let i = 0; i < count; i++) v = press(def, v, 1);
      expect(v).toBe(def.max);
      expect(press(def, v, 1)).toBe(def.max);
      for (let i = 0; i < count; i++) v = press(def, v, -1);
      expect(v).toBe(def.min);
    }
  });

  it('from a typed value between two steps it reaches the next one', () => {
    expect([press(contrast, 12.5, 1), press(contrast, 12.5, -1)]).toEqual([13, 12]);
  });

  it('Shift stays coarse, Alt is never below the grid', () => {
    expect([press(contrast, 0, 1, 'coarse'), press(exposure, 0, -1, 'coarse')]).toEqual([20, -1]);
    expect([press(contrast, 0, 1, 'fine'), press(exposure, 0, 1, 'fine'), press(radius, 1, 1, 'fine')]).toEqual([1, 0.01, 1.1]);
    expect(press({ ...radius, min: 0, max: 3, step: 1 }, 1, 1, 'coarse')).toBe(2);
  });

  it('a log row moves by a thousandth of its length, as its range input did; Alt by one unit', () => {
    // the old row: Math.round(min * exp(pos / 1000 * ln(max / min))) at pos ± 1
    const at = (pos: number) => Math.round(2000 * Math.exp((pos / 1000) * Math.log(25)));
    for (const pos of [0, 1, 314, 700, 999]) {
      expect(press(temp, at(pos), 1)).toBe(at(pos + 1));
      expect(press(temp, at(pos + 1), -1)).toBe(at(pos));
    }
    expect(press(temp, 50000, 1)).toBe(50000);
    expect(press(temp, 5500, 1, 'fine')).toBe(5501);
    expect(press(temp, 5500, 1, 'coarse')).toBe(10300);
  });
});

describe('snapToStep / clampToDef', () => {
  it('rounds without float noise', () => {
    expect(snapToStep(radius, 0.5 + 0.1 * 3)).toBe(0.8);
    expect(snapToStep(exposure, 0.1 + 0.2)).toBe(0.3);
    expect(clampToDef(radius, 0)).toBe(0.5);
  });
});
