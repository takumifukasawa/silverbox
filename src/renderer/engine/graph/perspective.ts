import { constrainRectAlongPath } from './cropFit';

/**
 * Pure math for the manual perspective correction (vertical / horizontal
 * keystone, docs/spec/perspective.md; formulas in
 * docs/brief-bank/perspective.md). Double precision, plain numbers in and
 * out, no dependency on the document types.
 *
 * All work happens in ORIENTED-pixel space, exactly like cropFit.ts: W×H are
 * the oriented frame dims (after 90°/flip, before straighten/crop), O =
 * (W/2, H/2), and `crop` is normalized against W×H. The transform order is
 * orientation → straighten (`angle`) → perspective → crop, so:
 *
 *   forward (photo q → plane p):  r = rot(q − O, +a), w = 1 + k·r, p = O + r/w
 *   inverse (plane p → photo q):  v = p − O, d = 1 − k·v, q = O + rot(v/d, −a)
 *
 * with `rot` = cropFit.ts's y-down shader rotation and
 * k = −(κ/R)·(horizontal, vertical)/100, R = half the frame diagonal. The
 * inverse is what the resample shader evaluates per output texel. O is a
 * fixed point and the Jacobian at O is the plain rotation (unit scale), so
 * the image centre neither moves nor zooms.
 *
 * Inside [0,1]: |k·v| ≤ |k|·|v| ≤ (κ√2/R)·R = κ√2, so d ≥ 1 − κ√2 ≈ 0.293 for
 * every crop the document can hold — the horizon is never reached. Points
 * OUTSIDE the frame (overlay outlines) can cross it; use the guarded forward
 * map or clip against w = PERSPECTIVE_W_MIN first.
 *
 * Void-free test (c = cos a, s = sin a, v measured from O): a plane point
 * samples inside the photo iff, for σ = ±1,
 *   σ(c·vx − s·vy) ≤ W/2·(1 − k·v)   and   σ(s·vx + c·vy) ≤ H/2·(1 − k·v)
 * (the two components of rot(v, −a) against the frame half-extents scaled by
 * d). Four half-planes — the valid plane region is convex, so a crop rect is
 * void-free iff its four corners are, and every corner constraint is affine
 * in (x, y, w, h).
 */

/** Maximum keystone strength: |k|·R at ±100 on one axis. Lightroom-calibration candidate. */
export const PERSPECTIVE_KAPPA = 0.5;

/** Horizon guard: w (forward) or d (inverse) at or below this is behind the horizon (shader paints black). */
export const PERSPECTIVE_W_MIN = 1e-4;

/** Smallest crop side (normalized) — the same value as graphDoc.ts's GEOMETRY_MIN_CROP_SIZE. */
export const PERSPECTIVE_MIN_CROP_SIZE = 0.05;

/** Boundary slack in source px — same value and meaning as cropFit.ts's EDGE_EPS. */
const EDGE_EPS = 1e-4;

/** Slack on the [0,1] containment test (normalized) — absorbs float noise from px↔normalized. */
const UNIT_EPS = 1e-9;

const DEG = Math.PI / 180;

export interface PerspectiveValues {
  horizontal: number;
  vertical: number;
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One complete geometry state: oriented dims, straighten angle (degrees), slider values. */
export interface PerspectiveGeometry extends PerspectiveValues {
  W: number;
  H: number;
  angle: number;
}

type Vec2 = [number, number];

/** Row-major 3×3 matrix. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** k = −(κ/R)·(horizontal, vertical)/100, in 1/px of the oriented frame. */
export function perspectiveK(values: PerspectiveValues, W: number, H: number): Vec2 {
  const R = Math.sqrt(W * W + H * H) / 2;
  const f = -PERSPECTIVE_KAPPA / R / 100;
  return [f * values.horizontal, f * values.vertical];
}

/** Precomputed constants of one geometry state. */
interface Frame {
  W: number;
  H: number;
  Ox: number;
  Oy: number;
  c: number;
  s: number;
  kx: number;
  ky: number;
}

function frameOf(g: PerspectiveGeometry): Frame {
  const a = g.angle * DEG;
  const [kx, ky] = perspectiveK(g, g.W, g.H);
  return { W: g.W, H: g.H, Ox: g.W / 2, Oy: g.H / 2, c: Math.cos(a), s: Math.sin(a), kx, ky };
}

/** w = 1 + k·rot(q − O, +a) — the forward denominator; affine in q. */
function forwardW(f: Frame, qx: number, qy: number): number {
  const ux = qx - f.Ox;
  const uy = qy - f.Oy;
  const rx = ux * f.c + uy * f.s;
  const ry = -ux * f.s + uy * f.c;
  return 1 + f.kx * rx + f.ky * ry;
}

function forwardF(f: Frame, qx: number, qy: number): Vec2 {
  const ux = qx - f.Ox;
  const uy = qy - f.Oy;
  const rx = ux * f.c + uy * f.s;
  const ry = -ux * f.s + uy * f.c;
  const w = 1 + f.kx * rx + f.ky * ry;
  return [f.Ox + rx / w, f.Oy + ry / w];
}

function inverseF(f: Frame, px: number, py: number): Vec2 {
  const vx = px - f.Ox;
  const vy = py - f.Oy;
  const d = 1 - f.kx * vx - f.ky * vy;
  const ux = vx / d;
  const uy = vy / d;
  return [f.Ox + ux * f.c - uy * f.s, f.Oy + ux * f.s + uy * f.c];
}

/** Photo point q (oriented px) → plane point p (oriented px). Unguarded: valid for q with w > 0. */
export function perspectiveForward(g: PerspectiveGeometry, qx: number, qy: number): Vec2 {
  return forwardF(frameOf(g), qx, qy);
}

/** Plane point p (oriented px) → photo point q (oriented px): what the resample shader samples. */
export function perspectiveInverse(g: PerspectiveGeometry, px: number, py: number): Vec2 {
  return inverseF(frameOf(g), px, py);
}

/** Forward map, or null when q lies on/behind the horizon (w < PERSPECTIVE_W_MIN). */
export function perspectiveForwardGuarded(g: PerspectiveGeometry, qx: number, qy: number): Vec2 | null {
  const f = frameOf(g);
  if (!(forwardW(f, qx, qy) >= PERSPECTIVE_W_MIN)) return null;
  return forwardF(f, qx, qy);
}

/**
 * Clip a photo-space (anchor, oriented px) segment to the half-plane
 * w ≥ PERSPECTIVE_W_MIN — w is affine in q, so this is one line cut. Returns
 * null when the whole segment is behind the horizon. Overlay outlines clip
 * first, then forward-map (see forwardMapSegment).
 */
export function clipSegmentToHorizon(g: PerspectiveGeometry, q0: Vec2, q1: Vec2): [Vec2, Vec2] | null {
  const f = frameOf(g);
  const w0 = forwardW(f, q0[0], q0[1]);
  const w1 = forwardW(f, q1[0], q1[1]);
  const in0 = w0 >= PERSPECTIVE_W_MIN;
  const in1 = w1 >= PERSPECTIVE_W_MIN;
  if (in0 && in1) return [q0, q1];
  if (!in0 && !in1) return null;
  const t = (PERSPECTIVE_W_MIN - w0) / (w1 - w0);
  const cut: Vec2 = [q0[0] + (q1[0] - q0[0]) * t, q0[1] + (q1[1] - q0[1]) * t];
  return in0 ? [q0, cut] : [cut, q1];
}

/** Clip a photo-space segment against the horizon, then forward-map both ends to the plane. */
export function forwardMapSegment(g: PerspectiveGeometry, q0: Vec2, q1: Vec2): [Vec2, Vec2] | null {
  const clipped = clipSegmentToHorizon(g, q0, q1);
  if (!clipped) return null;
  const f = frameOf(g);
  return [forwardF(f, clipped[0][0], clipped[0][1]), forwardF(f, clipped[1][0], clipped[1][1])];
}

/**
 * Homogeneous 3×3 matrix M (ROW-major, 9 numbers) taking an output-normalized
 * position uv ∈ [0,1]² of the cropped raster to anchor-space px:
 *   [X, Y, Z] = M·[u, v, 1],  anchor = (X/Z, Y/Z),  Z = d = 1 − k·v_plane.
 * Derivation (brief): v_plane = S·uv + t with S = diag(crop.w·W, crop.h·H),
 * t = crop.xy·(W,H) − O; anchor = (rot(v_plane, −a) + O·d)/d. Built in double
 * precision on the CPU for upload as a shader uniform (see
 * mat3RowMajorToWgslColumns for WGSL's padded column-major mat3x3f).
 */
export function perspectiveUvToAnchorMatrix(g: PerspectiveGeometry, crop: CropRect): Mat3 {
  const f = frameOf(g);
  const Sx = crop.w * f.W;
  const Sy = crop.h * f.H;
  const tx = crop.x * f.W - f.Ox;
  const ty = crop.y * f.H - f.Oy;
  const dk = 1 - f.kx * tx - f.ky * ty;
  return [
    f.c * Sx - f.Ox * f.kx * Sx,
    -f.s * Sy - f.Ox * f.ky * Sy,
    f.c * tx - f.s * ty + f.Ox * dk,
    f.s * Sx - f.Oy * f.kx * Sx,
    f.c * Sy - f.Oy * f.ky * Sy,
    f.s * tx + f.c * ty + f.Oy * dk,
    -f.kx * Sx,
    -f.ky * Sy,
    dk,
  ];
}

/** Row-major 3×3 → WGSL mat3x3f uniform layout: 3 columns × vec4 (last lane 0). */
export function mat3RowMajorToWgslColumns(m: Mat3): number[] {
  return [m[0], m[3], m[6], 0, m[1], m[4], m[7], 0, m[2], m[5], m[8], 0];
}

// --- crop: void-free test -------------------------------------------------

/** One half-plane n·v ≤ b in plane px measured from O. */
interface HalfPlane {
  nx: number;
  ny: number;
  b: number;
}

/**
 * The four photo-edge half-planes (brief's void-free condition, rearranged):
 *   (σc + W/2·kx)·vx + (−σs + W/2·ky)·vy ≤ W/2
 *   (σs + H/2·kx)·vx + ( σc + H/2·ky)·vy ≤ H/2
 * `slack` widens the photo by that many source px (EDGE_EPS in the test).
 */
function photoHalfPlanes(f: Frame, slack = 0): HalfPlane[] {
  const hw = f.W / 2 + slack;
  const hh = f.H / 2 + slack;
  const out: HalfPlane[] = [];
  for (const sg of [1, -1]) {
    out.push({ nx: sg * f.c + hw * f.kx, ny: -sg * f.s + hw * f.ky, b: hw });
    out.push({ nx: sg * f.s + hh * f.kx, ny: sg * f.c + hh * f.ky, b: hh });
  }
  return out;
}

function cropValidF(f: Frame, crop: CropRect): boolean {
  if (crop.x < -UNIT_EPS || crop.y < -UNIT_EPS) return false;
  if (crop.x + crop.w > 1 + UNIT_EPS || crop.y + crop.h > 1 + UNIT_EPS) return false;
  const planes = photoHalfPlanes(f, EDGE_EPS);
  for (const fx of [0, 1]) {
    for (const fy of [0, 1]) {
      const vx = (crop.x + fx * crop.w) * f.W - f.Ox;
      const vy = (crop.y + fy * crop.h) * f.H - f.Oy;
      for (const p of planes) if (p.nx * vx + p.ny * vy > p.b) return false;
    }
  }
  return true;
}

/** True iff `crop` lies in [0,1]² and none of its plane points samples outside the photo. */
export function perspectiveCropValid(g: PerspectiveGeometry, crop: CropRect): boolean {
  return cropValidF(frameOf(g), crop);
}

/**
 * Largest s (uncapped, may be < 0) such that the rect centred at plane
 * offset (vx, vy) with half-extents s·(hw, hh) satisfies every half-plane:
 * n·v + s·(|nx|·hw + |ny|·hh) ≤ b. Concave in (vx, vy) as a min of affine
 * functions — its superlevel sets along a segment are intervals.
 */
function maxScaleAt(planes: HalfPlane[], vx: number, vy: number, hw: number, hh: number): number {
  let s = Infinity;
  for (const p of planes) {
    const reach = Math.abs(p.nx) * hw + Math.abs(p.ny) * hh;
    const room = p.b - p.nx * vx - p.ny * vy;
    if (reach > 0) s = Math.min(s, room / reach);
    else if (room < 0) s = -Infinity;
  }
  return s;
}

/** Rect from a centre in plane px and a normalized size; float noise snapped back into [0,1]. */
function rectAt(f: Frame, cx: number, cy: number, w: number, h: number): CropRect {
  const x = Math.min(1 - w, Math.max(0, cx / f.W - w / 2));
  const y = Math.min(1 - h, Math.max(0, cy / f.H - h / 2));
  return { x, y, w, h };
}

/** Which branch of the fit produced the rect — the min-size fallbacks are where the fit may jump. */
export type PerspectiveFitMode = 'unchanged' | 'fit' | 'slide' | 'short-side' | 'fallback';

export interface PerspectiveFitResult {
  crop: CropRect;
  mode: PerspectiveFitMode;
}

/**
 * The brief's fit, given the start rect's size (w0, h0) and its centre
 * already carried to the new plane (c1x, c1y, px):
 * 1. slide the centre toward O until the w0×h0 rect fits in [0,1];
 * 2. closed-form max scale s ≤ 1 there;
 * 3. if s·min(w0,h0) < MIN: bisect the segment centre→O for the nearest
 *    point where s·min(w0,h0) ≥ MIN (an interval ending at O, by concavity);
 * 4. if O fails too: back at the step-1 centre, pin the short side to MIN
 *    and solve only the long side with the same closed form;
 * 5. if that is still invalid: MIN×MIN centred on O.
 */
function fitFromCentre(f: Frame, c1x: number, c1y: number, w0: number, h0: number): PerspectiveFitResult {
  const MIN = PERSPECTIVE_MIN_CROP_SIZE;
  const hw0 = (w0 * f.W) / 2;
  const hh0 = (h0 * f.H) / 2;

  // 1. slide toward O until the start size fits in [0,1] (O always fits: w0, h0 ≤ 1)
  let t = 0;
  if (c1x < hw0) t = Math.max(t, (hw0 - c1x) / (f.Ox - c1x));
  else if (c1x > f.W - hw0) t = Math.max(t, (c1x - (f.W - hw0)) / (c1x - f.Ox));
  if (c1y < hh0) t = Math.max(t, (hh0 - c1y) / (f.Oy - c1y));
  else if (c1y > f.H - hh0) t = Math.max(t, (c1y - (f.H - hh0)) / (c1y - f.Oy));
  t = Math.min(1, t);
  const cmx = c1x + (f.Ox - c1x) * t;
  const cmy = c1y + (f.Oy - c1y) * t;

  const planes = photoHalfPlanes(f);
  const scaleAt = (cx: number, cy: number): number =>
    Math.min(1, Math.max(0, maxScaleAt(planes, cx - f.Ox, cy - f.Oy, hw0, hh0)));
  const minSide = Math.min(w0, h0);
  const accept = (r: CropRect): boolean => cropValidF(f, r) && r.w >= MIN && r.h >= MIN;

  // 2. closed form at the slid centre
  const sm = scaleAt(cmx, cmy);
  if (sm * minSide >= MIN) {
    const r = rectAt(f, cmx, cmy, w0 * sm, h0 * sm);
    if (accept(r)) return { crop: r, mode: 'fit' };
  }

  // 3. nearest point on centre→O whose max scale still honours the minimum size
  if (scaleAt(f.Ox, f.Oy) * minSide >= MIN) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (scaleAt(cmx + (f.Ox - cmx) * mid, cmy + (f.Oy - cmy) * mid) * minSide >= MIN) hi = mid;
      else lo = mid;
    }
    const cx = cmx + (f.Ox - cmx) * hi;
    const cy = cmy + (f.Oy - cmy) * hi;
    const s = scaleAt(cx, cy);
    const r = rectAt(f, cx, cy, w0 * s, h0 * s);
    if (accept(r)) return { crop: r, mode: 'slide' };
  }

  // 4. short side pinned to MIN at the slid centre, long side by the closed form
  {
    const wShort = w0 <= h0;
    const fixHw = wShort ? (MIN * f.W) / 2 : 0;
    const fixHh = wShort ? 0 : (MIN * f.H) / 2;
    const longHw = wShort ? 0 : hw0;
    const longHh = wShort ? hh0 : 0;
    const vx = cmx - f.Ox;
    const vy = cmy - f.Oy;
    let sl = 1;
    let ok = true;
    for (const p of planes) {
      const room = p.b - p.nx * vx - p.ny * vy - (Math.abs(p.nx) * fixHw + Math.abs(p.ny) * fixHh);
      const reach = Math.abs(p.nx) * longHw + Math.abs(p.ny) * longHh;
      if (room < 0) ok = false;
      else if (reach > 0) sl = Math.min(sl, room / reach);
    }
    if (ok) {
      const r = wShort ? rectAt(f, cmx, cmy, MIN, h0 * sl) : rectAt(f, cmx, cmy, w0 * sl, MIN);
      if (accept(r)) return { crop: r, mode: 'short-side' };
    }
  }

  // 5. last resort
  return { crop: { x: 0.5 - MIN / 2, y: 0.5 - MIN / 2, w: MIN, h: MIN }, mode: 'fallback' };
}

function sameValues(a: PerspectiveGeometry, b: PerspectiveGeometry): boolean {
  return a.W === b.W && a.H === b.H && a.angle === b.angle && a.horizontal === b.horizontal && a.vertical === b.vertical;
}

/**
 * Slider / angle fit: the drag-start rect `crop0` under `start` is carried to
 * `next` so the photo point under its centre stays under the new centre, then
 * shrunk (never grown) to the largest void-free size; see fitFromCentre for
 * the minimum-size branches. Recomputed FRESH from the drag start on every
 * call, so returning to the start values restores `crop0` — that case
 * returns `crop0` itself without computing (spec 13).
 */
export function fitPerspectiveCrop(params: {
  start: PerspectiveGeometry;
  crop0: CropRect;
  next: PerspectiveGeometry;
}): PerspectiveFitResult {
  const { start, crop0, next } = params;
  if (sameValues(start, next)) return { crop: crop0, mode: 'unchanged' };
  const f0 = frameOf(start);
  const f1 = frameOf(next);
  const [qx, qy] = inverseF(f0, (crop0.x + crop0.w / 2) * f0.W, (crop0.y + crop0.h / 2) * f0.H);
  // guard: a start centre that never sampled the photo can land behind the new horizon
  const ok = forwardW(f1, qx, qy) >= PERSPECTIVE_W_MIN;
  const [c1x, c1y] = ok ? forwardF(f1, qx, qy) : [f1.Ox, f1.Oy];
  return fitFromCentre(f1, c1x, c1y, crop0.w, crop0.h);
}

/**
 * Re-fit after a change that already produced a candidate rect under `g`
 * (ratio pick: shrink about the centre, then call this; 90°/flip validity
 * fallback). A valid rect is returned untouched; otherwise the fit runs with
 * the rect's own centre and size as the start.
 */
export function refitPerspectiveCrop(g: PerspectiveGeometry, crop: CropRect): PerspectiveFitResult {
  const f = frameOf(g);
  if (cropValidF(f, crop)) return { crop, mode: 'unchanged' };
  return fitFromCentre(f, (crop.x + crop.w / 2) * f.W, (crop.y + crop.h / 2) * f.H, crop.w, crop.h);
}

/**
 * RATIO pick: the largest rect of output aspect `ar` (w·W : h·H) inside `crop`
 * about its centre — the shrink CropOverlay does without perspective — then
 * raised as a whole to the minimum side when a thin start made it smaller
 * (raising one side alone would lose the ratio), and re-fitted if that left
 * the valid region.
 */
export function fitPerspectiveRatio(g: PerspectiveGeometry, crop: CropRect, ar: number): PerspectiveFitResult {
  let { w, h } = crop;
  if ((w * g.W) / (h * g.H) > ar) w = (h * g.H * ar) / g.W;
  else h = (w * g.W) / (ar * g.H);
  // a hair above the minimum: a product rounding just below it would send the
  // re-fit into its shape-changing fallback
  const up = Math.max(1, (PERSPECTIVE_MIN_CROP_SIZE * (1 + 1e-9)) / Math.min(w, h));
  w *= up;
  h *= up;
  return refitPerspectiveCrop(g, { x: crop.x + (crop.w - w) / 2, y: crop.y + (crop.h - h) / 2, w, h });
}

// --- crop: move ------------------------------------------------------------

/** Clip a convex polygon by n·p ≤ b (Sutherland–Hodgman, one plane). */
function clipPolygon(poly: Vec2[], p: HalfPlane): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const fa = p.nx * a[0] + p.ny * a[1] - p.b;
    const fb = p.nx * b[0] + p.ny * b[1] - p.b;
    if (fa <= 0) out.push(a);
    if ((fa < 0 && fb > 0) || (fa > 0 && fb < 0)) {
      const t = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * MOVE constraint: for a rect of FIXED size, the valid centres (plane px from
 * O) are the intersection of eight half-planes — each photo edge against the
 * corner that reaches furthest toward it, n·v ≤ b − (|nx|·hw + |ny|·hh), and
 * the four [0,1] edges — a convex polygon. The proposed centre moves to the
 * NEAREST point of that polygon (Euclidean in oriented px), so the drag
 * slides along the boundary. An already-valid proposal is returned
 * untouched. If no centre is valid at this size (the rect is too big for
 * the current perspective), the centre pins to O, like
 * clampMoveToRotatedFrame; the fit path is what shrinks rects, not this.
 */
export function clampMovePerspective(g: PerspectiveGeometry, crop: CropRect): CropRect {
  const f = frameOf(g);
  const hw = (crop.w * f.W) / 2;
  const hh = (crop.h * f.H) / 2;
  const vx = (crop.x + crop.w / 2) * f.W - f.Ox;
  const vy = (crop.y + crop.h / 2) * f.H - f.Oy;
  const planes: HalfPlane[] = photoHalfPlanes(f).map((p) => ({
    nx: p.nx,
    ny: p.ny,
    b: p.b - (Math.abs(p.nx) * hw + Math.abs(p.ny) * hh),
  }));
  const tol = 1e-9;
  if (
    Math.abs(vx) <= f.Ox - hw + tol &&
    Math.abs(vy) <= f.Oy - hh + tol &&
    planes.every((p) => p.nx * vx + p.ny * vy <= p.b + tol)
  ) {
    return crop;
  }
  const bx = f.Ox - hw;
  const by = f.Oy - hh;
  let poly: Vec2[] =
    bx >= 0 && by >= 0
      ? [
          [-bx, -by],
          [bx, -by],
          [bx, by],
          [-bx, by],
        ]
      : [];
  for (const p of planes) {
    if (poly.length === 0) break;
    poly = clipPolygon(poly, p);
  }
  let best: Vec2 = [0, 0];
  if (poly.length > 0) {
    let bestD = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const len2 = ex * ex + ey * ey;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((vx - a[0]) * ex + (vy - a[1]) * ey) / len2)) : 0;
      const px = a[0] + ex * t;
      const py = a[1] + ey * t;
      const d = (px - vx) * (px - vx) + (py - vy) * (py - vy);
      if (d < bestD) {
        bestD = d;
        best = [px, py];
      }
    }
  }
  return rectAt(f, best[0] + f.Ox, best[1] + f.Oy, crop.w, crop.h);
}

// --- crop: resize -----------------------------------------------------------

/**
 * RESIZE constraint: cropFit.ts's bisection along from→to with the
 * perspective void-free test (also convex in (x, y, w, h)). Same contract:
 * a valid `to` is returned as is, and an invalid `from` is not rescued.
 */
export function constrainPerspectiveRectAlongPath(
  g: PerspectiveGeometry,
  from: CropRect,
  to: CropRect
): CropRect {
  const f = frameOf(g);
  return constrainRectAlongPath({ W: g.W, H: g.H, from, to, angle: g.angle, isValid: (c) => cropValidF(f, c) });
}

// --- 90° turns and flip -------------------------------------------------------

/** Adds +0 so a negated 0 never leaks out as −0. */
function z(n: number): number {
  return n + 0;
}

export interface OrientationChangeResult extends PerspectiveValues {
  crop: CropRect;
}

/**
 * New slider values (and, when perspective is active, the crop carried
 * along) for a 90° turn. `W`/`H` are the oriented dims BEFORE the turn; after
 * it they swap. Left (quarterTurns + 1, CCW on screen): (V, −H), crop
 * {x: y, y: 1−x−w, w: h, h: w}. Right (+3): (−V, H), crop
 * {x: 1−y−h, y: x, w: h, h: w}. With both values 0 the crop is returned
 * untouched (today's behaviour). The carried crop is re-checked against the
 * new geometry and re-fitted if float noise pushed it out.
 */
export function rotatePerspective90(params: {
  W: number;
  H: number;
  angle: number;
  values: PerspectiveValues;
  crop: CropRect;
  direction: 'left' | 'right';
}): OrientationChangeResult {
  const { W, H, angle, values, crop, direction } = params;
  const { horizontal: h, vertical: v } = values;
  const next = direction === 'left' ? { horizontal: z(v), vertical: z(-h) } : { horizontal: z(-v), vertical: z(h) };
  if (h === 0 && v === 0) return { ...next, crop };
  const turned =
    direction === 'left'
      ? { x: crop.y, y: 1 - crop.x - crop.w, w: crop.h, h: crop.w }
      : { x: 1 - crop.y - crop.h, y: crop.x, w: crop.h, h: crop.w };
  const fitted = refitPerspectiveCrop({ W: H, H: W, angle, ...next }, turned);
  return { ...next, crop: fitted.crop };
}

/**
 * New slider values (and crop, when perspective is active) for a horizontal
 * flip. The flip mirrors the SOURCE x before the 90° turns, so on screen it
 * mirrors x for even `quarterTurns` — (−H, V), x → 1−x−w — and y for odd —
 * (H, −V), y → 1−y−h. `angle` keeps its sign (today's flip behaviour; spec
 * 15 only promises the same lines at angle 0). Final validity check and
 * re-fit as for rotatePerspective90.
 */
export function flipPerspective(params: {
  W: number;
  H: number;
  angle: number;
  values: PerspectiveValues;
  crop: CropRect;
  quarterTurns: number;
}): OrientationChangeResult {
  const { W, H, angle, values, crop, quarterTurns } = params;
  const { horizontal: h, vertical: v } = values;
  const even = quarterTurns % 2 === 0;
  const next = even ? { horizontal: z(-h), vertical: z(v) } : { horizontal: z(h), vertical: z(-v) };
  if (h === 0 && v === 0) return { ...next, crop };
  const mirrored = even ? { ...crop, x: 1 - crop.x - crop.w } : { ...crop, y: 1 - crop.y - crop.h };
  const fitted = refitPerspectiveCrop({ W, H, angle, ...next }, mirrored);
  return { ...next, crop: fitted.crop };
}
