import { describe, expect, it } from 'vitest';
import {
  clampToDef,
  committedValue,
  decimalsOf,
  snapToStep,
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
    expect(committedValue(radius, 1.025, 'step', null)).toBe(1);
    expect(committedValue(radius, 1.075, 'step', null)).toBe(1.1);
    expect(committedValue(contrast, 0.2, 'step', null)).toBe(0);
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

describe('snapToStep / clampToDef', () => {
  it('rounds without float noise', () => {
    expect(snapToStep(radius, 0.5 + 0.1 * 3)).toBe(0.8);
    expect(snapToStep(exposure, 0.1 + 0.2)).toBe(0.3);
    expect(clampToDef(radius, 0)).toBe(0.5);
  });
});
