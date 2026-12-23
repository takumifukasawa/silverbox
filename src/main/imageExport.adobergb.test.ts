import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { adobeRgbIccProfileBytes } from './exportIcc';
import { sharpenParams } from './exportSharpen';
import { encodeExport } from './imageExport';
import type { ExportEncodeRequest, ExportExifMeta } from '../../shared/ipc';

// A1 (docs/spec/features-next-3.md): the AdobeRGB-compatible export only TAGS
// the renderer's pixels with assets/AdobeCompat-v2.icc, it never converts
// them. sharp's withIccProfile(file) would: (255,0,0) became (219,0,0).

const ICC = readFileSync(new URL('../../assets/AdobeCompat-v2.icc', import.meta.url));
const ICC_SHA256 = '60fb2adecacf82132db0b1c09b303316f3bbd9e2823e7ba096d01627d12d57c9';
const W = 160;
const H = 96;
const raw = { width: W, height: H, channels: 3 as const };

function noise(length: number, max: number): number[] {
  let s = 0x2545f491;
  return Array.from({ length }, () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) & max;
  });
}
const rgb8 = Uint8Array.from(noise(W * H * 3, 0xff));
rgb8.set([255, 0, 0, 0, 255, 0, 0, 0, 255]);
const rgb16 = Uint16Array.from(noise(W * H * 3, 0xffff));
rgb16.set([65535, 0, 0, 0, 65535, 0, 0, 0, 65535]);

const toRgba = (rgb: Uint8Array): Uint8Array => {
  const out = new Uint8Array((rgb.length / 3) * 4).fill(255);
  for (let i = 0, o = 0; i < rgb.length; i += 3, o += 4) out.set(rgb.subarray(i, i + 3), o);
  return out;
};

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sb-export-adobergb-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const meta: ExportExifMeta = { cameraMake: 'SONY', cameraModel: 'ILCE-7M4', isoSpeed: 200, shutter: 1 / 125, aperture: 4, focalLength: 50, timestampIso: '2024-05-06T07:08:09.000Z' };

async function exportTo(name: string, over: Partial<ExportEncodeRequest> = {}): Promise<string> {
  const tiff = name.endsWith('.tif');
  const outPath = join(dir, name);
  await encodeExport({
    data: tiff ? rgb16.slice().buffer : (toRgba(rgb8).buffer as ArrayBuffer),
    pixelFormat: tiff ? 'rgb16' : 'rgba8',
    width: W,
    height: H,
    outPath,
    quality: 90,
    maxDim: null,
    metadata: 'none',
    colorSpace: 'adobergb',
    ...over,
  });
  return outPath;
}

const stored8 = async (input: string | Buffer) => sharp(input, { ignoreIcc: true }).raw().toBuffer();
const stored16 = async (input: string) => {
  const b = await sharp(input, { ignoreIcc: true }).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
  return new Uint16Array(b.buffer, b.byteOffset, b.length / 2);
};
const iccOf = async (path: string) => (await sharp(path).metadata()).icc;

describe('AdobeRGB-compatible export', () => {
  it('ships the CC0 profile unmodified, and the encoder uses exactly those bytes', () => {
    expect(createHash('sha256').update(ICC).digest('hex')).toBe(ICC_SHA256);
    expect(ICC.equals(adobeRgbIccProfileBytes())).toBe(true);
  });

  it('PNG: stored pixels equal the renderer pixels exactly', async () => {
    const out = await exportTo('a.png');
    expect((await stored8(out)).equals(Buffer.from(rgb8))).toBe(true);
    expect((await iccOf(out))!.equals(ICC)).toBe(true);
    expect((await sharp(out).metadata()).depth).toBe('uchar');
  });

  it('JPEG: stored pixels equal an untagged JPEG of the same pixels', async () => {
    const out = await exportTo('a.jpg');
    const untagged = await sharp(rgb8, { raw }).jpeg({ quality: 90 }).toBuffer();
    expect((await stored8(out)).equals(await stored8(untagged))).toBe(true);
    expect((await iccOf(out))!.equals(ICC)).toBe(true);
  });

  it('16-bit TIFF: stored pixels equal the renderer pixels exactly', async () => {
    const out = await exportTo('a.tif');
    expect(await stored16(out)).toEqual(rgb16);
    expect((await iccOf(out))!.equals(ICC)).toBe(true);
    expect((await sharp(out).metadata()).depth).toBe('ushort');
  });

  it('resize and sharpen give the pixels an sRGB export stores: only the tag differs', async () => {
    for (const ext of ['png', 'jpg', 'tif']) {
      for (const [maxDim, sharpen] of [[60, 'none'], [null, 'high'], [60, 'standard']] as const) {
        const name = `${ext} ${maxDim} ${sharpen}`;
        const a = await exportTo(`rs-a.${ext}`, { maxDim, sharpen });
        const s = await exportTo(`rs-s.${ext}`, { maxDim, sharpen, colorSpace: 'srgb' });
        const read = ext === 'tif' ? stored16 : stored8;
        expect(await read(a), name).toEqual(await read(s));
        expect((await iccOf(a))!.equals(ICC), name).toBe(true);
      }
    }
    expect(sharpenParams('high')).not.toBeNull();
  });

  it('metadata, density and channels match an sRGB export of the same request', async () => {
    for (const ext of ['png', 'jpg', 'tif']) {
      for (const metadata of ['all', 'minimal', 'none'] as const) {
        const a = await sharp(await exportTo(`m-a.${ext}`, { metadata, meta })).metadata();
        const s = await sharp(await exportTo(`m-s.${ext}`, { metadata, meta, colorSpace: 'srgb' })).metadata();
        const pick = (m: typeof a) => ({ density: m.density, channels: m.channels, exif: m.exif?.toString('hex'), xmp: m.xmp?.toString('utf8'), orientation: m.orientation });
        expect(pick(a), `${ext} ${metadata}`).toEqual(pick(s));
      }
    }
  });

  it('a batch write leaves no temp file', async () => {
    await exportTo('batch.jpg', { noOverwrite: true });
    await exportTo('batch.tif', { noOverwrite: true });
    expect(readdirSync(dir).filter((n) => n.includes('.silverbox-tmp-'))).toEqual([]);
  });
});
