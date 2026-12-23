import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp, { type Sharp } from 'sharp';
import { rgba8ToRgb16, srgbIccProfileBytes } from './exportIcc';
import { sharpenParams } from './exportSharpen';
import { encodeExport } from './imageExport';
import { appendIccProfileTag } from './tiffIccTag';
import type { ExportSharpen } from '../../shared/ipc';

// A1 (docs/spec/features-next-3.md): adding the AdobeRGB-compatible export
// must not change a single byte of an sRGB or Display P3 file. `before()` is
// a frozen copy of the encoder as it was at 4be9908, before A1 (metadata
// 'none'); do not update it together with imageExport.ts. A copy rather than
// stored hashes, so a sharp upgrade does not break the comparison.

const W = 120;
const H = 80;
const TIFF_PX_PER_MM = 72 / 25.4;

type Cs = 'srgb' | 'p3';

function noise(channels: 3 | 4, bits: 8 | 16): Uint8Array | Uint16Array {
  const px = bits === 8 ? new Uint8Array(W * H * channels) : new Uint16Array(W * H * channels);
  let s = 0x2545f491;
  for (let i = 0; i < px.length; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    px[i] = channels === 4 && (i & 3) === 3 ? 255 : (s >>> 0) & (bits === 8 ? 0xff : 0xffff);
  }
  return px;
}
const rgba8 = noise(4, 8) as Uint8Array;
const rgb16 = noise(3, 16) as Uint16Array;

async function before(ext: 'jpg' | 'png' | 'tif', colorSpace: Cs, sharpen: ExportSharpen, maxDim: number | null, path: string): Promise<void> {
  const params = sharpenParams(sharpen);
  const resize = (img: Sharp) => (maxDim ? img.resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true }) : img);
  if (ext === 'tif') {
    let img = resize(sharp(rgb16, { raw: { width: W, height: H, channels: 3 }, limitInputPixels: false }));
    if (params) img = img.sharpen(params);
    img = img.toColourspace('rgb16');
    if (colorSpace === 'p3') img = img.withIccProfile('p3');
    await img
      .tiff({ compression: 'deflate', predictor: 'horizontal', xres: TIFF_PX_PER_MM, yres: TIFF_PX_PER_MM, resolutionUnit: 'inch' })
      .toFile(path);
    if (colorSpace === 'srgb') await appendIccProfileTag(path, await srgbIccProfileBytes());
    return;
  }
  const from8 = () => sharp(Buffer.from(rgba8), { raw: { width: W, height: H, channels: 4 }, limitInputPixels: false }).removeAlpha();
  const from16 = (px: Uint16Array, width: number, height: number) => sharp(px, { raw: { width, height, channels: 3 }, limitInputPixels: false });
  let img: Sharp;
  if (!params) {
    img = resize(colorSpace === 'p3' ? from16(rgba8ToRgb16(rgba8, W * H), W, H) : from8());
  } else {
    img = resize(from8()).sharpen(params);
    if (colorSpace === 'p3') {
      const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
      img = from16(rgba8ToRgb16(new Uint8Array(data), info.width * info.height, 3), info.width, info.height);
    }
  }
  img = ext === 'png' ? img.png() : img.jpeg({ quality: 90 });
  await img.withIccProfile(colorSpace).toFile(path);
}

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sb-export-legacy-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('sRGB and Display P3 files are byte-identical to the encoder before A1', () => {
  for (const colorSpace of ['srgb', 'p3'] as const) {
    for (const ext of ['jpg', 'png', 'tif'] as const) {
      it(`${colorSpace} .${ext}: full size and resized, with and without sharpening`, async () => {
        for (const maxDim of [null, 50]) {
          for (const sharpen of ['none', 'standard'] as const) {
            const name = `${colorSpace}-${maxDim}-${sharpen}`;
            const old = join(dir, `${name}-before.${ext}`);
            const now = join(dir, `${name}-after.${ext}`);
            await before(ext, colorSpace, sharpen, maxDim, old);
            const data = ext === 'tif' ? rgb16.slice().buffer : rgba8.slice().buffer;
            await encodeExport({
              data,
              pixelFormat: ext === 'tif' ? 'rgb16' : 'rgba8',
              width: W,
              height: H,
              outPath: now,
              quality: 90,
              maxDim,
              metadata: 'none',
              colorSpace,
              sharpen,
            });
            expect(Buffer.compare(readFileSync(now), readFileSync(old)), name).toBe(0);
          }
        }
      });
    }
  }
});
