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
 * plain rotation). The passes themselves never use these helpers under
 * perspective — buildPlan hands the stored anchor-space shapes plus the
 * matrices to the `-persp` shaders (maskNode.ts / spotsNode.ts), which
 * evaluate every pixel in anchor space.
 */
import { rot } from './cropFit';
import type { GeometryParams } from './graphDoc';
import type { MaskShape } from './maskNode';
import { perspectiveUvToAnchorMatrix, PERSPECTIVE_W_MIN, type Mat3 } from './perspective';
import type { Spot } from './spotsNode';

const DEG = Math.PI / 180;

export interface NormPoint {
  x: number;
  y: number;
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
  // Inline rather than graphDoc's isIdentityPerspective: graphDoc imports this
  // module, and a value import back would make the two a cycle.
  const p = geom.perspective;
  return (!p || (p.vertical === 0 && p.horizontal === 0)) && geom.angle === 0 && c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1;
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
  const p = geom.perspective;
  if (!p || (p.vertical === 0 && p.horizontal === 0)) return null;
  const uvToAnchor = perspectiveUvToAnchorMatrix(
    { W: ow, H: oh, angle: geom.angle, horizontal: p.horizontal, vertical: p.vertical },
    geom.crop
  );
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
