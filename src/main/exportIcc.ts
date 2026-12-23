/**
 * Export source image with an attach-only ICC profile
 * (docs/spec/features-next-2.md S0, docs/decisions/0007-export-icc-attach-only.md).
 *
 * The renderer hands main pixels that are ALREADY display-encoded in the
 * export color space. sharp's `withIccProfile` does not just attach a
 * profile: it runs `icc_transform(target, input_profile = processing
 * profile)`, where the processing profile is picked from the image's
 * interpretation — 'srgb' for 8-bit input, 'p3' for 16-bit ('rgb16') input
 * (sharp 0.35 src/pipeline.cc, `processingProfile`). So:
 *
 *  - sRGB: 8-bit input, sRGB → sRGB transform, which is the identity. This is
 *    the pre-S0 path, kept byte-for-byte.
 *  - Display P3: 8-bit input would be treated as sRGB and converted to P3 a
 *    second time ((255,0,0) became (234,51,34)). Widening the bytes to
 *    16-bit (v * 257, exact) makes sharp assume a P3 source, so the P3 → P3
 *    transform is the identity and the encoder's 16 → 8-bit reduction gives
 *    back the original bytes. Resizing then happens in 16-bit, which moves a
 *    resized pixel by at most 1/255 against an 8-bit resize.
 *
 * The P3 path depends on that sharp internal. src/main/imageExport.test.ts
 * pins it (PNG exact, JPEG equal to an untagged encode, resize within 1/255),
 * so a sharp upgrade that changes it fails the unit tier instead of silently
 * desaturating P3 exports again.
 */
import sharp, { type Sharp } from 'sharp';
import type { ExportColorSpace } from '../../shared/ipc';

/**
 * RGBA8 or RGB8 (tightly packed, `channels` bytes per pixel) → RGB16 with
 * every byte widened exactly (v * 257 maps 0..255 onto 0..65535, so
 * v16 >> 8 === v). Alpha is dropped.
 */
export function rgba8ToRgb16(src: Uint8Array, pixelCount: number, channels: 3 | 4 = 4): Uint16Array {
  const out = new Uint16Array(pixelCount * 3);
  for (let i = 0, o = 0, s = 0; i < pixelCount; i++, o += 3, s += channels) {
    out[o] = src[s]! * 257;
    out[o + 1] = src[s + 1]! * 257;
    out[o + 2] = src[s + 2]! * 257;
  }
  return out;
}

/**
 * A sharp pipeline over the renderer's RGBA8 pixels with the alpha removed,
 * set up so that a later `.withIccProfile(iccProfileName(colorSpace))` only
 * attaches the profile (see the module comment).
 */
export function exportSourceImage(
  data: ArrayBuffer,
  width: number,
  height: number,
  colorSpace: ExportColorSpace
): Sharp {
  if (colorSpace === 'p3') {
    const rgb16 = rgba8ToRgb16(new Uint8Array(data), width * height);
    return sharp(rgb16, { raw: { width, height, channels: 3 }, limitInputPixels: false });
  }
  return sharp(Buffer.from(data), { raw: { width, height, channels: 4 }, limitInputPixels: false }).removeAlpha();
}

/**
 * Same as exportSourceImage, over tightly packed RGB8 that is already in its
 * final size — the second stage of a sharpened Display P3 export
 * (imageExport.ts sharpens in 8-bit first, see exportSharpen.ts).
 */
export function exportSourceImageRgb8(
  rgb: Uint8Array,
  width: number,
  height: number,
  colorSpace: ExportColorSpace
): Sharp {
  if (colorSpace === 'p3') {
    return sharp(rgba8ToRgb16(rgb, width * height, 3), { raw: { width, height, channels: 3 }, limitInputPixels: false });
  }
  return sharp(rgb, { raw: { width, height, channels: 3 }, limitInputPixels: false });
}

/** sharp's built-in ICC profile name for a given export color space. */
export function iccProfileName(colorSpace: ExportColorSpace): string {
  return colorSpace === 'p3' ? 'p3' : 'srgb';
}

let srgbIcc: Promise<Uint8Array> | null = null;

/**
 * The bytes of sharp's built-in sRGB profile — the same profile
 * `withIccProfile('srgb')` embeds in an sRGB JPEG/PNG — read once from a
 * 1-pixel encode and cached. A 16-bit sRGB TIFF gets these bytes appended as
 * tag 34675 (tiffIccTag.ts), because sharp would convert 16-bit pixels from
 * P3 if asked to attach sRGB itself (see the module comment).
 */
export function srgbIccProfileBytes(): Promise<Uint8Array> {
  srgbIcc ??= sharp(Buffer.from([0, 0, 0]), { raw: { width: 1, height: 1, channels: 3 } })
    .withIccProfile('srgb')
    .png()
    .toBuffer()
    .then((png) => sharp(png).metadata())
    .then((meta) => {
      if (!meta.icc || meta.icc.length === 0) throw new Error("sharp's sRGB profile could not be read");
      return new Uint8Array(meta.icc);
    });
  srgbIcc.catch(() => {
    srgbIcc = null;
  });
  return srgbIcc;
}
