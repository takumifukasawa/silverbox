import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { encodeExport } from './imageExport';
import type { ExportColorSpace } from '../../shared/ipc';

// S0 (docs/spec/features-next-2.md, docs/decisions/0007-export-icc-attach-only.md):
// the export ICC profile is attached, never applied. These tests also pin the
// sharp internal the P3 path relies on (see exportIcc.ts) — if a sharp
// upgrade changes it, they fail here.

const W = 256;
const H = 256;

/** Deterministic pseudo-random RGBA8 (alpha 255), with pure red at pixel 0. */
function testPixels(): Uint8Array {
  const px = new Uint8Array(W * H * 4);
  let s = 0x2545f491;
  for (let i = 0; i < px.length; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    px[i] = (i & 3) === 3 ? 255 : (s >>> 0) & 0xff;
  }
  px.set([255, 0, 0, 255], 0);
  return px;
}

function rgbOf(rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, o = 0; i < rgba.length; i += 4, o += 3) {
    out[o] = rgba[i]!;
    out[o + 1] = rgba[i + 1]!;
    out[o + 2] = rgba[i + 2]!;
  }
  return out;
}

/** Decode a file's pixels as stored, ignoring any embedded ICC profile. */
async function storedPixels(input: string | Buffer): Promise<Uint8Array> {
  return new Uint8Array(await sharp(input, { ignoreIcc: true }).raw().toBuffer());
}

function maxDiff(a: Uint8Array, b: Uint8Array): number {
  expect(a.length).toBe(b.length);
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!));
  return m;
}

let dir = '';
const px = testPixels();
const rgb = rgbOf(px);
const raw = { width: W, height: H, channels: 3 as const };

async function exportTo(name: string, colorSpace: ExportColorSpace, maxDim: number | null = null): Promise<string> {
  const outPath = join(dir, name);
  await encodeExport({
    data: px.slice().buffer,
    width: W,
    height: H,
    outPath,
    quality: 90,
    maxDim,
    metadata: 'none',
    colorSpace,
  });
  return outPath;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sb-export-icc-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('encodeExport ICC (attach only)', () => {
  it('P3 PNG: stored pixels equal the renderer pixels exactly, with a P3 profile attached', async () => {
    const out = await exportTo('p3.png', 'p3');
    const stored = await storedPixels(out);
    expect(Array.from(stored.subarray(0, 3))).toEqual([255, 0, 0]);
    expect(maxDiff(stored, rgb)).toBe(0);
    const meta = await sharp(out).metadata();
    expect(meta.depth).toBe('uchar');
    expect(meta.icc).toBeDefined();
    const p3Desc = (await sharp(Buffer.from(px), { raw: { width: W, height: H, channels: 4 } }).withIccProfile('p3').png().toBuffer().then((b) => sharp(b).metadata())).icc;
    expect(Buffer.compare(meta.icc!, p3Desc!)).toBe(0);
  });

  it('P3 JPEG: stored pixels equal an untagged JPEG encode of the same pixels', async () => {
    const out = await exportTo('p3.jpg', 'p3');
    const untagged = await sharp(Buffer.from(rgb), { raw }).jpeg({ quality: 90 }).toBuffer();
    expect(maxDiff(await storedPixels(out), await storedPixels(untagged))).toBe(0);
    expect((await sharp(out).metadata()).icc).toBeDefined();
  });

  it('P3 resize: within 1/255 of an untagged resize of the same pixels', async () => {
    const out = await exportTo('p3-small.png', 'p3', 100);
    const untagged = await sharp(Buffer.from(rgb), { raw })
      .resize({ width: 100, height: 100, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    const stored = await storedPixels(out);
    expect((await sharp(out).metadata()).width).toBe(100);
    expect(maxDiff(stored, await storedPixels(untagged))).toBeLessThanOrEqual(1);
  });

  it('sRGB: file bytes are identical to the pre-S0 pipeline (PNG and JPEG)', async () => {
    const legacy = (fmt: 'png' | 'jpeg') => {
      const img = sharp(Buffer.from(px), { raw: { width: W, height: H, channels: 4 }, limitInputPixels: false }).removeAlpha();
      return (fmt === 'png' ? img.png() : img.jpeg({ quality: 90 })).withIccProfile('srgb').toBuffer();
    };
    expect(Buffer.compare(readFileSync(await exportTo('srgb.png', 'srgb')), await legacy('png'))).toBe(0);
    expect(Buffer.compare(readFileSync(await exportTo('srgb.jpg', 'srgb')), await legacy('jpeg'))).toBe(0);
    expect(maxDiff(await storedPixels(join(dir, 'srgb.png')), rgb)).toBe(0);
  });
});
