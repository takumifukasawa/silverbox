/**
 * Unit tier for anchorSpace.ts's outlines and handles under perspective
 * (docs/spec/perspective.md item 11). The expected curves are computed here in
 * double precision from the brief's formulas (docs/brief-bank/perspective.md),
 * not through the module under test.
 */
import { describe, expect, it } from 'vitest';
import {
  anchorInReach,
  anchorPointBeside,
  anchorRadiusThrough,
  circleOutline,
  hasPerspective,
  linearOutline,
  outputPointerToAnchor,
  outputToAnchor,
  type NormPoint,
} from './anchorSpace';
import type { GeometryParams } from './graphDoc';

const OW = 1500;
const OH = 1000;
const FULL = { x: 0, y: 0, w: 1, h: 1 };

function geom(v: number, h: number, angle = 0, crop = FULL): GeometryParams {
  return { crop, angle, orientation: { quarterTurns: 0, flipH: false }, perspective: { vertical: v, horizontal: h } };
}

const CASES: [string, GeometryParams][] = [
  ['vertical', geom(-80, 0)],
  ['horizontal', geom(0, 70)],
  ['both with an angle', geom(60, -50, 9)],
  ['both with an angle and a crop', geom(-70, 60, -7, { x: 0.3, y: 0.25, w: 0.4, h: 0.45 })],
];

const canvasOf = (g: GeometryParams) => ({ width: g.crop.w * OW, height: g.crop.h * OH });

/** k and the rotation of the brief. */
function ref(g: GeometryParams) {
  const f = -0.5 / (Math.hypot(OW, OH) / 2) / 100;
  const a = (g.angle * Math.PI) / 180;
  return { kx: f * g.perspective.horizontal, ky: f * g.perspective.vertical, c: Math.cos(a), s: Math.sin(a) };
}
function refForward(g: GeometryParams, qx: number, qy: number): NormPoint & { w: number } {
  const { kx, ky, c, s } = ref(g);
  const rx = (qx - OW / 2) * c + (qy - OH / 2) * s;
  const ry = -(qx - OW / 2) * s + (qy - OH / 2) * c;
  const w = 1 + kx * rx + ky * ry;
  return { x: OW / 2 + rx / w - g.crop.x * OW, y: OH / 2 + ry / w - g.crop.y * OH, w };
}
/** Canvas px → anchor px. */
function refInverse(g: GeometryParams, p: NormPoint): NormPoint {
  const { kx, ky, c, s } = ref(g);
  const vx = p.x + g.crop.x * OW - OW / 2;
  const vy = p.y + g.crop.y * OH - OH / 2;
  const d = 1 - kx * vx - ky * vy;
  return { x: OW / 2 + (vx * c - vy * s) / d, y: OH / 2 + (vx * s + vy * c) / d };
}
function distToRuns(p: NormPoint, runs: NormPoint[][]): number {
  let best = Infinity;
  for (const run of runs) {
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1]!;
      const b = run[i]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
    }
  }
  return best;
}
const inside = (p: NormPoint, c: { width: number; height: number }) => p.x >= 0 && p.y >= 0 && p.x <= c.width && p.y <= c.height;
/** Convex polygon test, either winding. */
function inPolygon(p: NormPoint, poly: NormPoint[]): boolean {
  let pos = false;
  let neg = false;
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    const z = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (z > 1e-6) pos = true;
    if (z < -1e-6) neg = true;
  });
  return poly.length > 2 && !(pos && neg);
}

/** Every reference point of the circle on the canvas is on the outline, and the area agrees with the disc everywhere on a grid. */
function checkCircle(g: GeometryParams, cx: number, cy: number, radius: number, zoom = 1): number {
  const canvas = canvasOf(g);
  const { lines, area } = circleOutline(cx, cy, radius, g, OW, OH, canvas, zoom);
  const r = radius * OW;
  let seen = 0;
  let worst = 0;
  const n = 20000;
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    const p = refForward(g, cx * OW + r * Math.cos(t), cy * OH + r * Math.sin(t));
    if (p.w <= 1e-3 || !inside(p, canvas)) continue;
    seen++;
    worst = Math.max(worst, distToRuns(p, lines));
  }
  expect(worst).toBeLessThan(0.15 / zoom);
  for (const run of lines) for (const p of run) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  for (let j = 0; j <= 20; j++) {
    for (let i = 0; i <= 30; i++) {
      const p = { x: (canvas.width * i) / 30, y: (canvas.height * j) / 20 };
      const a = refInverse(g, p);
      const off = Math.hypot(a.x - cx * OW, a.y - cy * OH) - r;
      if (Math.abs(off) > 1) expect(inPolygon(p, area)).toBe(off < 0);
    }
  }
  return seen;
}

describe('circleOutline', () => {
  for (const [name, g] of CASES) {
    it(`${name}: is the mapped circle, for centres across the frame`, () => {
      for (const [cx, cy, r] of [
        [0.5, 0.5, 0.08],
        [0.4, 0.4, 0.2],
        [0.62, 0.6, 0.03],
      ] as const) {
        expect(checkCircle(g, cx, cy, r)).toBeGreaterThan(100);
      }
      checkCircle(g, 0.1, 0.15, 0.3, 8);
    });
  }

  it('cuts a circle that reaches behind the horizon: finite, near the canvas, right where it is visible', () => {
    // at V +100 the horizon is R / κ ≈ 1803 px below the centre
    const g = geom(100, 0);
    const seen = [
      [0.5, 0.9, 1.2],
      [0.5, 2.0, 0.9],
      [0.2, 1.5, 1.0],
      [0.9, 2.6, 1.6],
    ].map(([cx, cy, r]) => checkCircle(g, cx!, cy!, r!));
    expect(Math.max(...seen)).toBeGreaterThan(100);
    const { lines } = circleOutline(0.5, 0.9, 1.2, g, OW, OH, { width: OW, height: OH }, 1);
    for (const p of lines.flat()) expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThan(OW * 6);
  });

  it('draws nothing behind the horizon, for no radius, and without perspective', () => {
    const canvas = { width: OW, height: OH };
    const none = { lines: [], area: [] };
    expect(circleOutline(0.5, 6, 0.1, geom(100, 0), OW, OH, canvas, 1)).toEqual(none);
    expect(circleOutline(0.5, 0.5, 0, geom(100, 0), OW, OH, canvas, 1)).toEqual(none);
    expect(circleOutline(0.5, 0.5, 0.1, geom(0, 0), OW, OH, canvas, 1)).toEqual(none);
  });
});

describe('linearOutline', () => {
  const shapes = [
    { x0: 0.45, y0: 0.35, x1: 0.6, y1: 0.7 },
    { x0: 0.5, y0: 0.1, x1: 0.5, y1: 0.9 },
    { x0: 0.7, y0: 0.5, x1: 0.3, y1: 0.52 },
  ];
  for (const [name, g] of CASES) {
    it(`${name}: the three lines are the equal-weight lines, the steps add up to the gradient`, () => {
      const canvas = canvasOf(g);
      for (const s of shapes) {
        const { lines, steps } = linearOutline(s, g, OW, OH, canvas, 0.3);
        const [ax, ay] = [s.x0 * OW, s.y0 * OH];
        const [dx, dy] = [s.x1 * OW - ax, s.y1 * OH - ay];
        const tOf = (p: NormPoint) => {
          const a = refInverse(g, p);
          return ((a.x - ax) * dx + (a.y - ay) * dy) / (dx * dx + dy * dy);
        };
        [0, 0.5, 1].forEach((t, i) => {
          const run = lines[i]!;
          for (let j = 0; j <= 400; j++) {
            const p = { x: run[0].x + ((run[1].x - run[0].x) * j) / 400, y: run[0].y + ((run[1].y - run[0].y) * j) / 400 };
            if (inside(p, canvas)) expect(tOf(p)).toBeCloseTo(t, 6);
          }
          // it crosses the canvas whenever the axis point is on it
          const on = refForward(g, ax + dx * t, ay + dy * t);
          expect(distToRuns(on, [run])).toBeLessThan(1e-6);
        });
        for (let j = 1; j < 12; j++) {
          for (let i = 1; i < 18; i++) {
            const p = { x: (canvas.width * i) / 18, y: (canvas.height * j) / 12 };
            let through = 1;
            for (const st of steps) if (inPolygon(p, st.area)) through *= 1 - st.opacity;
            const want = 0.3 * (1 - Math.min(1, Math.max(0, tOf(p))));
            expect(Math.abs(1 - through - want)).toBeLessThan(0.3 / 24 / 2 + 1e-6);
          }
        }
      }
    });
  }

  it('drops lines behind the horizon and an axis of no length', () => {
    const canvas = { width: OW, height: OH };
    const far = linearOutline({ x0: 0.5, y0: 0.5, x1: 0.5, y1: 6 }, geom(100, 0), OW, OH, canvas, 0.3);
    expect(far.lines[0]).not.toBeNull();
    expect(far.lines[2]).toBeNull();
    expect(linearOutline({ x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.5 }, geom(100, 0), OW, OH, canvas, 0.3)).toEqual({
      lines: [null, null, null],
      steps: [],
    });
  });
});

describe('handles and pointers', () => {
  for (const [name, g] of CASES) {
    it(`${name}: the rim point is on the circle, level with the centre and to its right`, () => {
      for (const [cx, cy, r] of [
        [0.5, 0.5, 0.1],
        [0.3, 0.7, 0.25],
        [0.8, 0.2, 0.02],
      ] as const) {
        const p = anchorPointBeside(cx, cy, r, g, OW, OH)!;
        expect(anchorRadiusThrough({ x: cx, y: cy }, p, OW, OH)).toBeCloseTo(r, 12);
        const c = refForward(g, cx * OW, cy * OH);
        const h = refForward(g, p.x * OW, p.y * OH);
        expect(h.y).toBeCloseTo(c.y, 6);
        expect(h.x).toBeGreaterThan(c.x);
      }
    });
  }

  it('a rim point beyond the horizon moves to the other side; a centre beyond it has none', () => {
    const g = geom(0, 100); // the right edge is spread: horizon to the right
    const left = geom(0, -100);
    const near = [g, left].map((q) => anchorPointBeside(0.5, 0.5, 1.5, q, OW, OH)!.x);
    expect(near.some((x) => x < 0.5)).toBe(true);
    expect(near.some((x) => x > 0.5)).toBe(true);
    expect(anchorInReach(0.5, 6, geom(100, 0), OW, OH)).toBe(false);
    expect(anchorPointBeside(0.5, 6, 0.1, geom(100, 0), OW, OH)).toBeNull();
    expect(anchorPointBeside(0.5, 0.5, 0.1, geom(0, 0), OW, OH)).toBeNull();
  });

  it('a pointer maps like outputToAnchor on the canvas, and stays a sane photo point far outside it', () => {
    const g = geom(-100, 100, 5);
    expect(outputPointerToAnchor(0.9, 0.1, g, OW, OH)).toEqual(outputToAnchor(0.9, 0.1, g, OW, OH));
    for (const [x, y] of [
      [40, -30],
      [-40, 30],
      [25, 25],
      [-25, -25],
    ] as const) {
      const a = outputPointerToAnchor(x, y, g, OW, OH);
      const p = refForward(g, a.x * OW, a.y * OH);
      expect(p.w).toBeGreaterThan(0);
      expect(p.w).toBeLessThan(20.001);
      // still on the ray from the image centre to the pointer
      const cross = (p.x - OW / 2) * (y - 0.5) * OH - (p.y - OH / 2) * (x - 0.5) * OW;
      expect(Math.abs(cross) / Math.hypot((x - 0.5) * OW, (y - 0.5) * OH)).toBeLessThan(1e-3);
      expect((p.x - OW / 2) * (x - 0.5)).toBeGreaterThan(0);
    }
    const flat = geom(0, 0, 5);
    expect(hasPerspective(flat)).toBe(false);
    expect(outputPointerToAnchor(3, -2, flat, OW, OH)).toEqual(outputToAnchor(3, -2, flat, OW, OH));
  });
});
