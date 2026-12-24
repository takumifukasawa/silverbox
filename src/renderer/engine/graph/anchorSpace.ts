/**
 * Anchor-space coordinate conversion (UX pack C §1).
 *
 * Masks (radial center, linear endpoints) and spots (dst/src centers) are
 * STORED normalized against the ORIENTED FULL frame — post-orientation, but
 * PRE-crop and PRE-rotation ("anchor space"), the same frame `geometry.crop`
 * is normalized against (see graphDoc.ts / cropFit.ts). That anchors them to
 * the IMAGE, so rotating/cropping never re-points a spot at different image
 * content (Lightroom behavior).
 *
 * The passes, however, evaluate in the OUTPUT frame (the cropped/straightened
 * raster the resample produces — see graphRenderer.ts's RESAMPLE_SHADER), so
 * coords must be converted anchor→output when packing uniforms (buildPlan) and
 * when drawing overlays, and output→anchor when a gesture writes to the store.
 *
 * The exact geometry map (all in ORIENTED px, O = oriented center,
 * cropOrigin = crop.x/y × oriented dims) reproduces the shader:
 *   output texel `pos` samples source `q = rot(pos + cropOrigin − O, −a) + O`
 * so an anchor-space point `a` appears at output position
 *   `pos = rot(a − O, +a) + O − cropOrigin`
 * (`rot` is cropFit.ts's exact y-down shader rotation, REUSED here). Rotation
 * preserves distances and crop is a plain window (no scaling), so a radius
 * converts only by the normalization denominator (oriented max dim → output
 * max dim). Only the ORIENTED-frame ASPECT RATIO enters — the conversion is
 * resolution-independent (preview vs. export give the identical normalized
 * result).
 *
 * Identity guard: when the crop is full and the angle is 0 the map is the
 * identity (orientation alone never moves a point WITHIN its own oriented
 * frame), so anchor and output coords coincide — bit-exact, and every
 * pre-existing identity-geometry doc/verify is untouched.
 *
 * KNOWN LIMITATION (round-11 decode-frame fix): `ow`/`oh` here are the
 * ORIENTED-frame dims, which trace back to the decoder's own output size
 * (PreparedImage.fullWidth/fullHeight). When librawDecoder.ts started
 * applying the camera's embedded raw_inset_crops recommendation for Sony
 * ARWs (fixing a too-large, off-origin default decode frame — see that
 * file's computeCropbox doc comment), the decoded frame's origin shifted by
 * a real, per-shot pixel amount. A spot/mask normalized against the OLD
 * frame is now a slightly-wrong fraction of the NEW one — there is no stored
 * "which decode frame was this authored against" marker to compensate with,
 * and the shift amount varies per shot, so no automatic migration is
 * applied (see docs/sidecar-spec.md §4.3). Affected looks need a manual
 * nudge after reopening once. (The clamped-shot frame's dims changed again
 * in the round-12 center-preserving-clamp follow-up — same policy applies.)
 *
 * PERSPECTIVE (docs/brief-bank/perspective.md, "マスクとスポット"): with a
 * non-zero keystone the map is projective, not rigid. The point maps then go
 * through perspective.ts's uv→anchor matrix M (and its exact inverse):
 *   anchor px = (X/Z, Y/Z),  [X, Y, Z] = M·[u, v, 1]
 * where (u, v) is the output-normalized point and Z = d = 1 − k·v_plane, and
 *   [u·w, v·w, w] = M⁻¹·[ax, ay, 1]
 * whose third component is the forward w at that anchor point. Inside the
 * frame both stay ≥ 1 − κ√2 > 0; a point OFF the frame (an off-canvas mask
 * centre) can cross the horizon, so both denominators are floored at
 * PERSPECTIVE_W_MIN — the result is finite but meaningless there, and
 * outline drawing must clip first (perspective.ts's forwardMapSegment).
 * The radius helpers do NOT become perspective-aware: a circle is no longer
 * a circle after the map, so they keep the crop-only scale, which is the
 * exact local scale only at the image centre (the Jacobian there is the
 * plain rotation). That is also the meaning of every radius NUMBER in the UI
 * (spot radius, brush radius): the size the circle has on the photo, as it
 * would measure at the image centre — so it does not depend on where the
 * circle sits, and moving a spot does not change it. What is DRAWN is the
 * true outline, from the "outlines and handles" section at the end of this
 * file. The passes themselves never use these helpers under
 * perspective — buildPlan hands the stored anchor-space shapes plus the
 * matrices to the `-persp` shaders (maskNode.ts / spotsNode.ts), which
 * evaluate every pixel in anchor space.
 */
import { rot } from './cropFit';
import type { GeometryParams } from './graphDoc';
import type { MaskShape } from './maskNode';
import {
  forwardMapSegment,
  perspectiveUvToAnchorMatrix,
  PERSPECTIVE_W_MIN,
  type Mat3,
  type PerspectiveGeometry,
} from './perspective';
import type { Spot } from './spotsNode';

const DEG = Math.PI / 180;

export interface NormPoint {
  x: number;
  y: number;
}

/** True when a perspective value is set, i.e. the anchor↔output map is projective and circles need the true outlines. */
export function hasPerspective(geom: GeometryParams): boolean {
  // Inline rather than graphDoc's isIdentityPerspective: graphDoc imports this
  // module, and a value import back would make the two a cycle.
  const p = geom.perspective;
  return !!p && (p.vertical !== 0 || p.horizontal !== 0);
}

/** perspective.ts's plain-number view of a document geometry. */
function perspectiveGeometryOf(geom: GeometryParams, ow: number, oh: number): PerspectiveGeometry {
  const { vertical, horizontal } = geom.perspective;
  return { W: ow, H: oh, angle: geom.angle, horizontal, vertical };
}

/**
 * True when the anchor↔output map is the identity: full crop + zero angle +
 * zero perspective. Deliberately IGNORES orientation — a 90°/flip turn swaps
 * the oriented dims (ow/oh the caller passes) but never moves a point within
 * its own oriented frame, so with a full crop and no straighten the
 * normalized coords coincide.
 */
function isIdentityMap(geom: GeometryParams): boolean {
  const c = geom.crop;
  return !hasPerspective(geom) && geom.angle === 0 && c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1;
}

/**
 * Exact inverse of a 3×3 row-major matrix in double precision (cofactors over
 * the determinant). Used for perspective.ts's uv→anchor matrix, whose
 * determinant is far from 0 for every crop the document can hold (the crop
 * is at least 0.05 of the frame and d ≥ 1 − κ√2 inside it).
 */
export function invertMat3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const r = 1 / det;
  return [
    A * r,
    -(b * i - c * h) * r,
    (b * f - c * e) * r,
    B * r,
    (a * i - c * g) * r,
    -(a * f - c * d) * r,
    C * r,
    -(a * h - b * g) * r,
    (a * e - b * d) * r,
  ];
}

/**
 * The perspective anchor map of one geometry state, or null when both
 * perspective values are 0 (the rigid crop/angle map applies then).
 * `uvToAnchor` takes an output-normalized point to homogeneous anchor px of
 * the ORIENTED frame (`W`×`H` = ow×oh); `anchorToUv` is its exact inverse
 * (third component = the forward w). Both in double precision; the
 * `-persp` mask/spot passes upload them as f32 uniforms.
 */
export interface AnchorPerspectiveMap {
  W: number;
  H: number;
  uvToAnchor: Mat3;
  anchorToUv: Mat3;
}

export function anchorPerspectiveMap(geom: GeometryParams, ow: number, oh: number): AnchorPerspectiveMap | null {
  if (!hasPerspective(geom)) return null;
  const uvToAnchor = perspectiveUvToAnchorMatrix(perspectiveGeometryOf(geom, ow, oh), geom.crop);
  return { W: ow, H: oh, uvToAnchor, anchorToUv: invertMat3(uvToAnchor) };
}

/** m·[x, y, 1] divided by its third component, floored at PERSPECTIVE_W_MIN (see the file doc comment). */
function projectGuarded(m: Mat3, x: number, y: number): NormPoint {
  const X = m[0] * x + m[1] * y + m[2];
  const Y = m[3] * x + m[4] * y + m[5];
  const Z = Math.max(m[6] * x + m[7] * y + m[8], PERSPECTIVE_W_MIN);
  return { x: X / Z, y: Y / Z };
}

/** Anchor-space normalized point → output-frame normalized point. `ow`/`oh` = oriented dims. */
export function anchorToOutput(nx: number, ny: number, geom: GeometryParams, ow: number, oh: number): NormPoint {
  if (isIdentityMap(geom)) return { x: nx, y: ny };
  const persp = anchorPerspectiveMap(geom, ow, oh);
  if (persp) return projectGuarded(persp.anchorToUv, nx * ow, ny * oh);
  const a = geom.angle * DEG;
  const { crop } = geom;
  const vx = (nx - 0.5) * ow;
  const vy = (ny - 0.5) * oh;
  const [rx, ry] = rot(vx, vy, a); // forward rot(v, +a) — inverse of the shader's sampling rotate
  const px = rx + ow / 2 - crop.x * ow;
  const py = ry + oh / 2 - crop.y * oh;
  return { x: px / (crop.w * ow), y: py / (crop.h * oh) };
}

/** Output-frame normalized point → anchor-space normalized point (inverse of anchorToOutput). */
export function outputToAnchor(nx: number, ny: number, geom: GeometryParams, ow: number, oh: number): NormPoint {
  if (isIdentityMap(geom)) return { x: nx, y: ny };
  const persp = anchorPerspectiveMap(geom, ow, oh);
  if (persp) {
    const a = projectGuarded(persp.uvToAnchor, nx, ny);
    return { x: a.x / ow, y: a.y / oh };
  }
  const a = geom.angle * DEG;
  const { crop } = geom;
  const posx = nx * crop.w * ow;
  const posy = ny * crop.h * oh;
  const [qx, qy] = rot(posx + crop.x * ow - ow / 2, posy + crop.y * oh - oh / 2, -a);
  return { x: (qx + ow / 2) / ow, y: (qy + oh / 2) / oh };
}

/**
 * Anchor-space radius (÷ oriented max dim) → output-space radius (÷ output
 * max dim). Crop scale only — under perspective this is the scale at the
 * image centre (see the file doc comment).
 */
export function anchorRadiusToOutput(r: number, geom: GeometryParams, ow: number, oh: number): number {
  if (isIdentityMap(geom)) return r;
  const anchorMax = Math.max(ow, oh);
  const outputMax = Math.max(geom.crop.w * ow, geom.crop.h * oh);
  return (r * anchorMax) / outputMax;
}

/** Output-space radius → anchor-space radius (inverse of anchorRadiusToOutput). */
export function outputRadiusToAnchor(r: number, geom: GeometryParams, ow: number, oh: number): number {
  if (isIdentityMap(geom)) return r;
  const anchorMax = Math.max(ow, oh);
  const outputMax = Math.max(geom.crop.w * ow, geom.crop.h * oh);
  return (r * outputMax) / anchorMax;
}

/** Convert a mask shape's spatial fields anchor→output (colorKey has none — returned untouched). */
export function maskShapeAnchorToOutput(shape: MaskShape, geom: GeometryParams, ow: number, oh: number): MaskShape {
  if (shape.type === 'radial') {
    const c = anchorToOutput(shape.cx, shape.cy, geom, ow, oh);
    return { ...shape, cx: c.x, cy: c.y, radius: anchorRadiusToOutput(shape.radius, geom, ow, oh) };
  }
  if (shape.type === 'linear') {
    const p0 = anchorToOutput(shape.x0, shape.y0, geom, ow, oh);
    const p1 = anchorToOutput(shape.x1, shape.y1, geom, ow, oh);
    return { ...shape, x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y };
  }
  return shape;
}

/** Convert a mask shape's spatial fields output→anchor (inverse of maskShapeAnchorToOutput). */
export function maskShapeOutputToAnchor(shape: MaskShape, geom: GeometryParams, ow: number, oh: number): MaskShape {
  if (shape.type === 'radial') {
    const c = outputToAnchor(shape.cx, shape.cy, geom, ow, oh);
    return { ...shape, cx: c.x, cy: c.y, radius: outputRadiusToAnchor(shape.radius, geom, ow, oh) };
  }
  if (shape.type === 'linear') {
    const p0 = outputToAnchor(shape.x0, shape.y0, geom, ow, oh);
    const p1 = outputToAnchor(shape.x1, shape.y1, geom, ow, oh);
    return { ...shape, x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y };
  }
  return shape;
}

/** Convert a spot's dst/src centers + radius anchor→output. */
export function spotAnchorToOutput(spot: Spot, geom: GeometryParams, ow: number, oh: number): Spot {
  const dst = anchorToOutput(spot.dx, spot.dy, geom, ow, oh);
  const src = anchorToOutput(spot.sx, spot.sy, geom, ow, oh);
  return { ...spot, dx: dst.x, dy: dst.y, sx: src.x, sy: src.y, radius: anchorRadiusToOutput(spot.radius, geom, ow, oh) };
}

/** Convert a spot's dst/src centers + radius output→anchor (inverse of spotAnchorToOutput). */
export function spotOutputToAnchor(spot: Spot, geom: GeometryParams, ow: number, oh: number): Spot {
  const dst = outputToAnchor(spot.dx, spot.dy, geom, ow, oh);
  const src = outputToAnchor(spot.sx, spot.sy, geom, ow, oh);
  return { ...spot, dx: dst.x, dy: dst.y, sx: src.x, sy: src.y, radius: outputRadiusToAnchor(spot.radius, geom, ow, oh) };
}

// --- outlines and handles under perspective -------------------------------------
//
// Everything below is for a geometry WITH perspective (hasPerspective); a
// rigid map keeps circles and parallel lines, so the overlays draw it from the
// converted shapes above. Results are in CANVAS px: the output raster's own
// pixels, position = uv × canvas dims, which is how the -persp passes read uv
// too (pixel centre / dims).

/** Largest gap between a drawn outline and the true curve, in screen px. */
const OUTLINE_TOLERANCE_PX = 0.1;
/** Outlines and areas are cut this many canvas long sides outside the canvas: far enough to stay out of sight, near enough for SVG's 32-bit coordinates. */
const OUTLINE_MARGIN = 4;
/** Circle samples before refinement, and how often one of them may be halved. */
const OUTLINE_MIN_SEGMENTS = 32;
const OUTLINE_MAX_DEPTH = 14;
/** Opacity steps of a linear mask's gradient area. */
const LINEAR_AREA_STEPS = 24;
/** A handle needs at least this forward w; nearer the horizon it would be drawn w⁻¹ times too far out. */
const HANDLE_W_MIN = 0.05;
/** A pointer is held at this d: beyond the plane's horizon there is no photo point under it. */
const POINTER_D_MIN = 0.05;

export interface CanvasSize {
  width: number;
  height: number;
}

/** A closed curve's drawing: `lines` = the visible open or closed runs of its outline, `area` = its convex inside. */
export interface CircleOutline {
  lines: NormPoint[][];
  area: NormPoint[];
}

/** w = the third component of anchorToUv·[q, 1]: affine in q, > 0 in front of the horizon. */
function forwardWAt(persp: AnchorPerspectiveMap, qx: number, qy: number): number {
  const m = persp.anchorToUv;
  return m[6] * qx + m[7] * qy + m[8];
}

/** Clip a segment to [x0, x1]×[y0, y1] (Liang–Barsky), or null when it misses. */
function clipSegmentToRect(a: NormPoint, b: NormPoint, x0: number, y0: number, x1: number, y1: number): [NormPoint, NormPoint] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-dx, a.x - x0],
    [dx, x1 - a.x],
    [-dy, a.y - y0],
    [dy, y1 - a.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  if (t0 > t1) return null;
  const at = (t: number): NormPoint => ({ x: a.x + dx * t, y: a.y + dy * t });
  return [t0 === 0 ? a : at(t0), t1 === 1 ? b : at(t1)];
}

/** The part of a convex polygon where `f` (affine) is ≤ 0. */
function clipPolygonAffine(poly: NormPoint[], f: (p: NormPoint) => number): NormPoint[] {
  const out: NormPoint[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const fa = f(a);
    const fb = f(b);
    if (fa <= 0) out.push(a);
    if ((fa < 0 && fb > 0) || (fa > 0 && fb < 0)) {
      const t = fa / (fa - fb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

/**
 * The true outline of the anchor-space circle (cx, cy, radius — normalized as
 * stored), for a canvas shown at `zoom`. The arc in front of the horizon is
 * solved in closed form (w is a cosine along the circle), then sampled until
 * every chord is within OUTLINE_TOLERANCE_PX of the curve.
 */
export function circleOutline(
  cx: number,
  cy: number,
  radius: number,
  geom: GeometryParams,
  ow: number,
  oh: number,
  canvas: CanvasSize,
  zoom: number
): CircleOutline {
  const persp = anchorPerspectiveMap(geom, ow, oh);
  const r = radius * Math.max(ow, oh);
  if (!persp || !(r > 0)) return { lines: [], area: [] };
  const qx = cx * ow;
  const qy = cy * oh;
  const m = persp.anchorToUv;

  const slope = r * Math.hypot(m[6], m[7]);
  const cut = (PERSPECTIVE_W_MIN - forwardWAt(persp, qx, qy)) / slope;
  if (cut >= 1) return { lines: [], area: [] };
  const middle = Math.atan2(m[7], m[6]); // where w is largest
  const half = cut <= -1 ? Math.PI : Math.acos(cut);

  const at = (t: number): NormPoint => {
    const p = projectGuarded(m, qx + r * Math.cos(t), qy + r * Math.sin(t));
    return { x: p.x * canvas.width, y: p.y * canvas.height };
  };
  const tolerance = OUTLINE_TOLERANCE_PX / Math.max(1, zoom);
  const points: NormPoint[] = [at(middle - half)];
  const refine = (ta: number, a: NormPoint, tb: number, b: NormPoint, depth: number): void => {
    const tm = (ta + tb) / 2;
    const p = at(tm);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const off = Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len;
    // near the horizon the middle sample can land next to one end: the arc to the other end is still unseen
    const uneven = Math.abs(Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(b.x - p.x, b.y - p.y)) > 0.9 * len;
    // outside the canvas a coarser curve is enough, in proportion to the distance
    const away = Math.max(
      Math.min(a.x, b.x, p.x) - 2 * off - canvas.width,
      -(Math.max(a.x, b.x, p.x) + 2 * off),
      Math.min(a.y, b.y, p.y) - 2 * off - canvas.height,
      -(Math.max(a.y, b.y, p.y) + 2 * off)
    );
    if (depth < OUTLINE_MAX_DEPTH && (uneven || off > tolerance + Math.max(0, away) * 0.02)) {
      refine(ta, a, tm, p, depth + 1);
      refine(tm, p, tb, b, depth + 1);
    } else {
      points.push(p, b);
    }
  };
  for (let i = 0; i < OUTLINE_MIN_SEGMENTS; i++) {
    const ta = middle - half + (2 * half * i) / OUTLINE_MIN_SEGMENTS;
    const tb = middle - half + (2 * half * (i + 1)) / OUTLINE_MIN_SEGMENTS;
    refine(ta, points.at(-1)!, tb, at(tb), 0);
  }

  const pad = OUTLINE_MARGIN * Math.max(canvas.width, canvas.height);
  const x1 = canvas.width + pad;
  const y1 = canvas.height + pad;
  const lines: NormPoint[][] = [];
  for (let i = 1; i < points.length; i++) {
    const seg = clipSegmentToRect(points[i - 1]!, points[i]!, -pad, -pad, x1, y1);
    if (!seg) continue;
    const last = lines.at(-1);
    if (last && last.at(-1) === seg[0]) last.push(seg[1]);
    else lines.push(seg);
  }
  // Disc and half-plane are convex, and stay so under the map: the cut by the
  // horizon is the closing edge, which the margin then removes from sight.
  let area = points;
  for (const f of [
    (p: NormPoint) => -pad - p.x,
    (p: NormPoint) => p.x - x1,
    (p: NormPoint) => -pad - p.y,
    (p: NormPoint) => p.y - y1,
  ]) {
    area = clipPolygonAffine(area, f);
  }
  return { lines, area };
}

export interface LinearOutline {
  /** The lines of equal weight through p0, the midpoint and p1; null when out of reach. */
  lines: ([NormPoint, NormPoint] | null)[];
  /** Nested areas of the gradient (p0 side of ever lower weights) with the opacity each adds. */
  steps: { area: NormPoint[]; opacity: number }[];
}

/**
 * A linear mask's guide lines and gradient area. Lines perpendicular to the
 * axis in anchor space are the mask's lines of equal weight; on the canvas
 * they stay straight but are no longer parallel nor perpendicular to the axis.
 * `opacity` is the gradient's strength at p0; it fades to 0 at p1.
 */
export function linearOutline(
  shape: { x0: number; y0: number; x1: number; y1: number },
  geom: GeometryParams,
  ow: number,
  oh: number,
  canvas: CanvasSize,
  opacity: number
): LinearOutline {
  const persp = anchorPerspectiveMap(geom, ow, oh);
  const ax = shape.x0 * ow;
  const ay = shape.y0 * oh;
  const dx = shape.x1 * ow - ax;
  const dy = shape.y1 * oh - ay;
  const len2 = dx * dx + dy * dy;
  if (!persp || !(len2 > 0)) return { lines: [null, null, null], steps: [] };

  const g = perspectiveGeometryOf(geom, ow, oh);
  const { crop } = geom;
  const toCanvas = ([px, py]: [number, number]): NormPoint => ({
    x: ((px - crop.x * ow) / (crop.w * ow)) * canvas.width,
    y: ((py - crop.y * oh) / (crop.h * oh)) * canvas.height,
  });
  const pad = OUTLINE_MARGIN * Math.max(canvas.width, canvas.height);
  const len = Math.sqrt(len2);
  const line = (t: number): [NormPoint, NormPoint] | null => {
    const qx = ax + dx * t;
    const qy = ay + dy * t;
    // long enough to cross every photo point the frame can show, from wherever the axis is
    const reach = 8 * Math.max(ow, oh) + Math.hypot(qx - ow / 2, qy - oh / 2);
    const nx = (-dy / len) * reach;
    const ny = (dx / len) * reach;
    const seg = forwardMapSegment(g, [qx - nx, qy - ny], [qx + nx, qy + ny]);
    return seg && clipSegmentToRect(toCanvas(seg[0]), toCanvas(seg[1]), -pad, -pad, canvas.width + pad, canvas.height + pad);
  };

  // t(uv) ≤ c  ⇔  (X − ax·Z)·dx + (Y − ay·Z)·dy − c·len²·Z ≤ 0 with [X, Y, Z] =
  // M·[uv, 1] and Z > 0 on the canvas: one straight cut of the canvas per step.
  const m = persp.uvToAnchor;
  const frame: NormPoint[] = [
    { x: 0, y: 0 },
    { x: canvas.width, y: 0 },
    { x: canvas.width, y: canvas.height },
    { x: 0, y: canvas.height },
  ];
  const steps: LinearOutline['steps'] = [];
  for (let i = 0; i < LINEAR_AREA_STEPS; i++) {
    const c = (i + 0.5) / LINEAR_AREA_STEPS;
    const area = clipPolygonAffine(frame, (p) => {
      const u = p.x / canvas.width;
      const v = p.y / canvas.height;
      const X = m[0] * u + m[1] * v + m[2];
      const Y = m[3] * u + m[4] * v + m[5];
      const Z = m[6] * u + m[7] * v + m[8];
      return (X - ax * Z) * dx + (Y - ay * Z) * dy - c * len2 * Z;
    });
    // the areas are nested, so what shows at step i is the stack of the areas i, i + 1, …:
    // each one takes 1 − α from (1 − opacity of what lies beyond it) to (1 − its own)
    const own = opacity * (1 - i / LINEAR_AREA_STEPS);
    const beyond = opacity * (1 - (i + 1) / LINEAR_AREA_STEPS);
    if (area.length > 2) steps.push({ area, opacity: 1 - (1 - own) / (1 - beyond) });
  }
  return { lines: [line(0), line(0.5), line(1)], steps };
}

/** False for an anchor-space point behind (or almost on) the horizon: it is nowhere on the canvas, so it gets no handle. */
export function anchorInReach(nx: number, ny: number, geom: GeometryParams, ow: number, oh: number): boolean {
  const persp = anchorPerspectiveMap(geom, ow, oh);
  return !persp || forwardWAt(persp, nx * ow, ny * oh) >= HANDLE_W_MIN;
}

/**
 * The anchor-space point at `radius` from (cx, cy) that lies level with it on
 * the canvas, to its right — where the rim handle sits, as it does without
 * perspective. A right side beyond the horizon gives the left one instead (w
 * is affine, so one of the two is in front whenever the centre is). Null
 * without perspective or with the centre itself out of reach.
 */
export function anchorPointBeside(cx: number, cy: number, radius: number, geom: GeometryParams, ow: number, oh: number): NormPoint | null {
  const persp = anchorPerspectiveMap(geom, ow, oh);
  if (!persp) return null;
  const qx = cx * ow;
  const qy = cy * oh;
  if (!anchorInReach(cx, cy, geom, ow, oh)) return null;
  // d(anchor)/du at the centre, up to the positive factor 1/Z; a line stays a
  // line under the map, so the whole radius in this direction stays level
  const m = persp.uvToAnchor;
  const ux = m[0] - qx * m[6];
  const uy = m[3] - qy * m[6];
  const step = (radius * Math.max(ow, oh)) / Math.hypot(ux, uy);
  const side = forwardWAt(persp, qx + ux * step, qy + uy * step) < HANDLE_W_MIN ? -1 : 1;
  return { x: (qx + side * ux * step) / ow, y: (qy + side * uy * step) / oh };
}

/**
 * outputToAnchor for a pointer, which can leave the canvas: past the plane's
 * horizon it is pulled toward the image centre (d = 1 there, and d is affine)
 * until d = POINTER_D_MIN, so a gesture always writes a real photo point.
 */
export function outputPointerToAnchor(nx: number, ny: number, geom: GeometryParams, ow: number, oh: number): NormPoint {
  const persp = anchorPerspectiveMap(geom, ow, oh);
  if (!persp) return outputToAnchor(nx, ny, geom, ow, oh);
  const m = persp.uvToAnchor;
  const d = m[6] * nx + m[7] * ny + m[8];
  if (d >= POINTER_D_MIN) return outputToAnchor(nx, ny, geom, ow, oh);
  const { crop } = geom;
  const ox = (0.5 - crop.x) / crop.w;
  const oy = (0.5 - crop.y) / crop.h;
  const t = (1 - POINTER_D_MIN) / (1 - d);
  return outputToAnchor(ox + (nx - ox) * t, oy + (ny - oy) * t, geom, ow, oh);
}

/** Anchor-space radius (÷ oriented max dim) of the circle around `c` through `p`, both anchor-space points. */
export function anchorRadiusThrough(c: NormPoint, p: NormPoint, ow: number, oh: number): number {
  return Math.hypot((p.x - c.x) * ow, (p.y - c.y) * oh) / Math.max(ow, oh);
}
