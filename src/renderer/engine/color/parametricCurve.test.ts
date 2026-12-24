/**
 * Parametric tone curve (docs/spec/features-next-3.md W6): identity, monotone
 * at every slider / split combination, splits move the range a slider acts
 * on, and the stage runs BEFORE the point curves.
 */
import { describe, expect, it } from 'vitest';
import {
  CURVE_MAX,
  clampParametricCurve,
  compileDevelop,
  defaultDevelopParams,
  defaultParametricCurve,
  isIdentityToneCurve,
  parametricSplitRange,
  type ParametricCurveParams,
} from '../graph/developNode';
import { buildToneCurveLut, curveEvaluator, parametricCurveEvaluator, TONE_CURVE_LUT_SIZE } from './toneCurve';

const pc = (over: Partial<ParametricCurveParams>): ParametricCurveParams => ({ ...defaultParametricCurve(), ...over });
const XS = Array.from({ length: 1021 }, (_, i) => (i / 1020) * CURVE_MAX);
/** The x range (0..100) where the curve leaves the diagonal by more than 0.5/255. */
const reach = (p: ParametricCurveParams): [number, number] => {
  const f = parametricCurveEvaluator(p);
  const moved = XS.filter((x) => Math.abs(f(x) - x) > 0.5).map((x) => (x / CURVE_MAX) * 100);
  return [Math.min(...moved), Math.max(...moved)];
};
const toneCurve = (over: Partial<ReturnType<typeof defaultDevelopParams>['toneCurve']>) => ({ ...defaultDevelopParams().toneCurve, ...over });

describe('parametric curve: identity', () => {
  it('is identity with every slider at 0, wherever the splits are', () => {
    for (const p of [pc({}), pc({ shadowSplit: 10, midtoneSplit: 60, highlightSplit: 85 })]) {
      expect(isIdentityToneCurve(toneCurve({ parametric: p }))).toBe(true);
      const develop = { ...defaultDevelopParams(), toneCurve: toneCurve({ parametric: p }) };
      expect(compileDevelop(develop, [1, 1, 1], 1).passes).toEqual([]);
    }
  });

  it('leaves a point curve’s LUT bit-identical', () => {
    const rgb: [number, number][] = [[0, 10], [96, 150], [255, 240]];
    const master = curveEvaluator(rgb);
    const lut = buildToneCurveLut(toneCurve({ rgb, parametric: pc({ shadowSplit: 15 }) }));
    for (let i = 0; i < TONE_CURVE_LUT_SIZE; i++) {
      expect(lut[i * 4]).toBe(Math.fround(master((i / (TONE_CURVE_LUT_SIZE - 1)) * CURVE_MAX) / CURVE_MAX));
    }
  });

  it('any slider alone emits the tone-curve pass', () => {
    for (const key of ['highlights', 'lights', 'darks', 'shadows'] as const) {
      const develop = { ...defaultDevelopParams(), toneCurve: toneCurve({ parametric: pc({ [key]: 1 }) }) };
      expect(compileDevelop(develop, [1, 1, 1], 1).passes.map((p) => p.shaderId)).toEqual(['develop/toneCurve']);
    }
  });
});

describe('parametric curve: shape', () => {
  it('never decreases, and keeps black and white, at every extreme', () => {
    const levels = [-100, 0, 100];
    const splits: [number, number, number][] = [[25, 50, 75], [10, 20, 30], [70, 80, 90], [10, 50, 90], [10, 80, 90], [10, 20, 90]];
    for (const [shadowSplit, midtoneSplit, highlightSplit] of splits)
      for (const highlights of levels)
        for (const lights of levels)
          for (const darks of levels)
            for (const shadows of levels) {
              const p = { highlights, lights, darks, shadows, shadowSplit, midtoneSplit, highlightSplit };
              const ys = XS.map(parametricCurveEvaluator(p));
              expect(ys[0]).toBe(0);
              expect(ys[ys.length - 1]).toBe(CURVE_MAX);
              const drop = Math.min(...ys.slice(1).map((y, i) => y - ys[i]!));
              expect(drop, JSON.stringify(p)).toBeGreaterThan(0);
            }
  });

  it('+ lifts and − lowers, most inside the slider’s own region', () => {
    const regions = { shadows: [0, 25], darks: [25, 50], lights: [50, 75], highlights: [75, 100] } as const;
    for (const [key, [lo, hi]] of Object.entries(regions)) {
      for (const amount of [60, -60]) {
        const f = parametricCurveEvaluator(pc({ [key]: amount }));
        const shift = XS.map((x) => (f(x) - x) * Math.sign(amount));
        expect(Math.min(...shift)).toBeGreaterThan(-1e-9);
        const peak = (XS[shift.indexOf(Math.max(...shift))]! / CURVE_MAX) * 100;
        expect(peak).toBeGreaterThan(lo);
        expect(peak).toBeLessThan(hi);
      }
    }
  });

  it('is strictly local: a slider ends at the middle of the neighbouring region', () => {
    expect(reach(pc({ shadows: 100 }))[1]).toBeLessThan(37.5);
    expect(reach(pc({ highlights: 100 }))[0]).toBeGreaterThan(62.5);
  });

  it('moving a split changes the range each neighbouring slider acts on', () => {
    expect(reach(pc({ shadows: 100, shadowSplit: 40 }))[1]).toBeGreaterThan(reach(pc({ shadows: 100 }))[1] + 3);
    expect(reach(pc({ highlights: 100, highlightSplit: 60 }))[0]).toBeLessThan(reach(pc({ highlights: 100 }))[0] - 3);
    const peakOf = (p: ParametricCurveParams) => {
      const f = parametricCurveEvaluator(p);
      return XS.reduce((best, x) => (f(x) - x > f(best) - best ? x : best), 0);
    };
    expect(peakOf(pc({ darks: 100, midtoneSplit: 65 }))).toBeGreaterThan(peakOf(pc({ darks: 100 })) + 5);
    expect(peakOf(pc({ lights: 100, midtoneSplit: 35 }))).toBeLessThan(peakOf(pc({ lights: 100 })) - 5);
  });
});

describe('parametric curve: composition with the point curves', () => {
  it('runs first: out = rgb(channel(parametric(x)))', () => {
    const parametric = pc({ darks: 70, highlights: -40 });
    const r: [number, number][] = [[0, 30], [255, 255]];
    // deliberately non-monotone: only the parametric stage has to be monotone
    const rgb: [number, number][] = [[0, 0], [80, 160], [160, 90], [255, 255]];
    const lut = buildToneCurveLut(toneCurve({ rgb, r, parametric }));
    const [first, own, master] = [parametricCurveEvaluator(parametric), curveEvaluator(r), curveEvaluator(rgb)];
    for (let i = 0; i < TONE_CURVE_LUT_SIZE; i += 31) {
      const x = (i / (TONE_CURVE_LUT_SIZE - 1)) * CURVE_MAX;
      expect(lut[i * 4]).toBeCloseTo(master(own(first(x))) / CURVE_MAX, 6);
      expect(lut[i * 4 + 1]).toBeCloseTo(master(first(x)) / CURVE_MAX, 6);
    }
  });
});

describe('clampParametricCurve', () => {
  it('keeps valid values and orders the splits at least 10 apart', () => {
    const ok = pc({ highlights: 12.5, shadowSplit: 30, midtoneSplit: 41, highlightSplit: 88 });
    expect(clampParametricCurve(ok)).toEqual(ok);
    expect(clampParametricCurve(pc({ lights: 400, darks: -101, shadowSplit: 95, midtoneSplit: 5, highlightSplit: 0 }))).toEqual(
      pc({ lights: 100, darks: -100, shadowSplit: 70, midtoneSplit: 80, highlightSplit: 90 })
    );
  });

  it('the range offered for a split never reaches its neighbours', () => {
    const p = pc({ shadowSplit: 30, midtoneSplit: 50, highlightSplit: 65 });
    expect(parametricSplitRange(p, 'shadowSplit')).toEqual([10, 40]);
    expect(parametricSplitRange(p, 'midtoneSplit')).toEqual([40, 55]);
    expect(parametricSplitRange(p, 'highlightSplit')).toEqual([60, 90]);
  });
});
