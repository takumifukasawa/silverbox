import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { encodeExport } from './imageExport';
import { sharpenParams } from './exportSharpen';
import type { ExportColorSpace, ExportSharpen } from '../../shared/ipc';

// Output sharpening, node-level encoder checks (docs/spec/features-next-2.md
// F1, F2, F6): 'none' never touches the pixels, each strength sharpens more
// than the one below it, and a flat colour comes out exactly unchanged.

const W = 192;
const H = 128;
const STRENGTHS: ExportSharpen[] = ['low', 'standard', 'high'];

/**
 * A photo-like RGBA8 test image, made the way an export makes one: a 2x
 * larger picture (16 px blocks of colour over a smooth gradient, plus
 * pixel-scale texture) downscaled by half, so it carries soft edges and
 * fine detail like a downscaled photo.
 */
async function photoLikePixels(): Promise<Uint8Array> {
  const w2 = W * 2;
  const h2 = H * 2;
  const big = new Uint8Array(w2 * h2 * 3);
  let s = 0x9e3779b9;
  const rnd = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
  const bw = w2 / 32;
  const colours = Array.from({ length: bw * (h2 / 32) }, () => [rnd(), rnd(), rnd()]);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const c = colours[Math.floor(y / 32) * bw + Math.floor(x / 32)]!;
      const g = x / w2;
      const texture = (rnd() - 0.5) * 0.25;
      for (let k = 0; k < 3; k++) {
        big[(y * w2 + x) * 3 + k] = Math.round(255 * Math.min(1, Math.max(0, 0.2 + 0.5 * (0.6 * c[k]! + 0.4 * g) + texture)));
      }
    }
  }
  const small = await sharp(big, { raw: { width: w2, height: h2, channels: 3 } }).resize(W, H).ensureAlpha().raw().toBuffer();
  return new Uint8Array(small);
}

function uniformPixels(rgb: [number, number, number], w: number, h: number): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([rgb[0], rgb[1], rgb[2], 255], i * 4);
  return px;
}

/** Decode a file's pixels as stored, ignoring any embedded ICC profile. */
async function stored(path: string): Promise<{ data: Uint8Array; width: number; height: number }> {
  const { data, info } = await sharp(path, { ignoreIcc: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

/** Sum of squared horizontal + vertical luma differences (Rec.709 weights on the stored values). */
function gradientEnergy({ data, width, height }: { data: Uint8Array; width: number; height: number }): number {
  const luma = (i: number) => 0.2126 * data[i * 3]! + 0.7152 * data[i * 3 + 1]! + 0.0722 * data[i * 3 + 2]!;
  let e = 0;
  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width - 1; x++) {
      const i = y * width + x;
      const l = luma(i);
      e += (luma(i + 1) - l) ** 2 + (luma(i + width) - l) ** 2;
    }
  }
  return e;
}

let dir = '';
let photo: Uint8Array;
let n = 0;

async function exportTo(
  px: Uint8Array,
  w: number,
  h: number,
  ext: 'png' | 'jpg',
  colorSpace: ExportColorSpace,
  sharpen: ExportSharpen | undefined,
  maxDim: number | null = null
): Promise<string> {
  const outPath = join(dir, `out-${n++}.${ext}`);
  await encodeExport({
    data: px.slice().buffer,
    width: w,
    height: h,
    outPath,
    quality: 90,
    maxDim,
    metadata: 'none',
    colorSpace,
    ...(sharpen !== undefined ? { sharpen } : {}),
  });
  return outPath;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sb-export-sharpen-'));
  photo = await photoLikePixels();
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('sharpenParams', () => {
  it("is null for 'none' and absent, a table entry otherwise, and throws on anything else", () => {
    expect(sharpenParams('none')).toBeNull();
    expect(sharpenParams(undefined)).toBeNull();
    for (const s of STRENGTHS) expect(sharpenParams(s)).toMatchObject({ sigma: expect.any(Number), m1: expect.any(Number), m2: expect.any(Number) });
    expect(() => sharpenParams('max' as ExportSharpen)).toThrow(/none\|low\|standard\|high/);
  });
});

describe('encodeExport output sharpening', () => {
  it("'none' writes the same bytes as no sharpen field at all (sRGB/P3, PNG/JPEG, with and without resize)", async () => {
    for (const colorSpace of ['srgb', 'p3'] as const) {
      for (const ext of ['png', 'jpg'] as const) {
        for (const maxDim of [null, 100]) {
          const absent = readFileSync(await exportTo(photo, W, H, ext, colorSpace, undefined, maxDim));
          const none = readFileSync(await exportTo(photo, W, H, ext, colorSpace, 'none', maxDim));
          expect(Buffer.compare(absent, none), `${colorSpace} ${ext} ${maxDim}`).toBe(0);
        }
      }
    }
  });

  it('luma gradient energy: low >= 1.05x none, then strictly increasing (sRGB and P3, with and without resize)', async () => {
    for (const colorSpace of ['srgb', 'p3'] as const) {
      for (const maxDim of [null, 150]) {
        const e0 = gradientEnergy(await stored(await exportTo(photo, W, H, 'png', colorSpace, 'none', maxDim)));
        const es: number[] = [];
        for (const s of STRENGTHS) es.push(gradientEnergy(await stored(await exportTo(photo, W, H, 'png', colorSpace, s, maxDim))));
        const label = `${colorSpace} ${maxDim}: none ${e0.toFixed(0)} → ${es.map((e) => e.toFixed(0)).join(' < ')}`;
        expect(es[0]! / e0, label).toBeGreaterThanOrEqual(1.05);
        expect(es[1]!, label).toBeGreaterThan(es[0]!);
        expect(es[2]!, label).toBeGreaterThan(es[1]!);
      }
    }
  });

  it('the strength is identical for sRGB and Display P3 (same stored pixels; only the attached ICC differs)', async () => {
    for (const s of STRENGTHS) {
      for (const maxDim of [null, 150]) {
        const a = await stored(await exportTo(photo, W, H, 'png', 'srgb', s, maxDim));
        const b = await stored(await exportTo(photo, W, H, 'png', 'p3', s, maxDim));
        expect(b.width).toBe(a.width);
        expect(Buffer.compare(Buffer.from(a.data), Buffer.from(b.data)), `${s} ${maxDim}`).toBe(0);
      }
    }
  });

  it('a uniform colour comes out exactly unchanged in 8-bit (every strength, sRGB and P3, with and without resize)', async () => {
    const colours: [number, number, number][] = [
      [0, 0, 0],
      [255, 255, 255],
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [128, 128, 128],
      [9, 177, 201], // the worst case of a 16-bit LabS round trip (see exportSharpen.ts)
      [1, 2, 3],
      [254, 253, 252],
    ];
    let seed = 7;
    for (let i = 0; i < 16; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      colours.push([seed & 0xff, (seed >>> 8) & 0xff, (seed >>> 16) & 0xff]);
    }
    for (const c of colours) {
      const px = uniformPixels(c, 40, 24);
      for (const colorSpace of ['srgb', 'p3'] as const) {
        for (const s of STRENGTHS) {
          for (const maxDim of [null, 20]) {
            const { data } = await stored(await exportTo(px, 40, 24, 'png', colorSpace, s, maxDim));
            let worst = 0;
            for (let i = 0; i < data.length; i++) worst = Math.max(worst, Math.abs(data[i]! - c[i % 3]!));
            expect(worst, `${c.join(',')} ${colorSpace} ${s} ${maxDim}`).toBe(0);
          }
        }
      }
    }
    // About 3.5 s of encodes on an idle machine; the default 5 s limit fails under load.
  }, 30_000);

  it('sharpens after the resize: the output has the resized size, and JPEG encodes too', async () => {
    for (const colorSpace of ['srgb', 'p3'] as const) {
      const out = await exportTo(photo, W, H, 'jpg', colorSpace, 'standard', 96);
      const meta = await sharp(out).metadata();
      expect([meta.width, meta.height]).toEqual([96, 64]);
      expect(meta.icc).toBeDefined();
    }
  });

  it('an unknown strength is rejected before anything is written', async () => {
    const outPath = join(dir, 'bad.png');
    await expect(
      encodeExport({
        data: photo.slice().buffer,
        width: W,
        height: H,
        outPath,
        quality: 90,
        maxDim: null,
        sharpen: 'max' as ExportSharpen,
      })
    ).rejects.toThrow(/sharpen/);
    expect(existsSync(outPath)).toBe(false);
  });
});
