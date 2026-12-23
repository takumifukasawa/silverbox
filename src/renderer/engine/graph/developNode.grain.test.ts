/**
 * Unit tier for the film-like grain (docs/spec/features-next.md §C): the
 * fx-pixel CPU mirror is a plain function of (px, x, y, width, height), so
 * the grain's statistics — strength vs the old per-cell speckle, midtone
 * weighting, band-limiting, the roughness mix — are measured directly here.
 * GPU/CPU parity is verify-grain.mjs's job.
 */
import { describe, expect, it } from 'vitest';
import { compileDevelop, defaultDevelopParams, isIdentityEffectsPixel, type DevelopParams } from './developNode';
import { mergeDevelopParams } from './graphDoc';
import { pickDevelopFamilies } from './presetFamilies';
import { srgbDecode, srgbEncode } from '../color/srgb';

const WB_IDENTITY: [number, number, number] = [1, 1, 1];
const N = 256;

function grainParams(grain: number, grainRoughness = 50, grainSize = 1.5): DevelopParams {
  const p = defaultDevelopParams();
  p.effects = { ...p.effects, grain, grainRoughness, grainSize };
  return p;
}

/** Encoded-space grain field (output − input) over an N×N flat patch at encoded level `level`. */
function grainField(params: DevelopParams, level: number): Float64Array {
  const { cpu } = compileDevelop(params, WB_IDENTITY, 1);
  expect(cpu).not.toBeNull();
  const lin = srgbDecode(level);
  const out = new Float64Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const px = cpu!([lin, lin, lin], x, y, N, N);
      out[y * N + x] = srgbEncode(px[1]) - level;
    }
  }
  return out;
}

/**
 * The start_commit (4541d34) formula, kept here only as the calibration
 * reference: one uniform pcg-hash value per grainSize cell, ±amplitude 0.25
 * at grain 100, no luminance weighting.
 */
function pcgHashRef(v: number): number {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const t = ((s >>> ((s >>> 28) + 4)) ^ s) >>> 0;
  const w = Math.imul(t, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}
function oldGrainField(grain: number, grainSize = 1.5): Float64Array {
  const out = new Float64Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const h = pcgHashRef((Math.floor(x / grainSize) + pcgHashRef(Math.floor(y / grainSize))) >>> 0);
      out[y * N + x] = (h / 4294967295 - 0.5) * 2 * (grain / 100) * 0.25;
    }
  }
  return out;
}

function rms(f: Float64Array): number {
  let mean = 0;
  for (const v of f) mean += v;
  mean /= f.length;
  let s = 0;
  for (const v of f) s += (v - mean) ** 2;
  return Math.sqrt(s / f.length);
}

/** 1-px gradient energy ÷ variance — high for white/speckle noise, low for band-limited grain. */
function gradientToVariance(f: Float64Array): number {
  let g = 0;
  let n = 0;
  for (let y = 0; y < N - 1; y++) {
    for (let x = 0; x < N - 1; x++) {
      const v = f[y * N + x]!;
      g += (f[y * N + x + 1]! - v) ** 2 + (f[(y + 1) * N + x]! - v) ** 2;
      n++;
    }
  }
  return g / n / rms(f) ** 2;
}

describe('grain — identity', () => {
  it('grain 0 emits no fx-pixel pass whatever grainRoughness is (roughness is not part of the identity test)', () => {
    for (const r of [0, 50, 100]) {
      const p = grainParams(0, r);
      expect(isIdentityEffectsPixel(p.effects)).toBe(true);
      const { passes, cpu } = compileDevelop(p, WB_IDENTITY, 1);
      expect(passes.some((s) => s.shaderId === 'develop/fxPixel')).toBe(false);
      expect(cpu!([0.2, 0.4, 0.6], 3, 5, 10, 10)).toEqual([0.2, 0.4, 0.6]);
    }
  });

  it('grain 0 with another fx-pixel op active adds exactly nothing (amplitude 0)', () => {
    const a = grainParams(0, 50);
    a.effects.dehaze = 20;
    const b = grainParams(0, 90);
    b.effects.dehaze = 20;
    const ca = compileDevelop(a, WB_IDENTITY, 1).cpu!;
    const cb = compileDevelop(b, WB_IDENTITY, 1).cpu!;
    for (let i = 0; i < 50; i++) expect(ca([0.3, 0.2, 0.1], i, i * 3, 64, 64)).toEqual(cb([0.3, 0.2, 0.1], i, i * 3, 64, 64));
  });
});

describe('grain — strength calibration (spec C3)', () => {
  it('mid-gray, roughness 50: RMS within ±20% of the start_commit formula', () => {
    for (const grain of [25, 50]) {
      const newRms = rms(grainField(grainParams(grain), 0.5));
      const oldRms = rms(oldGrainField(grain));
      console.log(`grain ${grain} mid-gray RMS (encoded): old ${oldRms.toFixed(5)} new ${newRms.toFixed(5)} ratio ${(newRms / oldRms).toFixed(3)}`);
      expect(newRms / oldRms).toBeGreaterThan(0.8);
      expect(newRms / oldRms).toBeLessThan(1.2);
    }
  });

  it('energy rises with the amount', () => {
    const r = [10, 40, 80].map((g) => rms(grainField(grainParams(g), 0.5)));
    expect(r[1]!).toBeGreaterThan(r[0]! * 2);
    expect(r[2]!).toBeGreaterThan(r[1]! * 1.5);
  });

  it('the mean stays put', () => {
    const f = grainField(grainParams(60), 0.5);
    let mean = 0;
    for (const v of f) mean += v;
    expect(Math.abs(mean / f.length)).toBeLessThan(0.01);
  });
});

describe('grain — midtone weighting (spec C2)', () => {
  it('strongest in the mids, weaker in shadows/highlights, following 4·Y·(1−Y)', () => {
    const mid = rms(grainField(grainParams(30), 0.5));
    const dark = rms(grainField(grainParams(30), 0.1));
    const bright = rms(grainField(grainParams(30), 0.9));
    expect(dark).toBeLessThan(mid * 0.5);
    expect(bright).toBeLessThan(mid * 0.5);
    // 4·0.1·0.9 = 0.36 — allow for clipping-free sampling noise only
    expect(dark / mid).toBeGreaterThan(0.3);
    expect(dark / mid).toBeLessThan(0.42);
  });
});

describe('grain — spectrum (spec C1)', () => {
  it('band-limited: 1-px gradient energy / variance is lower than the old per-cell speckle', () => {
    for (const size of [1, 1.5, 3]) {
      const oldRatio = gradientToVariance(oldGrainField(50, size));
      const newRatio = gradientToVariance(grainField(grainParams(50, 50, size), 0.5));
      expect(newRatio).toBeLessThan(oldRatio);
    }
  });

  it('roughness shifts the mix: 100 (fine octave) has more 1-px energy than 0 (coarse octave)', () => {
    const coarse = gradientToVariance(grainField(grainParams(50, 0), 0.5));
    const mid = gradientToVariance(grainField(grainParams(50, 50), 0.5));
    const fine = gradientToVariance(grainField(grainParams(50, 100), 0.5));
    expect(mid).toBeGreaterThan(coarse * 1.1);
    expect(fine).toBeGreaterThan(mid * 1.1);
  });

  it('roughness changes character, not strength (octaves are energy-normalized)', () => {
    const r0 = rms(grainField(grainParams(40, 0), 0.5));
    const r100 = rms(grainField(grainParams(40, 100), 0.5));
    expect(r100 / r0).toBeGreaterThan(0.8);
    expect(r100 / r0).toBeLessThan(1.25);
  });

  it('no component finer than 1 px: a sub-pixel grainSize renders exactly like grainSize 1', () => {
    const a = grainField(grainParams(50, 70, 0.4), 0.5);
    const b = grainField(grainParams(50, 70, 1), 0.5);
    expect(Array.from(a)).toEqual(Array.from(b));
  });
});

describe('grainRoughness persistence (spec C7)', () => {
  it('defaults to 50', () => {
    expect(defaultDevelopParams().effects.grainRoughness).toBe(50);
  });

  it('a doc without grainRoughness reads as 50; a stored value survives', () => {
    expect(mergeDevelopParams({ effects: { grain: 30 } }).effects.grainRoughness).toBe(50);
    const kept = mergeDevelopParams({ effects: { grain: 30, grainRoughness: 15 } });
    expect(kept.effects.grain).toBe(30);
    expect(kept.effects.grainRoughness).toBe(15);
  });

  it('a preset applying the effects family carries grainRoughness', () => {
    const preset = grainParams(40, 85);
    const picked = pickDevelopFamilies(preset, defaultDevelopParams(), new Set(['effects']));
    expect(picked.effects.grainRoughness).toBe(85);
  });
});
