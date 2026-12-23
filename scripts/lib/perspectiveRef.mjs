/**
 * Independent double-precision reference for the manual perspective
 * correction (docs/brief-bank/perspective.md, "式" and "マスクとスポット"),
 * for verify scripts that check the app's GPU output. Written from the
 * brief's formulas — deliberately NOT imported from the app's
 * perspective.ts / anchorSpace.ts, so a shared mistake cannot pass itself.
 *
 * All coordinates are oriented-frame px (after 90°/flip, before straighten
 * and crop): W×H, O = (W/2, H/2), crop normalized against W×H.
 *   inverse (output uv → anchor px): v = S·uv + t, d = 1 − k·v, q = O + rot(v/d, −a)
 *   forward (anchor px → output uv): r = rot(q − O, +a), w = 1 + k·r, p = O + r/w
 * with rot(x, y, θ) = (x·cos θ + y·sin θ, −x·sin θ + y·cos θ) and
 * k = −(κ/R)·(horizontal, vertical)/100, R = half the frame diagonal.
 */

/** κ from the brief. */
export const KAPPA = 0.5;

/** Oriented dims of a decoded W×H image under `orientation` (odd quarter turns swap). */
export function orientedDimsRef(width, height, orientation) {
  return (orientation?.quarterTurns ?? 0) % 2 === 1 ? { W: height, H: width } : { W: width, H: height };
}

/** Precomputed constants of one geometry state (`geometry` = the input node's GeometryParams). */
export function perspectiveFrameRef(geometry, srcWidth, srcHeight) {
  const { W, H } = orientedDimsRef(srcWidth, srcHeight, geometry.orientation);
  const R = Math.sqrt(W * W + H * H) / 2;
  const a = (geometry.angle * Math.PI) / 180;
  const p = geometry.perspective ?? { vertical: 0, horizontal: 0 };
  return {
    W,
    H,
    kx: (-(KAPPA / R) * p.horizontal) / 100,
    ky: (-(KAPPA / R) * p.vertical) / 100,
    c: Math.cos(a),
    s: Math.sin(a),
    crop: geometry.crop,
  };
}

/** Output-normalized uv → anchor px, or null at/behind the horizon (d ≤ 0). */
export function uvToAnchorRef(f, u, v) {
  const vx = f.crop.x * f.W + u * f.crop.w * f.W - f.W / 2;
  const vy = f.crop.y * f.H + v * f.crop.h * f.H - f.H / 2;
  const d = 1 - f.kx * vx - f.ky * vy;
  if (d <= 0) return null;
  const ux = vx / d;
  const uy = vy / d;
  return [f.W / 2 + ux * f.c - uy * f.s, f.H / 2 + ux * f.s + uy * f.c];
}

/** Anchor px → output-normalized uv, or null at/behind the horizon (w ≤ 0). */
export function anchorToUvRef(f, qx, qy) {
  const ux = qx - f.W / 2;
  const uy = qy - f.H / 2;
  const rx = ux * f.c + uy * f.s;
  const ry = -ux * f.s + uy * f.c;
  const w = 1 + f.kx * rx + f.ky * ry;
  if (w <= 0) return null;
  const px = f.W / 2 + rx / w;
  const py = f.H / 2 + ry / w;
  return [(px - f.crop.x * f.W) / (f.crop.w * f.W), (py - f.crop.y * f.H) / (f.crop.h * f.H)];
}

export function smoothstepRef(e0, e1, x) {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}

/** The radial-mask / spot falloff (maskNode.ts's formula, restated). */
export function radialFalloffRef(dist, radius, feather) {
  const e0 = radius * (1 - feather);
  const e1 = Math.max(radius, e0 + 0.0001);
  return 1 - smoothstepRef(e0, e1, dist);
}

/** A stored (anchor-space) radial or linear mask shape evaluated at anchor px (ax, ay). */
export function maskWeightRef(f, shape, ax, ay) {
  let v;
  if (shape.type === 'radial') {
    v = radialFalloffRef(Math.hypot(ax - shape.cx * f.W, ay - shape.cy * f.H), shape.radius * Math.max(f.W, f.H), shape.feather);
  } else {
    const x0 = shape.x0 * f.W;
    const y0 = shape.y0 * f.H;
    const dx = shape.x1 * f.W - x0;
    const dy = shape.y1 * f.H - y0;
    const t = ((ax - x0) * dx + (ay - y0) * dy) / Math.max(dx * dx + dy * dy, 0.0001);
    const b0 = 0.5 - shape.feather * 0.5;
    v = 1 - smoothstepRef(b0, Math.max(b0 + 0.0001, 0.5 + shape.feather * 0.5), t);
  }
  return shape.invert ? 1 - v : v;
}

/** Exact sRGB EOTF (encoded 0..1 → linear). */
export function srgbDecodeRef(e) {
  return e <= 0.04045 ? e / 12.92 : Math.pow((e + 0.055) / 1.055, 2.4);
}
