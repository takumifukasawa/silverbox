/**
 * Masks and spots under perspective (docs/spec/perspective.md items 8–10,
 * docs/brief-bank/perspective.md "マスクとスポット"). Every expected value is
 * computed HERE, in double precision, straight from the brief's formulas —
 * not by calling perspective.ts / anchorSpace.ts — and compared against:
 *  - the plan's CPU mirror (cpuMaskShape's perspective path), and
 *  - a line-by-line emulation of the `-persp` WGSL bodies run on the packed
 *    f32 uniforms, which pins the uniform layout (column-major mat3x3f,
 *    anchor-px shape fields) the shaders read.
 */
import { describe, expect, it } from 'vitest';
import {
  buildPlan,
  computeOutputDims,
  defaultGeometryParams,
  orientedDims,
  type GeometryParams,
  type GraphDoc,
} from './graphDoc';
import { anchorToOutput, outputToAnchor } from './anchorSpace';
import { cpuMaskShape, MASK_KIND, packMaskUniform, type MaskShape } from './maskNode';
import { SPOTS_KIND, type Spot } from './spotsNode';
import type { Mat3 } from './perspective';

const SRC = { width: 600, height: 400 };
/** κ from the brief (k = −(κ/R)·(horizontal, vertical)/100). */
const KAPPA = 0.5;

// --- independent reference (brief formulas, double precision) ---------------

interface Ref {
  W: number;
  H: number;
  kx: number;
  ky: number;
  c: number;
  s: number;
  crop: { x: number; y: number; w: number; h: number };
}

function refOf(g: GeometryParams): Ref {
  const { width: W, height: H } = orientedDims(SRC.width, SRC.height, g.orientation);
  const R = Math.sqrt(W * W + H * H) / 2;
  const a = (g.angle * Math.PI) / 180;
  return {
    W,
    H,
    kx: (-(KAPPA / R) * g.perspective.horizontal) / 100,
    ky: (-(KAPPA / R) * g.perspective.vertical) / 100,
    c: Math.cos(a),
    s: Math.sin(a),
    crop: g.crop,
  };
}

/** Output uv → anchor px: v = S·uv + t, d = 1 − k·v, anchor = O + rot(v/d, −a). Null when d ≤ 0. */
function refUvToAnchor(r: Ref, u: number, v: number): [number, number] | null {
  const vx = r.crop.x * r.W + u * r.crop.w * r.W - r.W / 2;
  const vy = r.crop.y * r.H + v * r.crop.h * r.H - r.H / 2;
  const d = 1 - r.kx * vx - r.ky * vy;
  if (d <= 0) return null;
  const ux = vx / d;
  const uy = vy / d;
  // rot(x, y, −a) = (x·c − y·s, x·s + y·c)
  return [r.W / 2 + ux * r.c - uy * r.s, r.H / 2 + ux * r.s + uy * r.c];
}

/** Anchor px → output uv: r = rot(q − O, +a), w = 1 + k·r, p = O + r/w, uv = (p − crop origin)/crop size. */
function refAnchorToUv(r: Ref, qx: number, qy: number): [number, number] | null {
  const ux = qx - r.W / 2;
  const uy = qy - r.H / 2;
  const rx = ux * r.c + uy * r.s;
  const ry = -ux * r.s + uy * r.c;
  const w = 1 + r.kx * rx + r.ky * ry;
  if (w <= 0) return null;
  const px = r.W / 2 + rx / w;
  const py = r.H / 2 + ry / w;
  return [(px - r.crop.x * r.W) / (r.crop.w * r.W), (py - r.crop.y * r.H) / (r.crop.h * r.H)];
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}

function radialFalloff(dist: number, radius: number, feather: number): number {
  const e0 = radius * (1 - feather);
  const e1 = Math.max(radius, e0 + 0.0001);
  return 1 - smoothstep(e0, e1, dist);
}

/** Stored shape evaluated at anchor px (ax, ay), in the oriented W×H frame. */
function refShapeWeight(r: Ref, shape: MaskShape, ax: number, ay: number): number {
  let v: number;
  if (shape.type === 'radial') {
    v = radialFalloff(Math.hypot(ax - shape.cx * r.W, ay - shape.cy * r.H), shape.radius * Math.max(r.W, r.H), shape.feather);
  } else if (shape.type === 'linear') {
    const x0 = shape.x0 * r.W;
    const y0 = shape.y0 * r.H;
    const dx = shape.x1 * r.W - x0;
    const dy = shape.y1 * r.H - y0;
    const t = ((ax - x0) * dx + (ay - y0) * dy) / Math.max(dx * dx + dy * dy, 0.0001);
    const b0 = 0.5 - shape.feather * 0.5;
    v = 1 - smoothstep(b0, Math.max(b0 + 0.0001, 0.5 + shape.feather * 0.5), t);
  } else {
    throw new Error('colorKey has no geometry');
  }
  return shape.invert ? 1 - v : v;
}

// --- WGSL emulation on the packed uniforms -----------------------------------

/** WGSL `m * vec3f(x, y, z)` for a mat3x3f stored as 3 padded columns starting at `o`. */
function mulCols(f: Float32Array, o: number, x: number, y: number, z: number): [number, number, number] {
  return [
    f[o]! * x + f[o + 4]! * y + f[o + 8]! * z,
    f[o + 1]! * x + f[o + 5]! * y + f[o + 9]! * z,
    f[o + 2]! * x + f[o + 6]! * y + f[o + 10]! * z,
  ];
}

const W_MIN = 1e-4;

/** MASK_PERSP_WGSL's body on the packed uniform, pixel (x, y) of a w×h frame. */
function emulateMaskPersp(f: Float32Array, x: number, y: number, w: number, h: number): number {
  const [hx, hy, hz] = mulCols(f, 0, (x + 0.5) / w, (y + 0.5) / h, 1);
  if (!(hz > W_MIN)) return 0;
  const ax = hx / hz;
  const ay = hy / hz;
  let v: number;
  if (f[12]! < 0.5) {
    v = radialFalloff(Math.hypot(ax - f[16]!, ay - f[17]!), f[18]!, f[14]!);
  } else {
    const dx = f[18]! - f[16]!;
    const dy = f[19]! - f[17]!;
    const t = ((ax - f[16]!) * dx + (ay - f[17]!) * dy) / Math.max(dx * dx + dy * dy, 0.0001);
    const b0 = 0.5 - f[14]! * 0.5;
    v = 1 - smoothstep(b0, Math.max(b0 + 0.0001, 0.5 + f[14]! * 0.5), t);
  }
  return f[13]! > 0.5 ? 1 - v : v;
}

/** SPOTS_PERSP_WGSL for ONE spot slot: weight and the continuous source position (px), or null source when not read. */
function emulateSpotPersp(
  f: Float32Array,
  slot: number,
  x: number,
  y: number,
  w: number,
  h: number
): { t: number; src: [number, number] | null } {
  const [hx, hy, hz] = mulCols(f, 0, (x + 0.5) / w, (y + 0.5) / h, 1);
  if (!(hz > W_MIN)) return { t: 0, src: null };
  const ax = hx / hz;
  const ay = hy / hz;
  const b = 28 + slot * 8;
  const t = radialFalloff(Math.hypot(ax - f[b]!, ay - f[b + 1]!), f[b + 4]!, f[b + 5]!);
  if (!(t > 0)) return { t, src: null };
  const [gx, gy, gz] = mulCols(f, 12, ax + f[b + 2]!, ay + f[b + 3]!, 1);
  if (!(gz > W_MIN)) return { t, src: null };
  return { t, src: [(gx / gz) * w, (gy / gz) * h] };
}

// --- fixtures -----------------------------------------------------------------

function geom(p: Partial<GeometryParams> & { v?: number; hz?: number }): GeometryParams {
  const base = defaultGeometryParams();
  return {
    crop: p.crop ?? base.crop,
    angle: p.angle ?? 0,
    orientation: p.orientation ?? base.orientation,
    perspective: { vertical: p.v ?? 0, horizontal: p.hz ?? 0 },
  };
}

const CASES: [string, GeometryParams][] = [
  ['vertical', geom({ v: 40 })],
  ['horizontal', geom({ hz: -60 })],
  ['both', geom({ v: 30, hz: 50 })],
  ['both + angle', geom({ v: -45, hz: 20, angle: 7 })],
  ['both + angle + crop', geom({ v: 55, hz: -35, angle: -5, crop: { x: 0.1, y: 0.05, w: 0.75, h: 0.8 } })],
  [
    '90° turn + angle + crop',
    geom({ v: 35, hz: -25, angle: -4, crop: { x: 0.12, y: 0.08, w: 0.7, h: 0.75 }, orientation: { quarterTurns: 1, flipH: false } }),
  ],
  ['flip', geom({ v: -30, hz: 40, crop: { x: 0.05, y: 0.1, w: 0.8, h: 0.7 }, orientation: { quarterTurns: 0, flipH: true } })],
  ['extremes', geom({ v: 100, hz: -100, angle: 45, crop: { x: 0.4, y: 0.42, w: 0.2, h: 0.16 } })],
];

function docWith(g: GeometryParams, node: GraphDoc['nodes'][number]): GraphDoc {
  return {
    version: 1,
    nodes: [{ id: 'in', kind: 'input', position: { x: 0, y: 0 }, geometry: g }, node, { id: 'out', kind: 'output', position: { x: 200, y: 0 } }],
    edges: [
      { id: 'e0', source: 'in', target: node.id },
      { id: 'e1', source: node.id, target: 'out' },
    ],
  };
}

function maskDoc(g: GeometryParams, shape: MaskShape): GraphDoc {
  return docWith(g, { id: 'm', kind: MASK_KIND, position: { x: 100, y: 0 }, mask: { shapes: [shape] } });
}

function spotsDoc(g: GeometryParams, spots: Spot[]): GraphDoc {
  return docWith(g, { id: 's', kind: SPOTS_KIND, position: { x: 100, y: 0 }, spots: { spots } });
}

const RADIAL: MaskShape = { type: 'radial', mode: 'add', cx: 0.55, cy: 0.45, radius: 0.22, feather: 0.6, invert: false };
const LINEAR: MaskShape = { type: 'linear', mode: 'add', x0: 0.3, y0: 0.2, x1: 0.7, y1: 0.8, feather: 0.4, invert: true };

function maskStep(doc: GraphDoc, dims = true) {
  const plan = buildPlan(doc, dims ? { srcWidth: SRC.width, srcHeight: SRC.height } : undefined);
  const step = plan.steps.find((s) => s.nodeId === 'm');
  if (!step || step.type !== 'passes') throw new Error('no mask step');
  return step;
}

function spotsStep(doc: GraphDoc, dims = true) {
  const plan = buildPlan(doc, dims ? { srcWidth: SRC.width, srcHeight: SRC.height } : undefined);
  const step = plan.steps.find((s) => s.nodeId === 's');
  if (!step || step.type !== 'passes') throw new Error('no spots step');
  return step;
}

/** A coarse pixel grid over a frame plus its four corners. */
function gridPixels(w: number, h: number, n = 23): [number, number][] {
  const out: [number, number][] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) out.push([Math.round((i / n) * (w - 1)), Math.round((j / n) * (h - 1))]);
  return out;
}

// --- masks ---------------------------------------------------------------------

describe('masks under perspective', () => {
  for (const [name, g] of CASES) {
    for (const shape of [RADIAL, LINEAR]) {
      it(`${shape.type}: ${name} — CPU mirror and packed uniform match the independent evaluation`, () => {
        const doc = maskDoc(g, shape);
        const step = maskStep(doc);
        expect(step.passes).toHaveLength(1);
        expect(step.passes[0]!.shaderId).toBe('mask/analytic-persp');
        const f = new Float32Array(step.passes[0]!.uniforms);
        expect(f.length).toBe(20);
        const r = refOf(g);
        // any frame size works (scale-invariant); use the output dims at a preview-ish scale
        const out = computeOutputDims(SRC.width, SRC.height, doc);
        for (const [w, h] of [
          [out.width, out.height],
          [Math.round(out.width / 3), Math.round(out.height / 3)],
        ] as const) {
          for (const [x, y] of gridPixels(w, h)) {
            const a = refUvToAnchor(r, (x + 0.5) / w, (y + 0.5) / h);
            expect(a).not.toBeNull();
            const expected = refShapeWeight(r, shape, a![0], a![1]);
            const cpu = step.cpu!([0.3, 0.3, 0.3], x, y, w, h);
            expect(cpu[0]).toBeCloseTo(expected, 9);
            expect(cpu[1]).toBe(cpu[0]);
            expect(Math.abs(emulateMaskPersp(f, x, y, w, h) - expected)).toBeLessThan(0.5 / 255);
          }
        }
      });
    }
  }

  it('the mask weight follows the photo: the stored centre is the point of weight 1', () => {
    const g = CASES[4]![1];
    const shape: MaskShape = { ...RADIAL, feather: 0.05 };
    const step = maskStep(maskDoc(g, shape));
    const r = refOf(g);
    // forward-map the stored centre to the output frame, then sample the pixel there
    const uv = refAnchorToUv(r, shape.cx * r.W, shape.cy * r.H)!;
    const w = 1000;
    const h = 1000;
    const v = step.cpu!([0, 0, 0], Math.floor(uv[0] * w), Math.floor(uv[1] * h), w, h);
    expect(v[0]).toBeCloseTo(1, 6);
  });

  it('zero perspective keeps mask/analytic with the converted uniform', () => {
    const g = geom({ angle: 5, crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } });
    const step = maskStep(maskDoc(g, RADIAL));
    expect(step.passes[0]!.shaderId).toBe('mask/analytic');
    expect(new Float32Array(step.passes[0]!.uniforms).length).toBe(12);
  });

  it('without source dims keeps mask/analytic and does not convert', () => {
    const g = CASES[4]![1];
    const step = maskStep(maskDoc(g, RADIAL), false);
    expect(step.passes[0]!.shaderId).toBe('mask/analytic');
    expect(Array.from(new Float32Array(step.passes[0]!.uniforms))).toEqual(Array.from(packMaskUniform(RADIAL)));
  });

  it('colorKey keeps mask/analytic under perspective (no geometry)', () => {
    const key: MaskShape = { type: 'colorKey', mode: 'add', hue: 30, hueRange: 40, sat: 0.5, satRange: 0.5, lum: 0.5, lumRange: 0.5, softness: 0.5, invert: false };
    const step = maskStep(maskDoc(CASES[2]![1], key));
    expect(step.passes[0]!.shaderId).toBe('mask/analytic');
    expect(Array.from(new Float32Array(step.passes[0]!.uniforms))).toEqual(Array.from(packMaskUniform(key)));
  });

  it('never yields NaN, for any slider/angle/crop combination', () => {
    const values = [-100, -63, 0, 41, 100];
    const crops = [
      { x: 0, y: 0, w: 1, h: 1 },
      { x: 0, y: 0, w: 0.05, h: 0.05 },
      { x: 0.95, y: 0.95, w: 0.05, h: 0.05 },
      { x: 0, y: 0.6, w: 1, h: 0.4 },
    ];
    for (const v of values)
      for (const hz of values) {
        if (v === 0 && hz === 0) continue;
        for (const angle of [-45, 0, 45])
          for (const crop of crops)
            for (const shape of [RADIAL, LINEAR, { ...RADIAL, radius: 0, feather: 0 }, { ...LINEAR, x1: LINEAR.x0, y1: LINEAR.y0 }] as MaskShape[]) {
              const step = maskStep(maskDoc(geom({ v, hz, angle, crop }), shape));
              const f = new Float32Array(step.passes[0]!.uniforms);
              for (const [x, y] of gridPixels(64, 48, 4)) {
                const c = step.cpu!([0, 0, 0], x, y, 64, 48)[0];
                const e = emulateMaskPersp(f, x, y, 64, 48);
                expect(Number.isFinite(c) && c >= 0 && c <= 1).toBe(true);
                expect(Number.isFinite(e) && e >= 0 && e <= 1).toBe(true);
              }
            }
      }
  });

  it('a pixel behind the horizon has weight 0, inverted or not', () => {
    // Z = −1 everywhere: no real geometry produces it inside the frame, but the guard must hold.
    const behind: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, -1];
    for (const shape of [RADIAL, { ...RADIAL, invert: true }, LINEAR, { ...LINEAR, invert: false }] as MaskShape[]) {
      expect(cpuMaskShape(shape, [1, 1, 1], 3, 4, 10, 10, { uvToAnchor: behind, W: 10, H: 10 })).toEqual([0, 0, 0]);
    }
  });
});

// --- spots ---------------------------------------------------------------------

const SPOTS: Spot[] = [
  { dx: 0.4, dy: 0.45, sx: 0.62, sy: 0.38, radius: 0.08, feather: 0.3 },
  { dx: 0.55, dy: 0.6, sx: 0.47, sy: 0.7, radius: 0.05, feather: 0.6 },
];

describe('spots under perspective', () => {
  for (const [name, g] of CASES) {
    it(`${name} — weights and clone-source positions match the independent evaluation`, () => {
      const doc = spotsDoc(g, SPOTS);
      const step = spotsStep(doc);
      expect(step.passes[0]!.shaderId).toBe('spots/clone-persp');
      expect(step.cpu).toBeNull();
      const f = new Float32Array(step.passes[0]!.uniforms);
      expect(f.length).toBe(28 + 32 * 8);
      expect(f[24]).toBe(SPOTS.length);
      const r = refOf(g);
      const out = computeOutputDims(SRC.width, SRC.height, doc);
      const w = out.width;
      const h = out.height;
      let inside = 0;
      for (const [x, y] of gridPixels(w, h, 59)) {
        const a = refUvToAnchor(r, (x + 0.5) / w, (y + 0.5) / h)!;
        SPOTS.forEach((s, i) => {
          const t = radialFalloff(Math.hypot(a[0] - s.dx * r.W, a[1] - s.dy * r.H), s.radius * Math.max(r.W, r.H), s.feather);
          const got = emulateSpotPersp(f, i, x, y, w, h);
          expect(Math.abs(got.t - t)).toBeLessThan(1e-4);
          if (t > 1e-3) {
            inside++;
            // the clone source is anchor + (src − dst), forward-mapped to the output frame
            const uv = refAnchorToUv(r, a[0] + (s.sx - s.dx) * r.W, a[1] + (s.sy - s.dy) * r.H)!;
            expect(got.src).not.toBeNull();
            expect(Math.abs(got.src![0] - uv[0] * w)).toBeLessThan(0.01);
            expect(Math.abs(got.src![1] - uv[1] * h)).toBeLessThan(0.01);
          }
          if (t === 0) expect(got.src).toBeNull(); // weight 0 ⇒ no read
        });
      }
      if (name !== 'extremes') expect(inside).toBeGreaterThan(0);
    });
  }

  it('the clone of the dst centre is the src centre itself', () => {
    const g = CASES[5]![1];
    const r = refOf(g);
    const f = new Float32Array(spotsStep(spotsDoc(g, SPOTS)).passes[0]!.uniforms);
    const s = SPOTS[0]!;
    const w = 2000;
    const h = 2000;
    const uvDst = refAnchorToUv(r, s.dx * r.W, s.dy * r.H)!;
    const uvSrc = refAnchorToUv(r, s.sx * r.W, s.sy * r.H)!;
    const got = emulateSpotPersp(f, 0, Math.floor(uvDst[0] * w), Math.floor(uvDst[1] * h), w, h);
    // one output pixel ≈ a pixel's worth of anchor offset, so the source lands within ~1 px of the src centre
    expect(Math.abs(got.src![0] - uvSrc[0] * w)).toBeLessThan(1.5);
    expect(Math.abs(got.src![1] - uvSrc[1] * h)).toBeLessThan(1.5);
  });

  it('zero perspective and missing source dims keep spots/clone', () => {
    const z = spotsStep(spotsDoc(geom({ angle: 3 }), SPOTS));
    expect(z.passes[0]!.shaderId).toBe('spots/clone');
    const noDims = spotsStep(spotsDoc(CASES[2]![1], SPOTS), false);
    expect(noDims.passes[0]!.shaderId).toBe('spots/clone');
  });

  it('never yields NaN', () => {
    for (const v of [-100, 0, 100])
      for (const hz of [-100, 37, 100]) {
        if (v === 0 && hz === 0) continue;
        for (const crop of [
          { x: 0, y: 0, w: 1, h: 1 },
          { x: 0.95, y: 0, w: 0.05, h: 0.05 },
        ]) {
          const far: Spot[] = [{ dx: 0.5, dy: 0.5, sx: -3, sy: 4, radius: 4, feather: 0 }];
          const f = new Float32Array(spotsStep(spotsDoc(geom({ v, hz, angle: 45, crop }), far)).passes[0]!.uniforms);
          for (const [x, y] of gridPixels(32, 32, 4)) {
            const got = emulateSpotPersp(f, 0, x, y, 32, 32);
            expect(Number.isFinite(got.t)).toBe(true);
            if (got.src) expect(Number.isFinite(got.src[0]) && Number.isFinite(got.src[1])).toBe(true);
          }
        }
      }
  });
});

// --- anchorSpace point maps ----------------------------------------------------

describe('anchorSpace point maps under perspective', () => {
  for (const [name, g] of CASES) {
    it(`${name} — anchorToOutput / outputToAnchor match the brief's maps and invert each other`, () => {
      const r = refOf(g);
      for (const [u, v] of [
        [0.5, 0.5],
        [0.1, 0.2],
        [0.9, 0.75],
        [0.3, 0.95],
      ] as const) {
        const a = outputToAnchor(u, v, g, r.W, r.H);
        const ref = refUvToAnchor(r, u, v)!;
        expect(a.x * r.W).toBeCloseTo(ref[0], 6);
        expect(a.y * r.H).toBeCloseTo(ref[1], 6);
        const back = anchorToOutput(a.x, a.y, g, r.W, r.H);
        expect(back.x).toBeCloseTo(u, 9);
        expect(back.y).toBeCloseTo(v, 9);
        const fwd = refAnchorToUv(r, ref[0], ref[1])!;
        expect(back.x).toBeCloseTo(fwd[0], 9);
        expect(back.y).toBeCloseTo(fwd[1], 9);
      }
    });
  }

  it('stays finite for a point behind the horizon', () => {
    const g = geom({ v: 100, hz: 100 });
    const p = anchorToOutput(-5, -5, g, 600, 400);
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    const q = outputToAnchor(-20, -20, g, 600, 400);
    expect(Number.isFinite(q.x) && Number.isFinite(q.y)).toBe(true);
  });
});
