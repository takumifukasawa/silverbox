/**
 * Blend modes for the blend node (docs/spec/features-next-2.md §E).
 *
 * `a` is the backdrop (Cb), `b` the source (Cs). 'normal' keeps the plain
 * linear `mix(a, b, t)` the blend node always had (bit-exact — the shaders
 * take a separate branch for it). Every other mode clamps both inputs to
 * 0..1 in the working space, encodes them with the exact sRGB curve, applies
 * the W3C Compositing and Blending Level 1 formula B(Cb, Cs), decodes the
 * result back to linear and then mixes `mix(a, decoded, t)` against the
 * ORIGINAL (unclamped) `a` — so amount 0 is `a` for every mode and `a`'s
 * values above 1 are only lost in proportion to the amount.
 *
 * The non-separable modes (color, luminosity) use the pipeline's own luma
 * weights (WORKING_LUMA) in Lum() instead of the W3C 0.3/0.59/0.11.
 *
 * One WGSL source (WGSL_BLEND_MODES) feeds both the unmasked and the masked
 * blend shader; `blendModeRgb` below is its CPU mirror with the same
 * constants and operation order.
 */
import { WGSL_WORKING_LUMA } from '../color/workingSpace';
import { srgbDecode, srgbEncode } from '../color/srgb';
import { WGSL_SRGB_DECODE, WGSL_SRGB_ENCODE, lumaCpu } from './wgslCommon';

/** Stored in GraphNode.blendMode; the index is the code packed into the blend uniform's .y. */
export const BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'soft-light',
  'hard-light',
  'darken',
  'lighten',
  'color',
  'luminosity',
] as const;

export type BlendMode = (typeof BLEND_MODES)[number];

export function isBlendMode(v: unknown): v is BlendMode {
  return typeof v === 'string' && (BLEND_MODES as readonly string[]).includes(v);
}

/**
 * Uniform code for a stored mode string. Absent, 'normal' and any string this
 * build does not know (a newer build's mode) all render as normal (0).
 */
export function blendModeCode(mode: string | undefined): number {
  const i = mode === undefined ? -1 : (BLEND_MODES as readonly string[]).indexOf(mode);
  return i < 0 ? 0 : i;
}

/**
 * Guard for ClipColor's divisions: the denominators are (L - n) and (x - L),
 * which are > 0 whenever the clip branch is taken except for float rounding
 * of a gray color — keep them away from zero.
 */
const CLIP_EPS = 1e-6;

/**
 * WGSL helpers: `blendModeRgb(a, b, mode)` returns the linear-light blended
 * color for a non-normal mode code (1..9). Needs srgbEncode/srgbDecode, which
 * this snippet includes.
 */
export const WGSL_BLEND_MODES = /* wgsl */ `
${WGSL_SRGB_ENCODE}
${WGSL_SRGB_DECODE}

fn bmLum(c: vec3f) -> f32 {
  return dot(c, ${WGSL_WORKING_LUMA});
}

fn bmClipColor(c: vec3f) -> vec3f {
  let l = bmLum(c);
  let n = min(min(c.x, c.y), c.z);
  let x = max(max(c.x, c.y), c.z);
  var r = c;
  if (n < 0.0) {
    r = l + ((r - l) * l) / max(l - n, ${CLIP_EPS});
  }
  if (x > 1.0) {
    r = l + ((r - l) * (1.0 - l)) / max(x - l, ${CLIP_EPS});
  }
  return r;
}

fn bmSetLum(c: vec3f, l: f32) -> vec3f {
  let d = l - bmLum(c);
  return bmClipColor(c + d);
}

fn bmScreen1(cb: f32, cs: f32) -> f32 {
  return cb + cs - cb * cs;
}

fn bmHardLight1(cb: f32, cs: f32) -> f32 {
  if (cs <= 0.5) {
    return cb * (2.0 * cs);
  }
  return bmScreen1(cb, 2.0 * cs - 1.0);
}

fn bmSoftLight1(cb: f32, cs: f32) -> f32 {
  if (cs <= 0.5) {
    return cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb);
  }
  var d: f32;
  if (cb <= 0.25) {
    d = ((16.0 * cb - 12.0) * cb + 4.0) * cb;
  } else {
    d = sqrt(cb);
  }
  return cb + (2.0 * cs - 1.0) * (d - cb);
}

fn bmSeparable1(cb: f32, cs: f32, mode: u32) -> f32 {
  switch mode {
    case 1u: { return cb * cs; }
    case 2u: { return bmScreen1(cb, cs); }
    case 3u: { return bmHardLight1(cs, cb); }
    case 4u: { return bmSoftLight1(cb, cs); }
    case 5u: { return bmHardLight1(cb, cs); }
    case 6u: { return min(cb, cs); }
    case 7u: { return max(cb, cs); }
    default: { return cs; }
  }
}

fn blendModeRgb(a: vec3f, b: vec3f, mode: u32) -> vec3f {
  let cb = srgbEncode(clamp(a, vec3f(0.0), vec3f(1.0)));
  let cs = srgbEncode(clamp(b, vec3f(0.0), vec3f(1.0)));
  var r: vec3f;
  if (mode == 8u) {
    r = bmSetLum(cs, bmLum(cb));
  } else if (mode == 9u) {
    r = bmSetLum(cb, bmLum(cs));
  } else {
    r = vec3f(bmSeparable1(cb.x, cs.x, mode), bmSeparable1(cb.y, cs.y, mode), bmSeparable1(cb.z, cs.z, mode));
  }
  return srgbDecode(clamp(r, vec3f(0.0), vec3f(1.0)));
}
`;

// --- CPU mirror ---------------------------------------------------------------

type Rgb3 = [number, number, number];

const clamp01 = (v: number): number => Math.min(Math.max(v, 0), 1);

function clipColor(c: Rgb3): Rgb3 {
  const l = lumaCpu(c[0], c[1], c[2]);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  let r: Rgb3 = [c[0], c[1], c[2]];
  if (n < 0) {
    const den = Math.max(l - n, CLIP_EPS);
    r = [l + ((r[0] - l) * l) / den, l + ((r[1] - l) * l) / den, l + ((r[2] - l) * l) / den];
  }
  if (x > 1) {
    const den = Math.max(x - l, CLIP_EPS);
    r = [l + ((r[0] - l) * (1 - l)) / den, l + ((r[1] - l) * (1 - l)) / den, l + ((r[2] - l) * (1 - l)) / den];
  }
  return r;
}

function setLum(c: Rgb3, l: number): Rgb3 {
  const d = l - lumaCpu(c[0], c[1], c[2]);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
}

const screen1 = (cb: number, cs: number): number => cb + cs - cb * cs;

function hardLight1(cb: number, cs: number): number {
  if (cs <= 0.5) return cb * (2 * cs);
  return screen1(cb, 2 * cs - 1);
}

function softLight1(cb: number, cs: number): number {
  if (cs <= 0.5) return cb - (1 - 2 * cs) * cb * (1 - cb);
  const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
  return cb + (2 * cs - 1) * (d - cb);
}

function separable1(cb: number, cs: number, mode: number): number {
  switch (mode) {
    case 1:
      return cb * cs;
    case 2:
      return screen1(cb, cs);
    case 3:
      return hardLight1(cs, cb); // overlay = HardLight(Cs, Cb)
    case 4:
      return softLight1(cb, cs);
    case 5:
      return hardLight1(cb, cs);
    case 6:
      return Math.min(cb, cs);
    case 7:
      return Math.max(cb, cs);
    default:
      return cs;
  }
}

/**
 * W3C B(Cb, Cs) on sRGB-encoded 0..1 values (no transfer curve) — exported
 * for the known-value unit tests.
 */
export function blendModeEncoded(cb: Rgb3, cs: Rgb3, mode: number): Rgb3 {
  if (mode === 8) return setLum(cs, lumaCpu(cb[0], cb[1], cb[2]));
  if (mode === 9) return setLum(cb, lumaCpu(cs[0], cs[1], cs[2]));
  return [separable1(cb[0], cs[0], mode), separable1(cb[1], cs[1], mode), separable1(cb[2], cs[2], mode)];
}

/** CPU mirror of WGSL `blendModeRgb` (linear in, linear out) for a non-normal mode code. */
export function blendModeRgb(a: Rgb3, b: Rgb3, mode: number): Rgb3 {
  const cb: Rgb3 = [srgbEncode(clamp01(a[0])), srgbEncode(clamp01(a[1])), srgbEncode(clamp01(a[2]))];
  const cs: Rgb3 = [srgbEncode(clamp01(b[0])), srgbEncode(clamp01(b[1])), srgbEncode(clamp01(b[2]))];
  const r = blendModeEncoded(cb, cs, mode);
  return [srgbDecode(clamp01(r[0])), srgbDecode(clamp01(r[1])), srgbDecode(clamp01(r[2]))];
}
