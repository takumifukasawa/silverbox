/**
 * The Adobe RGB (1998) transfer curve, for the AdobeRGB-compatible export
 * (docs/spec/features-next-3.md A1). Unlike sRGB it is a pure power with no
 * linear toe. The matrix is workingSpace.ts's WORK_TO_ADOBERGB.
 */
import { WORK_TO_ADOBERGB } from './workingSpace';

/** 563/256: the exponent of the specification and of assets/AdobeCompat-v2.icc's curves (not 2.2). */
export const ADOBE_RGB_GAMMA = 2.19921875;

/** Linear [0,1] → encoded [0,1], clamped. */
export function adobeRgbEncode(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return Math.pow(v, 1 / ADOBE_RGB_GAMMA);
}

/** WGSL copy of adobeRgbEncode; the input is already clamped to [0,1]. */
export const WGSL_ADOBERGB_ENCODE = /* wgsl */ `
fn adobeRgbEncode(c: vec3f) -> vec3f {
  return pow(c, vec3f(1.0 / ${ADOBE_RGB_GAMMA}));
}
`;

/** CPU reference of the export exit: linear working color → the 8-bit pixel an AdobeRGB export stores. */
export function workToAdobeRgb8(rgb: readonly [number, number, number]): [number, number, number] {
  const channel = (row: readonly [number, number, number]) =>
    Math.round(adobeRgbEncode(row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2]) * 255);
  return [channel(WORK_TO_ADOBERGB[0]), channel(WORK_TO_ADOBERGB[1]), channel(WORK_TO_ADOBERGB[2])];
}
