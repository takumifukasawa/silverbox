import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { encodeExport } from './imageExport';
import { parseIfd0, parseTiffHeader } from './tiffIccTag';
import type { ExportEncodeRequest, ExportExifMeta, ExportMetadataPolicy } from '../../shared/ipc';

// Reproduction info in exported files (docs/spec/features-next-2.md H) and
// the TIFF resolution tags.

const W = 96;
const H = 64;
const META: ExportExifMeta = { cameraMake: 'SONY', cameraModel: 'ILCE-7M4', isoSpeed: 200, shutter: 1 / 125, aperture: 4, focalLength: 50 };
const HASH = 'b11ddcc45f7a5a99e13ba016fcb1c0c4b169decd3ac06b094fd72cee57fdafd9';
const REPRO = { lookHash: HASH, baselineExposureEV: 0.5, outputId: 'output-1' };
const EXPECTED_JSON = `{"appVersion":"9.8.7","lookHash":"${HASH}","baselineExposureEV":0.5,"outputId":"output-1"}`;

function rgba8(): ArrayBuffer {
  const px = new Uint8Array(W * H * 4);
  for (let i = 0; i < px.length; i++) px[i] = (i * 37 + (i >> 7)) & 0xff;
  return px.buffer;
}
function rgb16(): ArrayBuffer {
  const px = new Uint16Array(W * H * 3);
  for (let i = 0; i < px.length; i++) px[i] = (i * 1237) & 0xffff;
  return px.buffer;
}

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sb-export-repro-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function request(name: string, metadata: ExportMetadataPolicy, over: Partial<ExportEncodeRequest> = {}): ExportEncodeRequest {
  const tiff = name.endsWith('.tif');
  return {
    data: tiff ? rgb16() : rgba8(),
    ...(tiff ? { pixelFormat: 'rgb16' as const } : {}),
    width: W,
    height: H,
    outPath: join(dir, name),
    quality: 90,
    maxDim: null,
    metadata,
    colorSpace: 'srgb',
    meta: META,
    ...over,
  };
}

const xmpOf = async (path: string) => (await sharp(path).metadata()).xmp?.toString('utf8') ?? null;
const reproOf = (xmp: string | null) => /<silverbox:Reproduction>([^<]*)<\/silverbox:Reproduction>/.exec(xmp ?? '')?.[1] ?? null;
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function pixelsOf(path: string): Promise<Buffer> {
  return path.endsWith('.tif')
    ? sharp(path, { ignoreIcc: true }).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
    : sharp(path, { ignoreIcc: true }).raw().toBuffer();
}

describe('reproduction info (spec H)', () => {
  for (const ext of ['jpg', 'png', 'tif']) {
    it(`${ext}: 'all' embeds the JSON in the silverbox namespace and reports it`, async () => {
      const res = await encodeExport(request(`all.${ext}`, 'all', { reproduction: REPRO }), undefined, '9.8.7');
      expect(res.reproduction).toEqual({ appVersion: '9.8.7', lookHash: HASH, baselineExposureEV: 0.5, outputId: 'output-1' });
      expect(res.warnings).toBeUndefined();
      const xmp = await xmpOf(res.path);
      expect(xmp).toContain('xmlns:silverbox="urn:silverbox:xmp:reproduction:1"');
      expect(unescape(reproOf(xmp)!)).toBe(EXPECTED_JSON);
      expect(JSON.stringify(res.reproduction)).toBe(EXPECTED_JSON);
      if (ext === 'tif') expect(xmp).toContain('<tiff:Model>ILCE-7M4</tiff:Model>'); // one packet with the camera properties
    });

    it(`${ext}: 'all' keeps pixels, ICC and EXIF identical to a write without it`, async () => {
      const a = await encodeExport(request(`plain.${ext}`, 'all'), undefined, '9.8.7');
      const b = await encodeExport(request(`with.${ext}`, 'all', { reproduction: REPRO }), undefined, '9.8.7');
      expect(Buffer.compare(await pixelsOf(a.path), await pixelsOf(b.path))).toBe(0);
      const [ma, mb] = [await sharp(a.path).metadata(), await sharp(b.path).metadata()];
      expect(Buffer.compare(ma.icc ?? Buffer.alloc(0), mb.icc ?? Buffer.alloc(0))).toBe(0);
      expect(Buffer.compare(ma.exif ?? Buffer.alloc(0), mb.exif ?? Buffer.alloc(0))).toBe(0);
      if (ext !== 'tif') expect(ma.exif).toBeDefined();
    });

    for (const policy of ['minimal', 'none'] as const) {
      it(`${ext}: '${policy}' carries none, byte-identical to a request without it`, async () => {
        const a = await encodeExport(request(`${policy}-a.${ext}`, policy), undefined, '9.8.7');
        const b = await encodeExport(request(`${policy}-b.${ext}`, policy, { reproduction: REPRO }), undefined, '9.8.7');
        expect(b.reproduction).toBeUndefined();
        expect(b.warnings).toBeUndefined();
        expect(reproOf(await xmpOf(b.path))).toBeNull();
        if (ext !== 'tif') expect(Buffer.compare(readFileSync(a.path), readFileSync(b.path))).toBe(0);
      });
    }

    it(`${ext}: an embedding failure still writes the file, with the camera metadata and a warning`, async () => {
      const plain = await encodeExport(request(`ref.${ext}`, 'all'), undefined, '9.8.7');
      const res = await encodeExport(request(`fail.${ext}`, 'all', { reproduction: REPRO }), { failReproduction: true }, '9.8.7');
      expect(res.reproduction).toBeUndefined();
      expect(res.warnings).toEqual(['reproduction info was not embedded: injected reproduction-info embedding failure']);
      expect(reproOf(await xmpOf(res.path))).toBeNull();
      const m = await sharp(res.path).metadata();
      if (ext === 'tif') expect(m.xmp?.toString('utf8')).toContain('<tiff:Model>ILCE-7M4</tiff:Model>');
      else expect(Buffer.compare(m.exif!, (await sharp(plain.path).metadata()).exif!)).toBe(0);
      if (ext !== 'tif') expect(Buffer.compare(readFileSync(res.path), readFileSync(plain.path))).toBe(0);
      expect(readdirSync(dir).filter((n) => n.includes('.silverbox-tmp-'))).toEqual([]);
    });
  }

  it('a malformed request is not embedded and warns instead of failing the export', async () => {
    const res = await encodeExport(request('bad.jpg', 'all', { reproduction: { lookHash: 'nope', baselineExposureEV: 0.5 } }), undefined, '1');
    expect(res.reproduction).toBeUndefined();
    expect(res.warnings?.[0]).toMatch(/^reproduction info was not embedded: /);
    const long = await encodeExport(request('long.png', 'all', { reproduction: REPRO }), undefined, 'x'.repeat(3000));
    expect(long.reproduction).toBeUndefined();
    expect(long.warnings?.[0]).toMatch(/2000-byte limit/);
  });
});

describe('TIFF resolution', () => {
  it('stores 72/1 pixels per inch, not sharp’s default 1 px/mm', async () => {
    const res = await encodeExport(request('res.tif', 'none'));
    const file = new Uint8Array(readFileSync(res.path));
    const { littleEndian, ifd0Offset } = parseTiffHeader(file.subarray(0, 8), file.length);
    const ifd = parseIfd0(file.subarray(ifd0Offset), littleEndian, ifd0Offset, file.length);
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const tags = new Map<number, string>();
    for (const e of ifd.entries) {
      const dv = new DataView(e.buffer, e.byteOffset, 12);
      const tag = dv.getUint16(0, littleEndian);
      const type = dv.getUint16(2, littleEndian);
      if (type === 5) {
        const off = dv.getUint32(8, littleEndian);
        tags.set(tag, `${view.getUint32(off, littleEndian)}/${view.getUint32(off + 4, littleEndian)}`);
      } else if (type === 3) tags.set(tag, String(dv.getUint16(8, littleEndian)));
    }
    expect(tags.get(282)).toBe('72/1'); // XResolution
    expect(tags.get(283)).toBe('72/1'); // YResolution
    expect(tags.get(296)).toBe('2'); // ResolutionUnit = inch
    expect((await sharp(res.path).metadata()).density).toBe(72);
  });
});
