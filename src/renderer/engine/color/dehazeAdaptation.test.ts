import { describe, expect, it } from 'vitest';
import {
  DEHAZE_ADAPT_MIN,
  DEHAZE_ADAPT_MAX,
  DEHAZE_NEUTRAL_ADAPTATION,
  dehazeAdaptationForHaze,
  dehazeAdaptationOf,
  hazeLevel,
  openPhotoDehazeAdaptation,
  setOpenPhotoForDehaze,
  type HazeSource,
} from './dehazeAdaptation';
import { buildLutExport } from './lutExport';
import { DEFAULT_WB_MODEL } from './whiteBalance';
import { compileDevelop, defaultDevelopParams, type DevelopParams } from '../graph/developNode';
import { buildPlan, cpuEvalPlan, defaultGraphDoc, DEVELOP_KIND, type GraphDoc } from '../graph/graphDoc';

const WB_IDENTITY: [number, number, number] = [1, 1, 1];

/**
 * A synthetic scene in linear light: coloured blocks (each with one nearly
 * black channel, the dark-channel prior's assumption) under a bright band of
 * sky, then the haze model I = J·t + A·(1 − t) with transmission `t`.
 * `scale` renders the same scene at another resolution, `gain` another exposure.
 */
function scene(t: number, { scale = 1, gain = 1 } = {}): HazeSource {
  const width = 384 * scale;
  const height = 256 * scale;
  const data = new Float32Array(width * height * 4);
  const airlight = 0.8;
  const blocks = [
    [0.3, 0.06, 0.005],
    [0.05, 0.22, 0.008],
    [0.006, 0.08, 0.3],
    [0.2, 0.18, 0.007],
  ];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const block = blocks[(Math.floor(x / (48 * scale)) + Math.floor(y / (32 * scale))) % blocks.length]!;
      const j = y < height / 8 ? [0.8, 0.8, 0.8] : block;
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = gain * (j[c]! * t + airlight * (1 - t));
      data[o + 3] = 1;
    }
  }
  return { data, width, height };
}

function dehazeParams(dehaze: number): DevelopParams {
  const p = defaultDevelopParams();
  p.effects.dehaze = dehaze;
  return p;
}

function dehazeDoc(dehaze: number): GraphDoc {
  const doc = defaultGraphDoc();
  doc.nodes.find((n) => n.kind === DEVELOP_KIND)!.develop = dehazeParams(dehaze);
  return doc;
}

const clear = scene(1);
const hazy = scene(0.6);

describe('hazeLevel / dehazeAdaptationOf', () => {
  it('rises with the amount of haze in the photo, and the strength with it', () => {
    const levels = [1, 0.95, 0.85, 0.7, 0.5].map((t) => hazeLevel(scene(t))!);
    const factors = [1, 0.95, 0.85, 0.7, 0.5].map((t) => dehazeAdaptationOf(scene(t)));
    for (let i = 1; i < levels.length; i++) {
      expect(levels[i]!).toBeGreaterThan(levels[i - 1]!);
      expect(factors[i]!).toBeGreaterThan(factors[i - 1]!);
    }
  });

  it('stays inside its bounds for any haze level', () => {
    for (const h of [0, 1e-6, 0.01, 0.1, 0.5, 1]) {
      const f = dehazeAdaptationForHaze(h);
      expect(f).toBeGreaterThanOrEqual(DEHAZE_ADAPT_MIN);
      expect(f).toBeLessThan(DEHAZE_ADAPT_MAX);
    }
  });

  it("reproduces the strengths fitted to Lightroom's three calibration scenes (within 0.1)", () => {
    for (const [haze, target] of [[0.01, 0.6], [0.0176, 0.95], [0.0469, 1.5]] as const) {
      expect(Math.abs(dehazeAdaptationForHaze(haze) - target)).toBeLessThan(0.1);
    }
  });

  it('does not depend on exposure or on resolution (preview = full-size export)', () => {
    const base = dehazeAdaptationOf(scene(0.85));
    expect(dehazeAdaptationOf(scene(0.85, { gain: 0.25 }))).toBeCloseTo(base, 4);
    expect(dehazeAdaptationOf(scene(0.85, { scale: 4 }))).toBeCloseTo(base, 2);
  });

  it('has no opinion on a black or empty image', () => {
    expect(dehazeAdaptationOf({ data: new Float32Array(16), width: 2, height: 2 })).toBe(DEHAZE_NEUTRAL_ADAPTATION);
    expect(dehazeAdaptationOf({ data: new Float32Array(0), width: 0, height: 0 })).toBe(DEHAZE_NEUTRAL_ADAPTATION);
  });

  it('works on images smaller than its grid', () => {
    const f = dehazeAdaptationOf({ data: new Float32Array(3 * 2 * 4).fill(0.5), width: 3, height: 2 });
    expect(Number.isFinite(f)).toBe(true);
  });
});

describe('dehaze strength in the develop chain', () => {
  const fx = (dehaze: number, adaptation?: number) => {
    const { passes } = compileDevelop(dehazeParams(dehaze), WB_IDENTITY, 1, undefined, undefined, adaptation);
    return passes.map((p) => Array.from(new Float32Array(p.uniforms)));
  };

  it('dehaze 0 emits no pass, whatever the adaptation', () => {
    expect(fx(0, 2)).toEqual([]);
  });

  it('dehaze 0 beside an active vignette packs the same uniforms as without adaptation', () => {
    const p = defaultDevelopParams();
    p.effects.vignette = -40;
    const bytes = (a?: number) => new Uint8Array(compileDevelop(p, WB_IDENTITY, 1, undefined, undefined, a).passes[0]!.uniforms);
    expect(bytes(2.3)).toEqual(bytes());
  });

  it('scales both the black-point shift and the saturation lift; 1 is the calibrated strength', () => {
    const [one] = fx(50);
    const [two] = fx(50, 2);
    expect(one![0]).toBeCloseTo(0.07, 6);
    expect(two![0]).toBeCloseTo(2 * one![0]!, 6);
    expect(two![5]).toBeCloseTo(2 * one![5]!, 6);
  });

  it('stays finite at the strongest setting', () => {
    const { cpu } = compileDevelop(dehazeParams(100), WB_IDENTITY, 1, undefined, undefined, DEHAZE_ADAPT_MAX);
    for (const v of cpu!([1, 0.5, 0], 0, 0, 1, 1)) expect(v).toBeGreaterThanOrEqual(0);
    expect(cpu!([1, 1, 1], 0, 0, 1, 1)[0]).toBeCloseTo(1, 6);
  });
});

describe('buildPlan', () => {
  const eval1 = (photo: HazeSource, dehaze: number) => {
    const plan = buildPlan(dehazeDoc(dehaze), { dehazeAdaptation: () => dehazeAdaptationOf(photo) });
    return cpuEvalPlan(plan, [0.2, 0.2, 0.2], 0, 0, 1, 1)[0];
  };

  it('the same slider value moves the same tone more in the hazy photo, in both directions', () => {
    for (const amount of [50, -50]) {
      expect(Math.abs(eval1(hazy, amount) - 0.2)).toBeGreaterThan(1.3 * Math.abs(eval1(clear, amount) - 0.2));
    }
  });

  it('does not measure the photo while dehaze is 0', () => {
    let calls = 0;
    const ctx = { dehazeAdaptation: () => (calls++, 2) };
    expect(buildPlan(dehazeDoc(0), ctx).steps).toEqual([]);
    expect(calls).toBe(0);
    buildPlan(dehazeDoc(10), ctx);
    expect(calls).toBe(1);
  });

  it('a caller that describes no photo gets the calibrated strength', () => {
    setOpenPhotoForDehaze(hazy);
    const plan = buildPlan(dehazeDoc(50));
    const explicit = buildPlan(dehazeDoc(50), { dehazeAdaptation: () => DEHAZE_NEUTRAL_ADAPTATION });
    expect(cpuEvalPlan(plan, [0.2, 0.2, 0.2], 0, 0, 1, 1)).toEqual(cpuEvalPlan(explicit, [0.2, 0.2, 0.2], 0, 0, 1, 1));
  });

  it("a caller with the open photo's WB model gets the open photo's strength", () => {
    setOpenPhotoForDehaze(hazy);
    expect(openPhotoDehazeAdaptation()).toBe(dehazeAdaptationOf(hazy));
    const plan = buildPlan(dehazeDoc(50), { wb: DEFAULT_WB_MODEL });
    expect(cpuEvalPlan(plan, [0.2, 0.2, 0.2], 0, 0, 1, 1)[0]).toBe(eval1(hazy, 50));
  });
});

describe('LUT export', () => {
  /** Red channel of the .cube's grey-axis entry nearest encoded 0.5. */
  const midGrey = (text: string) => {
    const rows = text.split('\n').filter((l) => /^[-\d.]/.test(l.trim()));
    const n = Math.round(Math.cbrt(rows.length));
    const i = (n - 1) / 2;
    return Number(rows[i * (1 + n + n * n)]!.trim().split(/\s+/)[0]);
  };

  it('bakes dehaze in, at the strength the open photo renders with', () => {
    for (const photo of [clear, hazy]) {
      setOpenPhotoForDehaze(photo);
      const { cubeText, skipped } = buildLutExport(dehazeDoc(50), DEFAULT_WB_MODEL, undefined, 'x');
      const k = 0.07 * dehazeAdaptationOf(photo);
      expect(skipped).toEqual([]);
      expect(midGrey(cubeText)).toBeCloseTo((0.5 - k) / (1 - k), 4);
    }
  });
});
