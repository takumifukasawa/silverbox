import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { encodeExport } from './imageExport';
import { srgbIccProfileBytes } from './exportIcc';
import { parseIfd0, parseTiffHeader, TIFF_TAG_ICC_PROFILE } from './tiffIccTag';
import type { ExportEncodeRequest, ExportExifMeta } from '../../shared/ipc';

// 16-bit TIFF export (docs/spec/features-next-2.md G1/G5–G8).

const W = 320;
const H = 200;

/** A smooth diagonal ramp per channel plus a little texture: thousands of distinct values, most not multiples of 257. */
function testPixels(): Uint16Array {
  const px = new Uint16Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const t = (x + y * W) / (W * H - 1);
      px[i] = Math.round(t * 65535);
      px[i + 1] = Math.round((1 - t) * 65535);
      px[i + 2] = (Math.round(t * 60000) + ((x * 7 + y * 13) % 97) * 41) & 0xffff;
    }
  }
  return px;
}

const META: ExportExifMeta = { cameraMake: 'SONY', cameraModel: 'ILCE-7M4', isoSpeed: 200, shutter: 1 / 125, aperture: 4, focalLength: 50, timestampIso: '2024-05-06T07:08:09.000Z' };

let dir = '';
const px = testPixels();

function request(name: string, over: Partial<ExportEncodeRequest> = {}): ExportEncodeRequest {
  return {
    data: px.slice().buffer,
    pixelFormat: 'rgb16',
    width: W,
    height: H,
    outPath: join(dir, name),
    quality: 90,
    maxDim: null,
    metadata: 'none',
    colorSpace: 'srgb',
    ...over,
  };
}

/** Stored 16-bit samples, ignoring any embedded profile. */
async function stored16(input: string | Buffer): Promise<Uint16Array> {
  const buf = await sharp(input, { ignoreIcc: true }).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
  return new Uint16Array(buf.buffer, buf.byteOffset, buf.length / 2);
}

function maxDiff(a: Uint16Array, b: Uint16Array): number {
  expect(a.length).toBe(b.length);
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!));
  return m;
}

/** IFD0 tag → first SHORT/LONG value (enough for the scalar tags checked here). */
function ifd0Tags(path: string): Map<number, number> {
  const file = new Uint8Array(readFileSync(path));
  const { littleEndian, ifd0Offset } = parseTiffHeader(file.subarray(0, 8), file.length);
  const ifd = parseIfd0(file.subarray(ifd0Offset), littleEndian, ifd0Offset, file.length);
  const tags = new Map<number, number>();
  for (const e of ifd.entries) {
    const dv = new DataView(e.buffer, e.byteOffset, 12);
    const type = dv.getUint16(2, littleEndian);
    const count = dv.getUint32(4, littleEndian);
    let value = type === 3 ? dv.getUint16(8, littleEndian) : dv.getUint32(8, littleEndian);
    // BitsPerSample with 3 samples is stored out of line: read the first one.
    if (type === 3 && count > 2) value = new DataView(file.buffer).getUint16(dv.getUint32(8, littleEndian), littleEndian);
    tags.set(dv.getUint16(0, littleEndian), value);
  }
  return tags;
}

const leftovers = () => readdirSync(dir).filter((n) => n.includes('.silverbox-tmp-'));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sb-export-tiff-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('encodeExport 16-bit TIFF', () => {
  it('sRGB: 16-bit RGB, deflate + horizontal predictor, every value kept, sRGB profile attached', async () => {
    const res = await encodeExport(request('srgb.tif'));
    expect(res).toMatchObject({ path: join(dir, 'srgb.tif'), width: W, height: H });
    expect(res.bytes).toBe(readFileSync(res.path).length);
    const tags = ifd0Tags(res.path);
    expect(tags.get(258)).toBe(16); // BitsPerSample
    expect(tags.get(277)).toBe(3); // SamplesPerPixel
    expect(tags.get(262)).toBe(2); // Photometric RGB
    expect(tags.get(259)).toBe(8); // Compression: Adobe deflate
    expect(tags.get(317)).toBe(2); // Predictor: horizontal
    expect(tags.has(TIFF_TAG_ICC_PROFILE)).toBe(true);
    const meta = await sharp(res.path).metadata();
    expect(meta.depth).toBe('ushort');
    expect(Buffer.compare(meta.icc!, Buffer.from(await srgbIccProfileBytes()))).toBe(0);
    const back = await stored16(res.path);
    expect(maxDiff(back, px)).toBe(0);
    const distinct = new Set(Array.from(back.filter((_, i) => i % 3 === 0)));
    expect(distinct.size).toBeGreaterThan(2000);
    expect(Array.from(back).some((v) => v % 257 !== 0)).toBe(true);
    expect(leftovers()).toEqual([]);
  });

  it('P3: pixels unchanged and the P3 profile attached by sharp', async () => {
    const res = await encodeExport(request('p3.tif', { colorSpace: 'p3' }));
    expect(maxDiff(await stored16(res.path), px)).toBe(0);
    const p3 = (await sharp(Buffer.from([1, 2, 3]), { raw: { width: 1, height: 1, channels: 3 } }).withIccProfile('p3').png().toBuffer().then((b) => sharp(b).metadata())).icc!;
    expect(Buffer.compare((await sharp(res.path).metadata()).icc!, p3)).toBe(0);
  });

  it('long edge: resized in 16-bit, identical to an untagged 16-bit resize, for sRGB and P3', async () => {
    const reference = await stored16(
      await sharp(px, { raw: { width: W, height: H, channels: 3 } })
        .resize({ width: 160, height: 160, fit: 'inside', withoutEnlargement: true })
        .toColourspace('rgb16')
        .tiff({ compression: 'deflate', predictor: 'horizontal' })
        .toBuffer()
    );
    for (const colorSpace of ['srgb', 'p3'] as const) {
      const res = await encodeExport(request(`small-${colorSpace}.tif`, { maxDim: 160, colorSpace }));
      expect([res.width, res.height]).toEqual([160, 100]);
      expect(maxDiff(await stored16(res.path), reference)).toBe(0);
    }
  });

  it('sharpen runs in 16-bit: it changes texture, and a uniform colour stays within 64/65535', async () => {
    const none = await stored16((await encodeExport(request('sh-none.tif'))).path);
    for (const sharpen of ['low', 'standard', 'high'] as const) {
      const out = await stored16((await encodeExport(request(`sh-${sharpen}.tif`, { sharpen }))).path);
      expect(maxDiff(out, none), sharpen).toBeGreaterThan(0);
    }
    const flat = new Uint16Array(64 * 64 * 3);
    for (let i = 0; i < flat.length; i += 3) flat.set([52000, 9000, 30000], i);
    for (const colorSpace of ['srgb', 'p3'] as const) {
      const res = await encodeExport(
        request(`flat-${colorSpace}.tif`, { data: flat.slice().buffer, width: 64, height: 64, sharpen: 'high', colorSpace })
      );
      expect(maxDiff(await stored16(res.path), flat), colorSpace).toBeLessThanOrEqual(64);
    }
  });

  it('metadata: camera information in XMP under all/minimal, nothing under none, never EXIF', async () => {
    const xmpOf = async (metadata: 'all' | 'minimal' | 'none') => {
      const res = await encodeExport(request(`meta-${metadata}.tif`, { metadata, meta: META }));
      const m = await sharp(res.path).metadata();
      expect(m.exif).toBeUndefined();
      expect(maxDiff(await stored16(res.path), px)).toBe(0);
      return m.xmp?.toString('utf8') ?? null;
    };
    const all = (await xmpOf('all'))!;
    for (const s of ['<tiff:Make>SONY</tiff:Make>', '<tiff:Model>ILCE-7M4</tiff:Model>', '<tiff:Software>silverbox</tiff:Software>', '<exif:DateTimeOriginal>', '<exif:FocalLength>500/10</exif:FocalLength>', '<rdf:li>200</rdf:li>', '<exif:ExposureTime>1/125</exif:ExposureTime>', '<exif:FNumber>40/10</exif:FNumber>']) {
      expect(all).toContain(s);
    }
    const minimal = (await xmpOf('minimal'))!;
    expect(minimal).toContain('<tiff:Model>ILCE-7M4</tiff:Model>');
    expect(minimal).toContain('<exif:FNumber>40/10</exif:FNumber>');
    for (const s of ['tiff:Make', 'tiff:Software', 'DateTime', 'FocalLength']) expect(minimal).not.toContain(s);
    expect(await xmpOf('none')).toBeNull();
  });

  it('a single export replaces an existing file; a batch write numbers its name and keeps the old file', async () => {
    const target = join(dir, 'exists.tif');
    writeFileSync(target, 'old');
    const single = await encodeExport(request('exists.tif'));
    expect(single.path).toBe(target);
    expect(maxDiff(await stored16(target), px)).toBe(0);
    writeFileSync(join(dir, 'batch.tif'), 'keep me');
    const batch = await encodeExport(request('batch.tif', { noOverwrite: true }));
    expect(batch.path).toBe(join(dir, 'batch-2.tif'));
    expect(readFileSync(join(dir, 'batch.tif'), 'utf8')).toBe('keep me');
    expect(maxDiff(await stored16(batch.path), px)).toBe(0);
    expect(leftovers()).toEqual([]);
  });

  for (const stage of ['encoded', 'icc-attached'] as const) {
    it(`a failure after the '${stage}' stage leaves no file and no temp file, and an existing target untouched`, async () => {
      const fail = { onStage: (s: string) => { if (s === stage) throw new Error(`boom at ${s}`); } };
      await expect(encodeExport(request(`fail-${stage}.tif`), fail)).rejects.toThrow(`boom at ${stage}`);
      await expect(encodeExport(request(`fail-${stage}-batch.tif`, { noOverwrite: true }), fail)).rejects.toThrow();
      writeFileSync(join(dir, `fail-${stage}-old.tif`), 'old bytes');
      await expect(encodeExport(request(`fail-${stage}-old.tif`), fail)).rejects.toThrow();
      expect(readdirSync(dir).filter((n) => n.startsWith(`fail-${stage}`) || n.includes(`fail-${stage}`))).toEqual([`fail-${stage}-old.tif`]);
      expect(readFileSync(join(dir, `fail-${stage}-old.tif`), 'utf8')).toBe('old bytes');
      expect(leftovers()).toEqual([]);
    });
  }

  it('rejects mismatched pixel formats and sizes before writing anything', async () => {
    await expect(encodeExport(request('x.tif', { pixelFormat: 'rgba8' }))).rejects.toThrow(/needs pixelFormat 'rgb16'/);
    await expect(encodeExport(request('x.tif', { pixelFormat: undefined }))).rejects.toThrow(/needs pixelFormat 'rgb16'/);
    await expect(encodeExport(request('x.tif', { width: W - 1 }))).rejects.toThrow(/pixel buffer is/);
    await expect(encodeExport(request('x.tif', { sharpen: 'max' as never }))).rejects.toThrow(/sharpen must be/);
    const rgba = new Uint8Array(4 * 4 * 4).buffer;
    await expect(encodeExport({ ...request('x.png'), data: rgba, width: 4, height: 4 })).rejects.toThrow(/needs pixelFormat 'rgba8'/);
    await expect(encodeExport({ ...request('x.webp'), data: rgba, width: 4, height: 4, pixelFormat: undefined })).rejects.toThrow(/must end with/);
    expect(readdirSync(dir).filter((n) => n.startsWith('x.') || n.includes('.x.'))).toEqual([]);
  });
});
