/**
 * Pure helpers behind GraphRenderer.renderToPixels16 (docs/spec/features-next-2.md
 * §G 2–5): plan the banded rgba16float readback and convert each band's
 * half-float rows to tightly packed 16-bit RGB. No GPU, no DOM — unit-tested
 * in readback16.test.ts.
 */

/** rgba16float: 4 channels × 2 bytes. */
export const RGBA16F_BYTES_PER_PIXEL = 8;
/** WebGPU's copyTextureToBuffer bytesPerRow alignment. */
export const COPY_BYTES_PER_ROW_ALIGNMENT = 256;
/**
 * Per-band readback buffer cap (spec §G 4): WebGPU's default maxBufferSize is
 * 256 MiB and a 33 MP rgba16float frame is 97.6% of it, so the frame is read
 * back in bands of whole rows instead.
 */
export const READBACK16_MAX_BAND_BYTES = 64 * 1024 * 1024;

export interface BandPlan {
  /** Padded row pitch in the readback buffer (multiple of 256). */
  bytesPerRow: number;
  /** Rows per full band; the last band may be shorter. */
  rowsPerBand: number;
  /** Size of the ONE readback buffer reused for every band. */
  bufferSize: number;
  bands: { y: number; rows: number }[];
}

/**
 * Split a `width`×`height` rgba16float readback into bands of whole rows,
 * each at most `maxBandBytes` (padded rows included). Throws when not even a
 * single padded row fits — never silently produces an oversized buffer.
 */
export function planBands(width: number, height: number, maxBandBytes = READBACK16_MAX_BAND_BYTES): BandPlan {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`readback16: invalid size ${width}x${height}`);
  }
  const bytesPerRow =
    Math.ceil((width * RGBA16F_BYTES_PER_PIXEL) / COPY_BYTES_PER_ROW_ALIGNMENT) * COPY_BYTES_PER_ROW_ALIGNMENT;
  const fit = Math.floor(maxBandBytes / bytesPerRow);
  if (fit < 1) {
    throw new Error(`readback16: one ${bytesPerRow}-byte row exceeds the ${maxBandBytes}-byte band cap`);
  }
  const rowsPerBand = Math.min(fit, height);
  const bands: { y: number; rows: number }[] = [];
  for (let y = 0; y < height; y += rowsPerBand) bands.push({ y, rows: Math.min(rowsPerBand, height - y) });
  return { bytesPerRow, rowsPerBand, bufferSize: bytesPerRow * rowsPerBand, bands };
}

/** Decode one IEEE 754 binary16 bit pattern to a JS number (NaN/±Inf/subnormals exact). */
export function halfBitsToFloat(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exp = (bits >> 10) & 0x1f;
  const frac = bits & 0x3ff;
  if (exp === 0) return sign * frac * 2 ** -24;
  if (exp === 0x1f) return frac ? NaN : sign * Infinity;
  return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

/** round(clamp(x, 0, 1) × 65535); NaN → 0. */
export function unitToU16(x: number): number {
  if (!(x > 0)) return 0; // NaN, negatives, -0
  if (x >= 1) return 65535;
  return Math.round(x * 65535);
}

let halfToU16Lut: Uint16Array | null = null;

/** 65536-entry half-bits → u16 table (128 KiB, built once). */
export function halfToU16Table(): Uint16Array {
  if (!halfToU16Lut) {
    const lut = new Uint16Array(65536);
    for (let b = 0; b < 65536; b++) lut[b] = unitToU16(halfBitsToFloat(b));
    halfToU16Lut = lut;
  }
  return halfToU16Lut;
}

/**
 * Convert `rows` padded rgba16float rows (raw half bits, `srcRowHalves`
 * u16 elements per row) into tightly packed RGB u16 at `out[outOffset…]`,
 * dropping alpha and the row padding.
 */
export function convertHalfRowsToRgb16(
  src: Uint16Array,
  srcRowHalves: number,
  width: number,
  rows: number,
  out: Uint16Array,
  outOffset: number
): void {
  const lut = halfToU16Table();
  let o = outOffset;
  for (let y = 0; y < rows; y++) {
    let i = y * srcRowHalves;
    for (let x = 0; x < width; x++, i += 4, o += 3) {
      out[o] = lut[src[i]!]!;
      out[o + 1] = lut[src[i + 1]!]!;
      out[o + 2] = lut[src[i + 2]!]!;
    }
  }
}
