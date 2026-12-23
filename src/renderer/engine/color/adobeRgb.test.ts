import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ADOBE_RGB_GAMMA, adobeRgbEncode, workToAdobeRgb8 } from './adobeRgb';
import { WORK_TO_ADOBERGB } from './workingSpace';

type V3 = [number, number, number];
const mul = (m: readonly (readonly number[])[], v: readonly number[]): V3 =>
  m.map((r) => r[0]! * v[0]! + r[1]! * v[1]! + r[2]! * v[2]!) as V3;
function inverse(m: number[][]): number[][] {
  const [[a, b, c], [d, e, f], [g, h, i]] = m as [V3, V3, V3];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [
    [e * i - f * h, c * h - b * i, b * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b * g - a * h, a * e - b * d],
  ].map((r) => r.map((x) => x / det));
}
/** RGB → XYZ from xy chromaticities, white D65 (0.3127, 0.3290). */
function rgbToXyz(xy: [number, number][]): number[][] {
  const white = [0.3127 / 0.329, 1, (1 - 0.3127 - 0.329) / 0.329];
  const M = [0, 1, 2].map((r) => xy.map(([x, y]) => [x / y, 1, (1 - x - y) / y][r]!));
  const s = mul(inverse(M), white);
  return M.map((r) => r.map((v, j) => v * s[j]!));
}

describe('AdobeRGB exit math', () => {
  it('the matrix is Rec.2020 → Adobe RGB (1998) primaries, both D65, and keeps white', () => {
    const work = rgbToXyz([[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]]);
    const adobe = inverse(rgbToXyz([[0.64, 0.33], [0.21, 0.71], [0.15, 0.06]]));
    for (let j = 0; j < 3; j++) {
      const col = mul(adobe, [work[0]![j]!, work[1]![j]!, work[2]![j]!]);
      for (let i = 0; i < 3; i++) expect(WORK_TO_ADOBERGB[i]![j]).toBeCloseTo(col[i]!, 5);
    }
    for (const v of mul(WORK_TO_ADOBERGB, [1, 1, 1])) expect(v).toBeCloseTo(1, 9);
  });

  it('the curve is the exponent the shipped profile declares (u8Fixed8 curv)', () => {
    const icc = readFileSync(new URL('../../../../assets/AdobeCompat-v2.icc', import.meta.url));
    let gamma = NaN;
    for (let i = 0; i < icc.readUInt32BE(128); i++) {
      const o = 132 + i * 12;
      if (icc.toString('latin1', o, o + 4) === 'rTRC') gamma = icc.readUInt16BE(icc.readUInt32BE(o + 4) + 12) / 256;
    }
    expect(ADOBE_RGB_GAMMA).toBe(gamma);
    expect(adobeRgbEncode(0)).toBe(0);
    expect(adobeRgbEncode(-1)).toBe(0);
    expect(adobeRgbEncode(2)).toBe(1);
    expect(adobeRgbEncode(0.5) ** ADOBE_RGB_GAMMA).toBeCloseTo(0.5, 12);
  });

  it('clips colours outside the gamut and maps grey to grey', () => {
    expect(workToAdobeRgb8([1, 1, 1])).toEqual([255, 255, 255]);
    expect(workToAdobeRgb8([0, 1, 0])).toEqual([0, 255, 0]);
    const [r, g, b] = workToAdobeRgb8([0.18, 0.18, 0.18]);
    expect(r === g && g === b).toBe(true);
  });
});
