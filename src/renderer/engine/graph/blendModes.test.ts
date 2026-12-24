/**
 * Unit tier for blend modes (docs/spec/features-next-2.md §E): known values
 * of every W3C formula on encoded inputs, the linear-light wrapper, the
 * plan/CPU-mirror wiring, persistence (normal omitted, unknown kept), the
 * look diff and LUT baking. GPU-vs-CPU parity is scripts/verify-blendmodes.mjs.
 */
import { describe, expect, it } from 'vitest';
import { BLEND_MODES, blendModeCode, blendModeEncoded, blendModeRgb } from './blendModes';
import { buildPlan, cpuEvalPlan, parseGraphDoc, serializeGraphDoc, type GraphDoc, type GraphNode } from './graphDoc';
import { BLEND_KIND } from './ops';
import { lumaCpu } from './wgslCommon';
import { srgbDecode, srgbEncode } from '../color/srgb';
import { diffLook } from '../look/diffLook';
import { buildLutExport } from '../color/lutExport';
import { DEFAULT_WB_MODEL } from '../color/whiteBalance';

type Rgb3 = [number, number, number];
const g = (v: number): Rgb3 => [v, v, v];
const code = (m: string) => blendModeCode(m);

describe('blendModeEncoded (W3C formulas, Cb = 0.25, Cs = 0.75)', () => {
  const cb = g(0.25);
  const cs = g(0.75);
  const cases: [string, number][] = [
    ['multiply', 0.1875],
    ['screen', 0.8125],
    ['overlay', 0.375], // HardLight(Cs, Cb): Cb <= 0.5 → Cs·2Cb
    ['soft-light', 0.375], // Cs > 0.5, Cb <= 0.25 → D = ((16Cb−12)Cb+4)Cb = 0.5
    ['hard-light', 0.625], // Cs > 0.5 → Screen(Cb, 2Cs−1)
    ['darken', 0.25],
    ['lighten', 0.75],
  ];
  for (const [mode, want] of cases) {
    it(mode, () => {
      for (const v of blendModeEncoded(cb, cs, code(mode))) expect(v).toBeCloseTo(want, 12);
    });
  }

  it('soft-light, Cs <= 0.5 branch: Cb − (1−2Cs)·Cb·(1−Cb)', () => {
    expect(blendModeEncoded(g(0.5), g(0.25), code('soft-light'))[0]).toBeCloseTo(0.375, 12);
  });
  it('soft-light, Cb > 0.25 uses D = sqrt(Cb)', () => {
    expect(blendModeEncoded(g(0.64), g(1), code('soft-light'))[0]).toBeCloseTo(0.8, 12);
  });
  it('overlay, Cb > 0.5 branch: Screen(Cs, 2Cb−1)', () => {
    // HardLight(0.25, 0.75) = Screen(0.25, 0.5) = 0.625
    expect(blendModeEncoded(g(0.75), g(0.25), code('overlay'))[0]).toBeCloseTo(0.625, 12);
  });

  it('color: hue/saturation of Cs, luminosity of Cb (SetLum + ClipColor high side)', () => {
    const r = blendModeEncoded(g(0.5), [1, 0, 0], code('color'));
    expect(lumaCpu(r[0], r[1], r[2])).toBeCloseTo(0.5, 9);
    expect(r[0]).toBeCloseTo(1, 9); // clipped exactly to 1
    expect(r[1]).toBeCloseTo(r[2], 12);
    // 0.5 + (0.2874 − 0.5)·0.5 / (1.2874 − 0.5)
    expect(r[1]).toBeCloseTo(0.5 + ((0.2874 - 0.5) * 0.5) / 0.7874, 9);
  });

  it('luminosity: luminosity of Cs onto Cb (ClipColor low side)', () => {
    const r = blendModeEncoded([1, 0, 0], g(0.05), code('luminosity'));
    expect(lumaCpu(r[0], r[1], r[2])).toBeCloseTo(0.05, 9);
    expect(Math.min(...r)).toBeGreaterThanOrEqual(-1e-12);
    expect(r[1]).toBeCloseTo(0, 9);
  });

  it('luminosity of a gray source onto a gray backdrop is that gray', () => {
    const r = blendModeEncoded(g(0.3), g(0.7), code('luminosity'));
    for (const v of r) expect(v).toBeCloseTo(0.7, 12);
  });
});

describe('blendModeRgb (linear wrapper)', () => {
  it('encodes, blends and decodes', () => {
    const a = g(srgbDecode(0.25));
    const b = g(srgbDecode(0.75));
    expect(blendModeRgb(a, b, code('multiply'))[0]).toBeCloseTo(srgbDecode(0.1875), 12);
  });
  it('clamps both inputs to 0..1 before encoding', () => {
    const r = blendModeRgb(g(3), g(-1), code('screen'));
    expect(r[0]).toBeCloseTo(1, 12); // screen(1, 0) = 1
    const s = blendModeRgb(g(0.5), g(2), code('multiply'));
    expect(s[0]).toBeCloseTo(srgbDecode(srgbEncode(0.5)), 12);
  });
});

describe('blendModeCode', () => {
  it('normal, absent and unknown strings are 0', () => {
    expect(blendModeCode(undefined)).toBe(0);
    expect(blendModeCode('normal')).toBe(0);
    expect(blendModeCode('vivid-light')).toBe(0);
  });
  it('codes follow BLEND_MODES order', () => {
    BLEND_MODES.forEach((m, i) => expect(blendModeCode(m)).toBe(i));
    expect(BLEND_MODES).toHaveLength(10);
  });
});

// --- plan + CPU mirror --------------------------------------------------------

/** in → exposure(+1 EV) → blend.b, in → blend.a, blend → out. */
function blendDoc(amount: number, blendMode?: string): GraphDoc {
  const blend: GraphNode = {
    id: 'blend-1',
    kind: BLEND_KIND,
    position: { x: 0, y: 0 },
    params: { amount },
    ...(blendMode !== undefined ? { blendMode } : {}),
  };
  return {
    version: 1,
    nodes: [
      { id: 'in', kind: 'input', position: { x: 0, y: 0 } },
      { id: 'exp', kind: 'exposure', position: { x: 0, y: 0 }, params: { ev: 1 } },
      blend,
      { id: 'out', kind: 'output', position: { x: 0, y: 0 } },
    ],
    edges: [
      { id: 'e0', source: 'in', target: 'exp' },
      { id: 'e1', source: 'in', target: 'blend-1', targetHandle: 'a' },
      { id: 'e2', source: 'exp', target: 'blend-1', targetHandle: 'b' },
      { id: 'e3', source: 'blend-1', target: 'out' },
    ],
  };
}

const evalDoc = (doc: GraphDoc, px: Rgb3): Rgb3 => cpuEvalPlan(buildPlan(doc), px, 0, 0, 1, 1) as Rgb3;

describe('blend modes in the plan', () => {
  it('normal / absent / unknown keep the same uniform as before (y = 0)', () => {
    for (const m of [undefined, 'normal', 'vivid-light']) {
      const step = buildPlan(blendDoc(0.6, m)).steps.find((s) => s.type === 'blend')!;
      expect(step.type === 'blend' && step.uniform).toEqual([0.6, 0, 0, 0]);
    }
  });

  it('unknown mode renders exactly like normal', () => {
    const px: Rgb3 = [0.2, 0.4, 0.1];
    expect(evalDoc(blendDoc(0.6, 'vivid-light'), px)).toEqual(evalDoc(blendDoc(0.6), px));
  });

  it('amount 0 is a for every mode (no step emitted)', () => {
    const px: Rgb3 = [1.7, 0.4, 0.1];
    for (const m of BLEND_MODES) {
      const doc = blendDoc(0, m);
      expect(buildPlan(doc).steps.some((s) => s.type === 'blend')).toBe(false);
      expect(evalDoc(doc, px)).toEqual(px);
    }
  });

  it('every non-normal mode mixes a toward the blend result by the amount', () => {
    const px: Rgb3 = [0.2, 0.4, 0.1];
    const b: Rgb3 = [0.4, 0.8, 0.2]; // +1 EV
    for (const m of BLEND_MODES.slice(1)) {
      const r = blendModeRgb(px, b, code(m));
      const out = evalDoc(blendDoc(0.6, m), px);
      for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo(px[c]! + (r[c]! - px[c]!) * 0.6, 12);
    }
  });

  it("a's values above 1 are lost only in proportion to the amount", () => {
    const px: Rgb3 = [4, 4, 4]; // b = 8, both clamp to 1 → multiply(1, 1) = 1
    const out = evalDoc(blendDoc(0.25, 'multiply'), px);
    expect(out[0]).toBeCloseTo(4 + (1 - 4) * 0.25, 12);
  });
});

// --- persistence ------------------------------------------------------------

describe('blendMode persistence', () => {
  const roundTrip = (doc: GraphDoc) => parseGraphDoc(serializeGraphDoc(doc, null, null));
  const blendOf = (doc: GraphDoc) => doc.nodes.find((n) => n.id === 'blend-1')!;

  it('normal is not written; a doc without the field stays without it', () => {
    expect(serializeGraphDoc(blendDoc(0.5, 'normal'), null, null)).not.toContain('blendMode');
    expect(serializeGraphDoc(blendDoc(0.5), null, null)).not.toContain('blendMode');
    expect(blendOf(roundTrip(blendDoc(0.5, 'normal')).graph).blendMode).toBeUndefined();
  });

  it('a known mode round-trips', () => {
    const text = serializeGraphDoc(blendDoc(0.5, 'soft-light'), null, null);
    expect(text).toContain('"blendMode": "soft-light"');
    expect(blendOf(parseGraphDoc(text).graph).blendMode).toBe('soft-light');
  });

  it('an unknown mode string is kept on save', () => {
    const once = roundTrip(blendDoc(0.5, 'vivid-light'));
    expect(blendOf(once.graph).blendMode).toBe('vivid-light');
    expect(serializeGraphDoc(once.graph, null, null)).toContain('"blendMode": "vivid-light"');
  });

  it('an empty string is not written', () => {
    expect(serializeGraphDoc(blendDoc(0.5, ''), null, null)).not.toContain('blendMode');
  });

  it('a non-string value renders as normal and is kept verbatim on save', () => {
    const text = serializeGraphDoc(blendDoc(0.5), null, null).replace('"type": "blend",', '"type": "blend", "blendMode": 3,');
    const parsed = parseGraphDoc(text).graph;
    expect(blendOf(parsed).blendMode).toBe(3);
    const step = buildPlan(parsed).steps.find((s) => s.type === 'blend')!;
    expect(step.type === 'blend' && step.uniform).toEqual([0.5, 0, 0, 0]);
    expect(serializeGraphDoc(parsed, null, null)).toContain('"blendMode": 3');
  });

  it('blendMode on a non-blend node is ignored for rendering and kept verbatim on save', () => {
    const doc = blendDoc(0.5);
    const before = buildPlan(doc);
    const text = serializeGraphDoc(doc, null, null).replace('"type": "exposure",', '"type": "exposure", "blendMode": "multiply",');
    const parsed = parseGraphDoc(text).graph;
    expect(parsed.nodes.find((n) => n.id === 'exp')!.blendMode).toBe('multiply');
    const step = buildPlan(parsed).steps.find((s) => s.type === 'blend')!;
    expect(step.type === 'blend' && step.uniform).toEqual([0.5, 0, 0, 0]);
    expect(buildPlan(parsed).steps.length).toBe(before.steps.length);
    expect(serializeGraphDoc(parsed, null, null)).toContain('"blendMode": "multiply"');
  });
});

describe('blendMode in the look diff', () => {
  it('reports a mode change', () => {
    const a = { graph: blendDoc(0.5), rating: 0 };
    const b = { graph: blendDoc(0.5, 'multiply'), rating: 0 };
    expect(diffLook(a, b)).toEqual(['blend-1: blendMode "normal" → "multiply"']);
    expect(diffLook(a, { graph: blendDoc(0.5, 'normal'), rating: 0 })).toEqual([]);
  });
});

describe('LUT export bakes the blend mode of an unmasked blend', () => {
  it('multiply and normal produce different cubes, nothing skipped', () => {
    const normal = buildLutExport(blendDoc(1), DEFAULT_WB_MODEL, undefined, 't');
    const multiply = buildLutExport(blendDoc(1, 'multiply'), DEFAULT_WB_MODEL, undefined, 't');
    expect(multiply.skipped).toEqual([]);
    expect(multiply.cubeText).not.toBe(normal.cubeText);
  });
});
