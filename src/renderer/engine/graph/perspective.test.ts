/**
 * Unit tier (vitest) for the perspective correction math (perspective.ts,
 * docs/spec/perspective.md items 1, 3, 4, 8-10, 12-15). Expected values are
 * derived INDEPENDENTLY of the module: a hand-computed case, a direct
 * re-implementation of the inverse map from the brief's formula, brute-force
 * searches, and a port of RESAMPLE_SHADER's orientInverse. Random cases use
 * a seeded generator (mulberry32), never Math.random.
 */
import { describe, it, expect } from 'vitest';
import { fitRotatedCrop } from './cropFit';
import {
  PERSPECTIVE_KAPPA,
  PERSPECTIVE_MIN_CROP_SIZE,
  PERSPECTIVE_W_MIN,
  clampMovePerspective,
  clipSegmentToHorizon,
  constrainPerspectiveRectAlongPath,
  fitPerspectiveCrop,
  fitPerspectiveRatio,
  flipPerspective,
  forwardMapSegment,
  mat3RowMajorToWgslColumns,
  perspectiveCropValid,
  perspectiveForward,
  perspectiveForwardGuarded,
  perspectiveInverse,
  perspectiveK,
  perspectiveUvToAnchorMatrix,
  refitPerspectiveCrop,
  rotatePerspective90,
  type CropRect,
  type PerspectiveFitMode,
  type PerspectiveGeometry,
} from './perspective';

// --- independent references ---------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Direct inverse from the brief: v = p − O, d = 1 − k·v, q = O + rot(v/d, −a) (y-down shader rotation). */
function refInverse(g: PerspectiveGeometry, px: number, py: number): { q: [number, number]; d: number } {
  const R = Math.hypot(g.W, g.H) / 2;
  const kx = (-0.5 / R) * (g.horizontal / 100);
  const ky = (-0.5 / R) * (g.vertical / 100);
  const vx = px - g.W / 2;
  const vy = py - g.H / 2;
  const d = 1 - kx * vx - ky * vy;
  const ux = vx / d;
  const uy = vy / d;
  const th = (-g.angle * Math.PI) / 180;
  // rot(u, θ) = (ux·cosθ + uy·sinθ, −ux·sinθ + uy·cosθ)
  const qx = ux * Math.cos(th) + uy * Math.sin(th);
  const qy = -ux * Math.sin(th) + uy * Math.cos(th);
  return { q: [qx + g.W / 2, qy + g.H / 2], d };
}

/** Direct void-free test: [0,1] containment + every corner's source inside the photo (slack in px). */
function refValid(g: PerspectiveGeometry, c: CropRect, slackPx = 1e-3): boolean {
  const e = 1e-9;
  if (c.x < -e || c.y < -e || c.x + c.w > 1 + e || c.y + c.h > 1 + e) return false;
  const corners: [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  for (const [fx, fy] of corners) {
    const { q, d } = refInverse(g, (c.x + fx * c.w) * g.W, (c.y + fy * c.h) * g.H);
    if (!(d > 0)) return false;
    if (q[0] < -slackPx || q[1] < -slackPx || q[0] > g.W + slackPx || q[1] > g.H + slackPx) return false;
  }
  return true;
}

/** Port of RESAMPLE_SHADER's orientInverse (oriented point → source point; w/h = SOURCE dims). */
function orientInverse(pt: [number, number], w: number, h: number, k: number, flip: boolean): [number, number] {
  let x0: number;
  let y0: number;
  if (k === 1) {
    y0 = pt[0];
    x0 = w - pt[1];
  } else if (k === 2) {
    x0 = w - pt[0];
    y0 = h - pt[1];
  } else if (k === 3) {
    y0 = h - pt[0];
    x0 = pt[1];
  } else {
    x0 = pt[0];
    y0 = pt[1];
  }
  return [flip ? w - x0 : x0, y0];
}

const DIMS: [number, number][] = [
  [6000, 4000],
  [4000, 6000],
];

function randomGeometry(rnd: () => number, W: number, H: number): PerspectiveGeometry {
  const pick = rnd();
  // a share of exact extremes and zeros, the rest uniform
  const val = () => (pick < 0.15 ? [-100, 0, 100][Math.floor(rnd() * 3)]! : Math.round((rnd() * 200 - 100) * 10) / 10);
  return { W, H, angle: rnd() < 0.1 ? [-45, 0, 45][Math.floor(rnd() * 3)]! : rnd() * 90 - 45, horizontal: val(), vertical: val() };
}

function randomCrop(rnd: () => number): CropRect {
  const kind = rnd();
  const MIN = PERSPECTIVE_MIN_CROP_SIZE;
  const logU = (lo: number, hi: number) => lo * Math.pow(hi / lo, rnd());
  let w: number;
  let h: number;
  if (kind < 0.2) {
    // thin crops
    w = MIN + rnd() * 0.03;
    h = logU(0.3, 1);
    if (rnd() < 0.5) [w, h] = [h, w];
  } else {
    w = logU(MIN, 1);
    h = logU(MIN, 1);
  }
  return { x: rnd() * (1 - w), y: rnd() * (1 - h), w, h };
}

function maxJump(a: CropRect, b: CropRect): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w), Math.abs(a.h - b.h));
}

// --- point maps -----------------------------------------------------------------

describe('perspective point maps', () => {
  it('k matches the hand formula, with kappa 0.5', () => {
    expect(PERSPECTIVE_KAPPA).toBe(0.5);
    const [kx, ky] = perspectiveK({ horizontal: 40, vertical: -100 }, 4000, 3000);
    expect(kx).toBeCloseTo((-0.5 / 2500) * 0.4, 15);
    expect(ky).toBeCloseTo(0.5 / 2500, 15);
  });

  it('hand-computed case: vertical −100 on 4000×3000 (ky = 2e-4)', () => {
    const g: PerspectiveGeometry = { W: 4000, H: 3000, angle: 0, horizontal: 0, vertical: -100 };
    // top-left: r = (−2000, −1500), w = 0.7
    const tl = perspectiveForward(g, 0, 0);
    expect(tl[0]).toBeCloseTo(2000 - 2000 / 0.7, 9);
    expect(tl[1]).toBeCloseTo(1500 - 1500 / 0.7, 9);
    // bottom-left: r = (−2000, 1500), w = 1.3
    const bl = perspectiveForward(g, 0, 3000);
    expect(bl[0]).toBeCloseTo(2000 - 2000 / 1.3, 9);
    expect(bl[1]).toBeCloseTo(1500 + 1500 / 1.3, 9);
    const back = perspectiveInverse(g, tl[0], tl[1]);
    expect(back[0]).toBeCloseTo(0, 9);
    expect(back[1]).toBeCloseTo(0, 9);
  });

  it('round trip forward∘inverse and inverse == direct formula (seeded sweep)', () => {
    const rnd = mulberry32(1);
    for (let i = 0; i < 20000; i++) {
      const [W, H] = DIMS[i % 2]!;
      const g = randomGeometry(rnd, W, H);
      const qx = rnd() * W;
      const qy = rnd() * H;
      const p = perspectiveForward(g, qx, qy);
      const q = perspectiveInverse(g, p[0], p[1]);
      expect(Math.abs(q[0] - qx)).toBeLessThan(1e-7);
      expect(Math.abs(q[1] - qy)).toBeLessThan(1e-7);
      const px = rnd() * W;
      const py = rnd() * H;
      const a = perspectiveInverse(g, px, py);
      const b = refInverse(g, px, py).q;
      expect(Math.abs(a[0] - b[0])).toBeLessThan(1e-7);
      expect(Math.abs(a[1] - b[1])).toBeLessThan(1e-7);
    }
  });

  it('centre is fixed with unit scale (Jacobian at O is the plain rotation)', () => {
    const rnd = mulberry32(2);
    for (let i = 0; i < 500; i++) {
      const [W, H] = DIMS[i % 2]!;
      const g = randomGeometry(rnd, W, H);
      const o = perspectiveForward(g, W / 2, H / 2);
      expect(o[0]).toBe(W / 2);
      expect(o[1]).toBe(H / 2);
      const e = 1e-3;
      const fx = perspectiveForward(g, W / 2 + e, H / 2);
      const fy = perspectiveForward(g, W / 2, H / 2 + e);
      const J = [(fx[0] - o[0]) / e, (fy[0] - o[0]) / e, (fx[1] - o[1]) / e, (fy[1] - o[1]) / e];
      const a = (g.angle * Math.PI) / 180;
      // forward rot(·, +a) = [[c, s], [−s, c]]
      const ref = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a)];
      for (let j = 0; j < 4; j++) expect(Math.abs(J[j]! - ref[j]!)).toBeLessThan(1e-5);
    }
  });

  it('slider signs: vertical −100 widens the top, horizontal −100 widens the left', () => {
    for (const [W, H] of DIMS) {
      const gv: PerspectiveGeometry = { W, H, angle: 0, horizontal: 0, vertical: -100 };
      const top = perspectiveForward(gv, W, 0)[0] - perspectiveForward(gv, 0, 0)[0];
      const bottom = perspectiveForward(gv, W, H)[0] - perspectiveForward(gv, 0, H)[0];
      expect(top).toBeGreaterThan(W);
      expect(bottom).toBeLessThan(W);
      const gh: PerspectiveGeometry = { W, H, angle: 0, horizontal: -100, vertical: 0 };
      const left = perspectiveForward(gh, 0, H)[1] - perspectiveForward(gh, 0, 0)[1];
      const right = perspectiveForward(gh, W, H)[1] - perspectiveForward(gh, W, 0)[1];
      expect(left).toBeGreaterThan(H);
      expect(right).toBeLessThan(H);
    }
  });

  it('d ≥ 1 − √2/2 (> 0.29) everywhere in the [0,1] plane, over all extremes', () => {
    let minD = Infinity;
    for (const [W, H] of DIMS) {
      for (const horizontal of [-100, 100]) {
        for (const vertical of [-100, 100]) {
          for (const angle of [-45, 0, 17, 45]) {
            const g = { W, H, angle, horizontal, vertical };
            for (let i = 0; i <= 50; i++) {
              for (let j = 0; j <= 50; j++) {
                minD = Math.min(minD, refInverse(g, (i / 50) * W, (j / 50) * H).d);
              }
            }
          }
        }
      }
    }
    // the bound 1 − κ√2 needs v ∥ k at |v| = R; on a 3:2 frame the worst point is a
    // corner with k along the diagonal of the slider square: d = 1 − κ·(W+H)/(2R)
    expect(minD).toBeGreaterThan(0.29);
    expect(minD).toBeGreaterThanOrEqual(1 - Math.SQRT2 / 2);
    expect(minD).toBeCloseTo(1 - (0.5 * (6000 + 4000)) / Math.hypot(6000, 4000), 12);
  });

  it('uv → anchor matrix equals the inverse map', () => {
    const rnd = mulberry32(3);
    for (let i = 0; i < 5000; i++) {
      const [W, H] = DIMS[i % 2]!;
      const g = randomGeometry(rnd, W, H);
      const crop = randomCrop(rnd);
      const m = perspectiveUvToAnchorMatrix(g, crop);
      const u = rnd();
      const v = rnd();
      const X = m[0] * u + m[1] * v + m[2];
      const Y = m[3] * u + m[4] * v + m[5];
      const Z = m[6] * u + m[7] * v + m[8];
      const { q, d } = refInverse(g, (crop.x + u * crop.w) * W, (crop.y + v * crop.h) * H);
      expect(Math.abs(X / Z - q[0])).toBeLessThan(1e-7);
      expect(Math.abs(Y / Z - q[1])).toBeLessThan(1e-7);
      expect(Math.abs(Z - d)).toBeLessThan(1e-12);
    }
    const cols = mat3RowMajorToWgslColumns([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(cols).toEqual([1, 4, 7, 0, 2, 5, 8, 0, 3, 6, 9, 0]);
  });
});

describe('perspective horizon guard and clipping', () => {
  // ky = 2e-4, angle 0: w = 1 + 2e-4·(qy − 1500) — horizon (w = 0) at qy = −3500
  const g: PerspectiveGeometry = { W: 4000, H: 3000, angle: 0, horizontal: 0, vertical: -100 };

  it('guarded forward returns null at/behind the horizon only', () => {
    expect(perspectiveForwardGuarded(g, 2000, -4000)).toBeNull();
    expect(perspectiveForwardGuarded(g, 2000, -3500)).toBeNull();
    const p = perspectiveForwardGuarded(g, 2000, 0);
    expect(p).toEqual(perspectiveForward(g, 2000, 0));
  });

  it('clips a segment at w = 1e-4', () => {
    const wAt = (qy: number) => 1 + 2e-4 * (qy - 1500);
    const seg = clipSegmentToHorizon(g, [2000, 0], [2000, -10000]);
    expect(seg).not.toBeNull();
    expect(seg![0]).toEqual([2000, 0]);
    expect(seg![1][1]).toBeCloseTo(1500 + (PERSPECTIVE_W_MIN - 1) / 2e-4, 6);
    expect(wAt(seg![1][1])).toBeCloseTo(PERSPECTIVE_W_MIN, 12);
    // reversed direction keeps the visible end
    const rev = clipSegmentToHorizon(g, [100, -9000], [3000, 100]);
    expect(rev![1]).toEqual([3000, 100]);
    expect(wAt(rev![0][1])).toBeCloseTo(PERSPECTIVE_W_MIN, 12);
    expect(clipSegmentToHorizon(g, [0, -5000], [4000, -6000])).toBeNull();
    expect(clipSegmentToHorizon(g, [0, 0], [4000, 3000])).toEqual([
      [0, 0],
      [4000, 3000],
    ]);
    const mapped = forwardMapSegment(g, [2000, 0], [2000, -10000]);
    expect(mapped).not.toBeNull();
    for (const p of mapped!) expect(Number.isFinite(p[0]) && Number.isFinite(p[1])).toBe(true);
    expect(forwardMapSegment(g, [0, -5000], [4000, -6000])).toBeNull();
  });
});

// --- crop -------------------------------------------------------------------------

describe('perspective crop validity', () => {
  it('half-plane test equals the direct corner test', () => {
    const rnd = mulberry32(4);
    let agreeValid = 0;
    for (let i = 0; i < 40000; i++) {
      const [W, H] = DIMS[i % 2]!;
      const g = randomGeometry(rnd, W, H);
      const crop = randomCrop(rnd);
      const a = perspectiveCropValid(g, crop);
      // decide by the direct test with a margin on both sides so only near-boundary ties are skipped
      const strict = refValid(g, crop, -1e-3);
      const loose = refValid(g, crop, 1e-3);
      if (strict) expect(a).toBe(true);
      if (!loose) expect(a).toBe(false);
      if (a) agreeValid++;
    }
    expect(agreeValid).toBeGreaterThan(1000);
  });
});

describe('perspective crop fit (slider / angle)', () => {
  it('values equal to the start return the start crop object untouched', () => {
    const start: PerspectiveGeometry = { W: 6000, H: 4000, angle: 3, horizontal: 20, vertical: -40 };
    const crop0 = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };
    const r = fitPerspectiveCrop({ start, crop0, next: { ...start } });
    expect(r.crop).toBe(crop0);
    expect(r.mode).toBe('unchanged');
  });

  it('100k seeded cases: void-free, inside [0,1], never larger than the start, min size kept', () => {
    const rnd = mulberry32(5);
    const MIN = PERSPECTIVE_MIN_CROP_SIZE;
    const modes: Record<PerspectiveFitMode, number> = { unchanged: 0, fit: 0, slide: 0, 'short-side': 0, fallback: 0 };
    let n = 0;
    let tries = 0;
    while (n < 100000) {
      tries++;
      const [W, H] = DIMS[tries % 2]!;
      const start = randomGeometry(rnd, W, H);
      const crop0 = randomCrop(rnd);
      if (!refValid(start, crop0, 0)) continue;
      const next = randomGeometry(rnd, W, H);
      // a share of slider-only moves (angle kept) and perspective-0 starts
      if (rnd() < 0.3) next.angle = start.angle;
      if (rnd() < 0.1) {
        start.horizontal = 0;
        start.vertical = 0;
        if (!refValid(start, crop0, 0)) continue;
      }
      const { crop, mode } = fitPerspectiveCrop({ start, crop0, next });
      modes[mode]++;
      n++;
      const ctx = JSON.stringify({ start, crop0, next, crop, mode });
      if (!refValid(next, crop, 1e-3)) throw new Error(`void in fit: ${ctx}`);
      if (!(crop.w <= crop0.w + 1e-12 && crop.h <= crop0.h + 1e-12)) throw new Error(`grew: ${ctx}`);
      if (!(crop.w >= MIN - 1e-12 && crop.h >= MIN - 1e-12)) throw new Error(`below min: ${ctx}`);
    }
    // all branches are reached by the sweep
    expect(modes.fit).toBeGreaterThan(0);
    expect(modes.slide).toBeGreaterThan(0);
    expect(modes['short-side'] + modes.fallback).toBeGreaterThan(0);
    console.log('fit modes over 100k:', JSON.stringify(modes), 'tries', tries);
  });

  it('keeps the photo point under the centre when nothing forces a slide', () => {
    const start: PerspectiveGeometry = { W: 6000, H: 4000, angle: 0, horizontal: 0, vertical: 0 };
    const crop0 = { x: 0.3, y: 0.3, w: 0.3, h: 0.3 };
    const next = { ...start, vertical: -60, horizontal: 25 };
    const { crop, mode } = fitPerspectiveCrop({ start, crop0, next });
    expect(mode).toBe('fit');
    const c = refInverse(next, (crop.x + crop.w / 2) * 6000, (crop.y + crop.h / 2) * 4000).q;
    expect(c[0]).toBeCloseTo(0.45 * 6000, 6);
    expect(c[1]).toBeCloseTo(0.45 * 4000, 6);
    expect(crop.w / crop.h).toBeCloseTo(1, 12);
  });

  it('perspective 0 equals fitRotatedCrop (within 1e-9) where that rect fits [0,1] at its start size', () => {
    const rnd = mulberry32(6);
    let compared = 0;
    for (let i = 0; i < 30000; i++) {
      const [W, H] = DIMS[i % 2]!;
      const angle0 = rnd() * 90 - 45;
      const angle = rnd() * 90 - 45;
      const crop0 = randomCrop(rnd);
      const start = { W, H, angle: angle0, horizontal: 0, vertical: 0 };
      if (!refValid(start, crop0, 0)) continue;
      const ref = fitRotatedCrop({ W, H, crop0, angle0, angle }).crop;
      const cx = ref.x + ref.w / 2;
      const cy = ref.y + ref.h / 2;
      const fitsAtStartSize =
        cx - crop0.w / 2 >= 0 && cx + crop0.w / 2 <= 1 && cy - crop0.h / 2 >= 0 && cy + crop0.h / 2 <= 1;
      if (!fitsAtStartSize || ref.w < PERSPECTIVE_MIN_CROP_SIZE || ref.h < PERSPECTIVE_MIN_CROP_SIZE) continue;
      const got = fitPerspectiveCrop({ start, crop0, next: { ...start, angle } }).crop;
      expect(maxJump(got, ref)).toBeLessThan(1e-9);
      compared++;
    }
    expect(compared).toBeGreaterThan(1000);
  });

  it('continuity as a slider moves; jumps only where the min-size fallbacks switch in', () => {
    const sweep = (steps: number) => {
      const rnd = mulberry32(7);
      let worstSmooth = 0;
      let worstAny = 0;
      let worstAnyAt = '';
      let tries = 0;
      let runs = 0;
      const smooth = (m: PerspectiveFitMode) => m === 'fit' || m === 'slide' || m === 'unchanged';
      while (runs < 150) {
        tries++;
        const [W, H] = DIMS[tries % 2]!;
        const start = randomGeometry(rnd, W, H);
        const crop0 = randomCrop(rnd);
        if (!refValid(start, crop0, 0)) continue;
        runs++;
        const axis = rnd() < 0.5 ? 'vertical' : 'horizontal';
        let prev: { crop: CropRect; mode: PerspectiveFitMode } | null = null;
        for (let i = 0; i <= steps; i++) {
          const value = -100 + (200 * i) / steps;
          const cur = fitPerspectiveCrop({ start, crop0, next: { ...start, [axis]: value } });
          if (prev) {
            const j = maxJump(prev.crop, cur.crop);
            if (smooth(prev.mode) && smooth(cur.mode)) worstSmooth = Math.max(worstSmooth, j);
            if (j > worstAny) {
              worstAny = j;
              worstAnyAt = `${prev.mode}→${cur.mode} at ${axis}=${value.toFixed(2)}`;
            }
          }
          prev = cur;
        }
      }
      return { worstSmooth, worstAny, worstAnyAt };
    };
    const coarse = sweep(400); // slider step 0.5
    const fine = sweep(4000); // slider step 0.05
    console.log(
      `continuity: fit/slide max jump ${coarse.worstSmooth.toFixed(5)} (step 0.5), ${fine.worstSmooth.toFixed(5)} (step 0.05); ` +
        `overall ${fine.worstAny.toFixed(5)} (${fine.worstAnyAt})`
    );
    // a continuous branch shrinks its per-step jump with the step; a real jump would not
    expect(coarse.worstSmooth).toBeLessThan(0.02);
    expect(fine.worstSmooth).toBeLessThan(coarse.worstSmooth * 0.2);
  });

  it('refit returns a valid rect untouched and fixes an invalid one', () => {
    const g: PerspectiveGeometry = { W: 6000, H: 4000, angle: 10, horizontal: 0, vertical: -80 };
    const ok = { x: 0.4, y: 0.4, w: 0.2, h: 0.2 };
    expect(refitPerspectiveCrop(g, ok).crop).toBe(ok);
    const bad = { x: 0, y: 0, w: 1, h: 1 };
    const r = refitPerspectiveCrop(g, bad);
    expect(refValid(g, r.crop, 1e-3)).toBe(true);
    expect(r.crop.w).toBeLessThan(1);
  });
});

describe('perspective ratio pick', () => {
  const g: PerspectiveGeometry = { W: 6000, H: 4000, angle: 3, horizontal: -20, vertical: 40 };

  it('inside a roomy crop it is the plain shrink about the centre', () => {
    const { crop, mode } = fitPerspectiveRatio(g, { x: 0.3, y: 0.35, w: 0.3, h: 0.3 }, 1);
    expect(mode).toBe('unchanged');
    expect(crop.w).toBeCloseTo(0.2, 12);
    expect(crop.h).toBeCloseTo(0.3, 12);
    expect(crop.x + crop.w / 2).toBeCloseTo(0.45, 12);
    expect(crop.y + crop.h / 2).toBeCloseTo(0.5, 12);
  });

  it('seeded sweep from valid crops: ratio exact, void-free, minimum side kept', () => {
    const rnd = mulberry32(61);
    let raised = 0;
    for (let i = 0; i < 20000; i++) {
      const [W, H] = DIMS[i % 2]!;
      const gi = randomGeometry(rnd, W, H);
      const start = refitPerspectiveCrop(gi, randomCrop(rnd)).crop;
      const ar = [1, 3 / 2, 2 / 3, 4 / 3, 16 / 9, W / H][Math.floor(rnd() * 6)]!;
      const { crop } = fitPerspectiveRatio(gi, start, ar);
      if (crop.w > start.w + 1e-9 || crop.h > start.h + 1e-9) raised++;
      const got = (crop.w * W) / (crop.h * H);
      if (Math.abs(got / ar - 1) > 1e-6 || !refValid(gi, crop) || Math.min(crop.w, crop.h) < PERSPECTIVE_MIN_CROP_SIZE - 1e-12) {
        throw new Error(JSON.stringify({ gi, start, ar, crop, got }));
      }
    }
    expect(raised).toBeGreaterThan(100);
  });
});

describe('perspective crop move and resize', () => {
  it('move clamp returns the nearest valid centre (brute force)', () => {
    const rnd = mulberry32(8);
    let cases = 0;
    while (cases < 40) {
      const [W, H] = DIMS[cases % 2]!;
      const g = randomGeometry(rnd, W, H);
      const w = 0.05 + rnd() * 0.5;
      const h = 0.05 + rnd() * 0.5;
      const proposed = { x: rnd() * 1.4 - 0.2 - w / 2, y: rnd() * 1.4 - 0.2 - h / 2, w, h };
      // brute force over a 241×241 grid of centres
      const N = 240;
      let best = Infinity;
      const pcx = (proposed.x + w / 2) * W;
      const pcy = (proposed.y + h / 2) * H;
      for (let i = 0; i <= N; i++) {
        for (let j = 0; j <= N; j++) {
          const cx = w / 2 + ((1 - w) * i) / N;
          const cy = h / 2 + ((1 - h) * j) / N;
          const c = { x: cx - w / 2, y: cy - h / 2, w, h };
          if (!refValid(g, c, 0)) continue;
          best = Math.min(best, Math.hypot(cx * W - pcx, cy * H - pcy));
        }
      }
      if (best === Infinity) continue; // no valid centre at this size
      cases++;
      const got = clampMovePerspective(g, proposed);
      expect(got.w).toBe(w);
      expect(got.h).toBe(h);
      expect(refValid(g, got, 1e-3)).toBe(true);
      const d = Math.hypot((got.x + w / 2) * W - pcx, (got.y + h / 2) * H - pcy);
      const cell = Math.hypot(((1 - w) * W) / N, ((1 - h) * H) / N);
      expect(d).toBeLessThanOrEqual(best + 1e-6);
      expect(best).toBeLessThanOrEqual(d + cell);
      if (refValid(g, proposed, -1e-3)) expect(got).toBe(proposed);
    }
  });

  it('resize stops at the boundary along the drag path', () => {
    const g: PerspectiveGeometry = { W: 6000, H: 4000, angle: 5, horizontal: 30, vertical: 100 };
    const from = { x: 0.4, y: 0.4, w: 0.2, h: 0.2 };
    expect(refValid(g, from, 0)).toBe(true);
    const to = { x: 0, y: 0, w: 1, h: 0.6 };
    expect(refValid(g, to, 0)).toBe(false);
    const got = constrainPerspectiveRectAlongPath(g, from, to);
    expect(refValid(g, got, 1e-3)).toBe(true);
    // a little further along the same path is invalid
    const t = (got.w - from.w) / (to.w - from.w);
    expect(t).toBeGreaterThan(0);
    const at = (u: number) => ({
      x: from.x + (to.x - from.x) * u,
      y: from.y + (to.y - from.y) * u,
      w: from.w + (to.w - from.w) * u,
      h: from.h + (to.h - from.h) * u,
    });
    expect(refValid(g, at(t + 1e-3), 0)).toBe(false);
    const validTo = { x: 0.35, y: 0.35, w: 0.3, h: 0.3 };
    expect(constrainPerspectiveRectAlongPath(g, from, validTo)).toBe(validTo);
  });
});

describe('perspective 90° turns and flip', () => {
  it('value table', () => {
    const base = { W: 6000, H: 4000, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 } };
    const v = { horizontal: 30, vertical: -70 };
    const l = rotatePerspective90({ ...base, values: v, direction: 'left' });
    expect([l.horizontal, l.vertical]).toEqual([-70, -30]);
    const r = rotatePerspective90({ ...base, values: v, direction: 'right' });
    expect([r.horizontal, r.vertical]).toEqual([70, 30]);
    const fe = flipPerspective({ ...base, values: v, quarterTurns: 2 });
    expect([fe.horizontal, fe.vertical]).toEqual([-30, -70]);
    const fo = flipPerspective({ ...base, values: v, quarterTurns: 1 });
    expect([fo.horizontal, fo.vertical]).toEqual([30, 70]);
    // zero values: crop untouched (today's behaviour) and no −0
    const crop = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    const z = rotatePerspective90({ ...base, crop, values: { horizontal: 0, vertical: 0 }, direction: 'left' });
    expect(z.crop).toBe(crop);
    expect(Object.is(z.vertical, 0) && Object.is(z.horizontal, 0)).toBe(true);
    const zf = flipPerspective({ ...base, crop, values: { horizontal: 0, vertical: 0 }, quarterTurns: 0 });
    expect(zf.crop).toBe(crop);
    expect(Object.is(zf.horizontal, 0)).toBe(true);
  });

  it('after a turn or flip, every output pixel samples the same source pixel (orientInverse port)', () => {
    const rnd = mulberry32(9);
    // full pipeline: output uv in the crop → plane px → photo (oriented) px → source px
    const sample = (
      srcW: number,
      srcH: number,
      k: number,
      flip: boolean,
      angle: number,
      values: { horizontal: number; vertical: number },
      crop: CropRect,
      u: number,
      v: number
    ): [number, number] => {
      const [W, H] = k % 2 === 1 ? [srcH, srcW] : [srcW, srcH];
      const g = { W, H, angle, ...values };
      const { q } = refInverse(g, (crop.x + u * crop.w) * W, (crop.y + v * crop.h) * H);
      return orientInverse(q, srcW, srcH, k, flip);
    };
    let checked = 0;
    while (checked < 2000) {
      const [srcW, srcH] = DIMS[checked % 2]!;
      const k = Math.floor(rnd() * 4);
      const flip = rnd() < 0.5;
      const [W, H] = k % 2 === 1 ? [srcH, srcW] : [srcW, srcH];
      const g = randomGeometry(rnd, W, H);
      if (g.horizontal === 0 && g.vertical === 0) g.vertical = 10;
      const crop = randomCrop(rnd);
      if (!refValid(g, crop, 0)) continue;
      checked++;
      const values = { horizontal: g.horizontal, vertical: g.vertical };
      const op = Math.floor(rnd() * 3);
      const u = rnd();
      const v = rnd();
      const before = sample(srcW, srcH, k, flip, g.angle, values, crop, u, v);
      let after: [number, number];
      if (op === 0) {
        // left = quarterTurns + 1; the output turns CCW: old (u, v) → new (v, 1 − u)
        const r = rotatePerspective90({ W, H, angle: g.angle, values, crop, direction: 'left' });
        expect(r.crop.w).toBeCloseTo(crop.h, 12);
        after = sample(srcW, srcH, (k + 1) % 4, flip, g.angle, r, r.crop, v, 1 - u);
      } else if (op === 1) {
        // right = quarterTurns + 3: old (u, v) → new (1 − v, u)
        const r = rotatePerspective90({ W, H, angle: g.angle, values, crop, direction: 'right' });
        expect(r.crop.w).toBeCloseTo(crop.h, 12);
        after = sample(srcW, srcH, (k + 3) % 4, flip, g.angle, r, r.crop, 1 - v, u);
      } else {
        // flip (angle 0 only, spec 15): mirrors x on screen for even turns, y for odd
        const r = flipPerspective({ W, H, angle: 0, values, crop, quarterTurns: k });
        const before0 = sample(srcW, srcH, k, flip, 0, values, crop, u, v);
        const [nu, nv] = k % 2 === 0 ? [1 - u, v] : [u, 1 - v];
        if (!refValid({ ...g, angle: 0 }, crop, 0)) {
          checked--;
          continue;
        }
        after = sample(srcW, srcH, k, !flip, 0, r, r.crop, nu, nv);
        expect(Math.abs(after[0] - before0[0])).toBeLessThan(1e-6);
        expect(Math.abs(after[1] - before0[1])).toBeLessThan(1e-6);
        continue;
      }
      expect(Math.abs(after[0] - before[0])).toBeLessThan(1e-6);
      expect(Math.abs(after[1] - before[1])).toBeLessThan(1e-6);
    }
  });
});
