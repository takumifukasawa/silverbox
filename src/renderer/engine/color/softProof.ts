/**
 * Soft proof (docs/spec/features-next-3.md W5): the preview clipped to the
 * color space an export would use, with the pixels that do not fit painted in
 * a warning color. A display mode only: exports, histogram and scopes never
 * run this shader.
 *
 * The canvas is sRGB, so a P3 proof cannot show the colors between the two
 * gamuts: they are clipped a second time on the way to the screen. What the
 * export will hold is what `fsReadback` returns, in the proofed space itself.
 */
import type { ExportColorSpace } from '../../../../shared/ipc';
import { WGSL_SRGB_ENCODE } from '../graph/wgslCommon';
import { srgbEncode } from './srgb';
import { WGSL_P3_TO_SRGB, WGSL_WORK_TO_P3, WGSL_WORK_TO_SRGB, WORK_TO_P3, WORK_TO_SRGB } from './workingSpace';

export type ProofSpace = Extract<ExportColorSpace, 'srgb' | 'p3'>;

export interface ProofView {
  space: ProofSpace;
  /** Paint the pixels outside the space with GAMUT_WARNING_COLOR. */
  gamutWarning: boolean;
}

/** Encoded sRGB. Magenta: the mask overlay is already red, and red flowers are what most often leaves sRGB. */
export const GAMUT_WARNING_COLOR = [1, 0, 1] as const;

/**
 * How far outside [0,1] a linear channel may lie without a warning: what one
 * 8-bit code is worth at that end of the sRGB curve (its slope is 12.92 at 0
 * and 1.055/2.4 at 1). A smaller clip changes no visible pixel, and the
 * rounded matrices and half-float textures alone cause some.
 */
export const GAMUT_TOLERANCE_LOW = 1 / 255 / 12.92;
export const GAMUT_TOLERANCE_HIGH = 2.4 / 1.055 / 255;

/**
 * The proof fragment stage; the renderer adds its fullscreen `vs`. `fs` draws to the sRGB canvas; `fsReadback`
 * returns the proofed pixel encoded in its own space (the export's matrix,
 * clip and curve), with alpha 1 where the pixel is outside it, else 0.
 *
 * outOfGamut first scales a color brighter than 1 down to 1, keeping its hue:
 * a blown neutral highlight clips to white in every space, which is exposure
 * (the histogram's clip counter), not gamut.
 */
export function softProofShader({ space, gamutWarning }: ProofView): string {
  return /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
${WGSL_SRGB_ENCODE}
fn toProof(rgb: vec3f) -> vec3f {
  return ${space === 'p3' ? WGSL_WORK_TO_P3 : WGSL_WORK_TO_SRGB} * rgb;
}

fn outOfGamut(rgb: vec3f) -> bool {
  let t = toProof(rgb / max(1.0, max(rgb.r, max(rgb.g, rgb.b))));
  return any(t < vec3f(${-GAMUT_TOLERANCE_LOW})) || any(t > vec3f(${1 + GAMUT_TOLERANCE_HIGH}));
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let rgb = textureLoad(src, vec2i(pos.xy), 0).rgb;
  let s = clamp(toProof(rgb), vec3f(0.0), vec3f(1.0));
  ${gamutWarning ? `if (outOfGamut(rgb)) { return vec4f(vec3f(${GAMUT_WARNING_COLOR.map((v) => v.toFixed(1)).join(', ')}), 1.0); }` : ''}
  return vec4f(srgbEncode(${space === 'p3' ? `clamp(${WGSL_P3_TO_SRGB} * s, vec3f(0.0), vec3f(1.0))` : 's'}), 1.0);
}

@fragment
fn fsReadback(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let rgb = textureLoad(src, vec2i(pos.xy), 0).rgb;
  let s = clamp(toProof(rgb), vec3f(0.0), vec3f(1.0));
  return vec4f(srgbEncode(s), select(0.0, 1.0, outOfGamut(rgb)));
}
`;
}

/** CPU mirror of `fsReadback` for one linear working color. */
export function proofPixel(
  rgb: readonly [number, number, number],
  space: ProofSpace
): { encoded: [number, number, number]; outOfGamut: boolean } {
  const m = space === 'p3' ? WORK_TO_P3 : WORK_TO_SRGB;
  const toProof = (v: readonly number[]) => m.map((row) => row[0] * v[0]! + row[1] * v[1]! + row[2] * v[2]!);
  const peak = Math.max(1, ...rgb);
  return {
    encoded: toProof(rgb).map(srgbEncode) as [number, number, number],
    outOfGamut: toProof(rgb.map((v) => v / peak)).some((v) => v < -GAMUT_TOLERANCE_LOW || v > 1 + GAMUT_TOLERANCE_HIGH),
  };
}
