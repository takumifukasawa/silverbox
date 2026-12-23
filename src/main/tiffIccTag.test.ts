import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import {
  TIFF_MAX_OFFSET,
  TIFF_TAG_ICC_PROFILE,
  appendIccProfileTag,
  parseIfd0,
  parseTiffHeader,
  planIccAppend,
} from './tiffIccTag';

let dir = '';
let srgbIcc: Uint8Array;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sb-tifficc-'));
  const png = await sharp(Buffer.from([1, 2, 3]), { raw: { width: 1, height: 1, channels: 3 } }).withIccProfile('srgb').png().toBuffer();
  srgbIcc = new Uint8Array((await sharp(png).metadata()).icc!);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * A minimal uncompressed 8-bit RGB TIFF, written by hand so both byte orders
 * are covered (sharp/libtiff only write the host's order). One byte of
 * padding after the pixels makes the file size odd or even as asked.
 */
function handTiff(littleEndian: boolean, oddSize: boolean): Uint8Array {
  const W = 3;
  const H = 2;
  const pixels = Uint8Array.from({ length: W * H * 3 }, (_, i) => (i * 37 + 11) & 0xff);
  const entries: [number, number, number, number][] = [
    // tag, type, count, value (SHORT values sit in the first 2 bytes)
    [256, 3, 1, W],
    [257, 3, 1, H],
    [258, 3, 3, 0], // BitsPerSample: offset patched below
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, 1, 0], // StripOffsets: patched below
    [277, 3, 1, 3],
    [278, 3, 1, H],
    [279, 4, 1, pixels.length],
  ];
  const ifdOffset = 8;
  const ifdLen = 2 + entries.length * 12 + 4;
  const bpsOffset = ifdOffset + ifdLen;
  const pixOffset = bpsOffset + 6;
  entries[2]![3] = bpsOffset;
  entries[5]![3] = pixOffset;
  let total = pixOffset + pixels.length;
  if ((total & 1) !== (oddSize ? 1 : 0)) total++;
  const buf = new Uint8Array(total);
  const dv = new DataView(buf.buffer);
  buf[0] = buf[1] = littleEndian ? 0x49 : 0x4d;
  dv.setUint16(2, 42, littleEndian);
  dv.setUint32(4, ifdOffset, littleEndian);
  dv.setUint16(ifdOffset, entries.length, littleEndian);
  entries.forEach(([tag, type, count, value], i) => {
    const o = ifdOffset + 2 + i * 12;
    dv.setUint16(o, tag, littleEndian);
    dv.setUint16(o + 2, type, littleEndian);
    dv.setUint32(o + 4, count, littleEndian);
    if (type === 3 && count === 1) dv.setUint16(o + 8, value, littleEndian);
    else dv.setUint32(o + 8, value, littleEndian);
  });
  dv.setUint32(ifdOffset + 2 + entries.length * 12, 0, littleEndian);
  for (let i = 0; i < 3; i++) dv.setUint16(bpsOffset + i * 2, 8, littleEndian);
  buf.set(pixels, pixOffset);
  return buf;
}

function readIfd0(file: Uint8Array) {
  const { littleEndian, ifd0Offset } = parseTiffHeader(file.subarray(0, 8), file.length);
  return parseIfd0(file.subarray(ifd0Offset), littleEndian, ifd0Offset, file.length);
}

function tagsOf(file: Uint8Array): number[] {
  const ifd = readIfd0(file);
  return ifd.entries.map((e) => new DataView(e.buffer, e.byteOffset, 12).getUint16(0, ifd.littleEndian));
}

async function storedPixels(path: string, depth: 'uchar' | 'ushort'): Promise<Uint8Array> {
  const img = sharp(path, { ignoreIcc: true });
  const buf = depth === 'ushort' ? await img.toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer() : await img.raw().toBuffer();
  return new Uint8Array(buf);
}

describe('appendIccProfileTag', () => {
  for (const littleEndian of [true, false]) {
    for (const oddSize of [true, false]) {
      it(`${littleEndian ? 'II' : 'MM'}, ${oddSize ? 'odd' : 'even'} file size: profile readable, pixels and old bytes unchanged`, async () => {
        const original = handTiff(littleEndian, oddSize);
        expect(original.length & 1).toBe(oddSize ? 1 : 0);
        const path = join(dir, `hand-${littleEndian ? 'le' : 'be'}-${oddSize ? 'odd' : 'even'}.tif`);
        writeFileSync(path, original);
        const before = await storedPixels(path, 'uchar');
        await appendIccProfileTag(path, srgbIcc);
        const after = new Uint8Array(readFileSync(path));

        // Only the header's IFD0 offset changed below the old end of the file.
        expect(Buffer.compare(after.subarray(0, 4), original.subarray(0, 4))).toBe(0);
        expect(Buffer.compare(after.subarray(8, original.length), original.subarray(8))).toBe(0);
        // The new IFD0 sits after the old end, word aligned, and is the last thing in the file.
        const ifd = readIfd0(after);
        expect(ifd.littleEndian).toBe(littleEndian);
        expect(ifd.offset).toBeGreaterThanOrEqual(original.length);
        expect(ifd.offset % 2).toBe(0);
        expect(ifd.offset + 2 + ifd.entries.length * 12 + 4).toBe(after.length);
        // Sorted, one new entry, ICC value word aligned.
        const tags = tagsOf(after);
        expect(tags).toEqual([...tags].sort((a, b) => a - b));
        expect(tags).toEqual([256, 257, 258, 259, 262, 273, 277, 278, 279, TIFF_TAG_ICC_PROFILE]);
        const iccEntry = new DataView(ifd.entries.at(-1)!.buffer, ifd.entries.at(-1)!.byteOffset, 12);
        expect(iccEntry.getUint16(2, littleEndian)).toBe(7);
        expect(iccEntry.getUint32(4, littleEndian)).toBe(srgbIcc.length);
        expect(iccEntry.getUint32(8, littleEndian) % 2).toBe(0);

        const meta = await sharp(path).metadata();
        expect(Buffer.compare(meta.icc!, Buffer.from(srgbIcc))).toBe(0);
        expect(await storedPixels(path, 'uchar')).toEqual(before);
      });
    }
  }

  it('a 16-bit deflate + predictor TIFF from sharp keeps every value', async () => {
    const W = 64;
    const H = 48;
    const px = Uint16Array.from({ length: W * H * 3 }, (_, i) => (i * 7919) & 0xffff);
    const path = join(dir, 'sharp16.tif');
    await sharp(px, { raw: { width: W, height: H, channels: 3 } })
      .toColourspace('rgb16')
      .tiff({ compression: 'deflate', predictor: 'horizontal' })
      .toFile(path);
    await appendIccProfileTag(path, srgbIcc);
    const meta = await sharp(path).metadata();
    expect(meta.depth).toBe('ushort');
    expect(Buffer.compare(meta.icc!, Buffer.from(srgbIcc))).toBe(0);
    const back = await storedPixels(path, 'ushort');
    expect(new Uint16Array(back.buffer, back.byteOffset, back.length / 2)).toEqual(px);
  });

  it('refuses a second profile and leaves the file untouched', async () => {
    const path = join(dir, 'twice.tif');
    writeFileSync(path, handTiff(true, false));
    await appendIccProfileTag(path, srgbIcc);
    const once = readFileSync(path);
    await expect(appendIccProfileTag(path, srgbIcc)).rejects.toThrow(/already carries an ICC profile/);
    expect(Buffer.compare(readFileSync(path), once)).toBe(0);
  });

  it('refuses BigTIFF, a bad header, an IFD0 outside the file and a truncated IFD0 before writing', async () => {
    const good = handTiff(true, false);
    const cases: [string, (b: Uint8Array) => void, RegExp][] = [
      ['bigtiff', (b) => new DataView(b.buffer).setUint16(2, 43, true), /BigTIFF/],
      ['magic', (b) => new DataView(b.buffer).setUint16(2, 41, true), /bad magic/],
      ['order', (b) => (b[0] = 0x58), /byte order/],
      ['offset', (b) => new DataView(b.buffer).setUint32(4, b.length + 10, true), /outside the file/],
      ['count', (b) => new DataView(b.buffer).setUint16(8, 5000, true), /past the end/],
    ];
    for (const [name, mutate, error] of cases) {
      const bytes = good.slice();
      mutate(bytes);
      const path = join(dir, `bad-${name}.tif`);
      writeFileSync(path, bytes);
      await expect(appendIccProfileTag(path, srgbIcc), name).rejects.toThrow(error);
      expect(Buffer.compare(readFileSync(path), Buffer.from(bytes)), name).toBe(0);
    }
    const short = join(dir, 'short.tif');
    writeFileSync(short, Uint8Array.from([0x49, 0x49, 42, 0]));
    await expect(appendIccProfileTag(short, srgbIcc)).rejects.toThrow(/too short/);
  });

  it('refuses an append that would pass 2 GiB − 1', () => {
    const file = handTiff(true, false);
    const ifd = readIfd0(file);
    const fits = TIFF_MAX_OFFSET - srgbIcc.length - (2 + (ifd.entries.length + 1) * 12 + 4) - 1;
    expect(() => planIccAppend(ifd, fits - (fits & 1), srgbIcc)).not.toThrow();
    expect(() => planIccAppend(ifd, 0x7fffff00, srgbIcc)).toThrow(/32-bit TIFF offsets/);
    expect(() => planIccAppend(ifd, 0xfffffff0, srgbIcc)).toThrow(/32-bit TIFF offsets/);
  });

  it('refuses an empty profile', () => {
    const file = handTiff(false, true);
    expect(() => planIccAppend(readIfd0(file), file.length, new Uint8Array(0))).toThrow(/empty/);
  });
});
