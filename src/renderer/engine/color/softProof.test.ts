import { describe, expect, it } from 'vitest';
import { GAMUT_WARNING_COLOR, proofPixel, softProofShader } from './softProof';
import { P3_TO_SRGB, SRGB_TO_WORK, WORK_TO_P3, WORK_TO_SRGB } from './workingSpace';

type V3 = [number, number, number];
const mul = (m: readonly (readonly number[])[], v: readonly number[]): V3 =>
  m.map((r) => r[0]! * v[0]! + r[1]! * v[1]! + r[2]! * v[2]!) as V3;
const warns = (rgb: V3, space: 'srgb' | 'p3') => proofPixel(rgb, space).outOfGamut;

describe('P3_TO_SRGB', () => {
  it('after WORK_TO_P3 gives what WORK_TO_SRGB gives, and keeps white', () => {
    for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.4, 0.3, 0.2]] as V3[]) {
      const viaP3 = mul(P3_TO_SRGB, mul(WORK_TO_P3, v));
      mul(WORK_TO_SRGB, v).forEach((want, i) => expect(viaP3[i]).toBeCloseTo(want, 3));
    }
    for (const v of mul(P3_TO_SRGB, [1, 1, 1])) expect(v).toBeCloseTo(1, 9);
  });
});

describe('proofPixel', () => {
  it('every sRGB colour is inside both gamuts, the corners of the cube included', () => {
    for (let r = 0; r <= 4; r++) for (let g = 0; g <= 4; g++) for (let b = 0; b <= 4; b++) {
      const work = mul(SRGB_TO_WORK, [r / 4, g / 4, b / 4]);
      expect([r, g, b, warns(work, 'srgb'), warns(work, 'p3')]).toEqual([r, g, b, false, false]);
    }
  });

  it('a P3 primary is outside sRGB and inside P3; a Rec.2020 primary is outside both', () => {
    const p3Red: V3 = [0.753833, 0.045744, -0.00121]; // Display P3 red in linear Rec.2020
    expect(warns(p3Red, 'srgb')).toBe(true);
    expect(warns(p3Red, 'p3')).toBe(false);
    expect(warns([0, 1, 0], 'srgb')).toBe(true);
    expect(warns([0, 1, 0], 'p3')).toBe(true);
  });

  it('a neutral highlight above 1 is clipped exposure, not a gamut problem', () => {
    expect(warns([3, 3, 3], 'srgb')).toBe(false);
    expect(proofPixel([3, 3, 3], 'srgb').encoded).toEqual([1, 1, 1]);
    expect(warns([0, 3, 0], 'srgb')).toBe(true);
  });

  it('a colour too bright for sRGB with no negative channel is outside it', () => {
    expect(warns([1, 0.8, 0.8], 'srgb')).toBe(true);
  });
});

describe('softProofShader', () => {
  it('draws the warning colour only when asked to', () => {
    const color = `vec3f(${GAMUT_WARNING_COLOR.map((v) => v.toFixed(1)).join(', ')})`;
    expect(softProofShader({ space: 'p3', gamutWarning: true })).toContain(color);
    expect(softProofShader({ space: 'p3', gamutWarning: false })).not.toContain(color);
  });
});
