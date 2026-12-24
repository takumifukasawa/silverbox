import { describe, expect, it } from 'vitest';
import { settingNumber } from './settingsNumber';

const EV = { step: 0.25, base: 0 };
const PX = { step: 64, base: 256 };

describe('settingNumber', () => {
  it('keeps a typed value as typed', () => {
    expect(settingNumber(EV, 0.333, 'type', 0)).toBe(0.333);
    expect(settingNumber(PX, 1000, 'type', 2560)).toBe(1000);
  });

  it('puts a drag on the grid', () => {
    expect(settingNumber(EV, 0.6, 'drag', 0)).toBe(0.5);
    expect(settingNumber(PX, 2600, 'drag', 2560)).toBe(2624);
  });

  it('moves one grid step for a key step shorter than half the grid', () => {
    expect(settingNumber(EV, 0.6, 'step', 0.5)).toBe(0.75);
    expect(settingNumber(EV, 0.4, 'step', 0.5)).toBe(0.25);
    expect(settingNumber(EV, 0.4, 'step', 0.3)).toBe(0.5);
  });

  it('goes to the nearest grid value from a typed one between two', () => {
    expect(settingNumber(PX, 1064, 'step', 1000)).toBe(1024);
    expect(settingNumber(PX, 936, 'step', 1000)).toBe(960);
  });

  it('follows a longer step (Shift, Home / End)', () => {
    expect(settingNumber(EV, 5, 'step', 0.5)).toBe(5);
    expect(settingNumber(PX, 3200, 'step', 2560)).toBe(3200);
  });
});
