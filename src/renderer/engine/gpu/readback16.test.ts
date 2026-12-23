import { describe, expect, it } from 'vitest';
import {
  READBACK16_MAX_BAND_BYTES,
  convertHalfRowsToRgb16,
  halfBitsToFloat,
  planBands,
  unitToU16,
} from './readback16';

describe('planBands', () => {
  it('pads bytesPerRow to 256 and keeps every buffer within the cap', () => {
    const p = planBands(7008, 4672);
    expect(p.bytesPerRow).toBe(Math.ceil((7008 * 8) / 256) * 256);
    expect(p.bytesPerRow % 256).toBe(0);
    expect(p.bufferSize).toBeLessThanOrEqual(READBACK16_MAX_BAND_BYTES);
    expect(p.bands.reduce((s, b) => s + b.rows, 0)).toBe(4672);
    expect(p.bands.length).toBeGreaterThan(1);
  });

  it('pads a width whose row is not a multiple of 256 bytes', () => {
    const p = planBands(33, 2); // 264 bytes → 512
    expect(p.bytesPerRow).toBe(512);
    expect(p.bands).toEqual([{ y: 0, rows: 2 }]);
    expect(p.bufferSize).toBe(1024);
  });

  it('ends with a short last band', () => {
    const p = planBands(32, 10, 256 * 3); // 3 rows per band
    expect(p.rowsPerBand).toBe(3);
    expect(p.bands).toEqual([
      { y: 0, rows: 3 },
      { y: 3, rows: 3 },
      { y: 6, rows: 3 },
      { y: 9, rows: 1 },
    ]);
    expect(p.bufferSize).toBe(256 * 3);
  });

  it('never sizes the buffer beyond the image', () => {
    const p = planBands(10, 4);
    expect(p.rowsPerBand).toBe(4);
    expect(p.bufferSize).toBe(256 * 4);
  });

  it('throws when one row exceeds the cap or the size is invalid', () => {
    expect(() => planBands(100, 10, 512)).toThrow(/exceeds/);
    expect(() => planBands(0, 10)).toThrow(/invalid/);
    expect(() => planBands(10.5, 10)).toThrow(/invalid/);
  });
});

describe('half → u16', () => {
  it('decodes binary16 bit patterns', () => {
    expect(halfBitsToFloat(0x0000)).toBe(0);
    expect(halfBitsToFloat(0x3c00)).toBe(1);
    expect(halfBitsToFloat(0x3800)).toBe(0.5);
    expect(halfBitsToFloat(0xbc00)).toBe(-1);
    expect(halfBitsToFloat(0x0001)).toBe(2 ** -24);
    expect(halfBitsToFloat(0x7c00)).toBe(Infinity);
    expect(halfBitsToFloat(0xfc00)).toBe(-Infinity);
    expect(halfBitsToFloat(0x7e00)).toBeNaN();
    expect(halfBitsToFloat(0x3bff)).toBe(1 - 2 ** -11);
  });

  it('rounds clamp(x,0,1)*65535 with NaN → 0', () => {
    expect(unitToU16(0)).toBe(0);
    expect(unitToU16(1)).toBe(65535);
    expect(unitToU16(0.5)).toBe(32768);
    expect(unitToU16(-0.25)).toBe(0);
    expect(unitToU16(1.5)).toBe(65535);
    expect(unitToU16(NaN)).toBe(0);
    expect(unitToU16(Infinity)).toBe(65535);
    expect(unitToU16(-Infinity)).toBe(0);
  });

  it('converts padded RGBA rows to packed RGB, dropping alpha and padding', () => {
    // 2 px wide, 2 rows, 12 halves per row (8 data + 4 padding)
    const stride = 12;
    const src = new Uint16Array(stride * 2).fill(0x3c00); // padding/alpha = 1.0 (must be ignored)
    const px = [
      [0x0000, 0x3800, 0x3c00], // 0, 0.5, 1
      [0x7e00, 0x7c00, 0xfc00], // NaN, +Inf, -Inf
      [0xbc00, 0x4000, 0x3bff], // -1, 2, 1-2^-11
      [0x0001, 0x3555, 0x2e66], // subnormal, ~0.333, ~0.1
    ];
    px.forEach((rgb, i) => {
      const y = Math.floor(i / 2);
      const x = i % 2;
      src.set(rgb, y * stride + x * 4);
      src[y * stride + x * 4 + 3] = 0x1234;
    });
    const out = new Uint16Array(2 + 2 * 2 * 3).fill(7);
    convertHalfRowsToRgb16(src, stride, 2, 2, out, 2);
    expect(out[0]).toBe(7);
    expect(out[1]).toBe(7);
    expect(Array.from(out.subarray(2))).toEqual([
      0, 32768, 65535,
      0, 65535, 0,
      0, 65535, Math.round((1 - 2 ** -11) * 65535),
      Math.round(2 ** -24 * 65535), Math.round(halfBitsToFloat(0x3555) * 65535), Math.round(halfBitsToFloat(0x2e66) * 65535),
    ]);
  });
});
