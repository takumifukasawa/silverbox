/**
 * Export encoder (REBUILD-SPEC §15) — main-process side.
 *
 * The renderer runs the graph at full resolution and reads back display-
 * encoded RGBA8 pixels (sRGB or Display P3 primaries, per `req.colorSpace`);
 * this module packages them with sharp: optional long-edge resize, optional
 * output sharpening (exportSharpen.ts), JPEG (quality) or PNG encode, a matching ICC profile, and an EXIF block copied
 * from the decode metadata (filtered by `req.metadata`). sharp is a native
 * addon, hence main-process only.
 *
 * Color note: the pixels are already display-encoded in the target color
 * space — no gamma or colourspace operation may happen here, so the file
 * matches the preview/export GPU pass exactly. sharp's `withIccProfile`
 * TRANSFORMS from an assumed source profile as well as attaching, so the
 * source image is built by exportIcc.ts such that the transform is the
 * identity for both sRGB and P3 (S0; docs/decisions/0007).
 * Orientation is baked into the pixels (applied once at decode), so no
 * Orientation tag is written.
 */
import { rm } from 'node:fs/promises';
import { type OutputInfo, type Sharp } from 'sharp';
import { exportSourceImage, exportSourceImageRgb8, iccProfileName } from './exportIcc';
import { sharpenParams } from './exportSharpen';
import { claimWithoutOverwrite, tempPathFor } from './noOverwrite';
import type {
  ExportColorSpace,
  ExportEncodeRequest,
  ExportEncodeResult,
  ExportExifMeta,
  ExportMetadataPolicy,
} from '../../shared/ipc';

/** Format a positive number as an EXIF rational string libvips accepts. */
function rational(v: number, scale = 100): string {
  return `${Math.round(v * scale)}/${scale}`;
}

function exposureTime(seconds: number): string {
  if (seconds >= 1) return rational(seconds, 10);
  return `1/${Math.round(1 / seconds)}`;
}

function exifDateTime(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}:${p(d.getMonth() + 1)}:${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * Build the sharp withExif payload (IFD0 = main image, IFD2 = Exif sub-IFD),
 * filtered by policy:
 *  - 'all': today's behavior — Software, Make, Model, DateTime(Original),
 *    ISO, ExposureTime, FNumber, FocalLength. Nothing here is GPS: the decode
 *    pipeline (RawDecoder's CaptureInfo) never parses GPS EXIF from the
 *    source in the first place, so there is nothing to add even under 'all'.
 *  - 'minimal': camera model + exposure basics ONLY — Model, ISO,
 *    ExposureTime, FNumber. No Make, no DateTime, no FocalLength, no
 *    Software tag, no GPS, no serial numbers (we never carried the latter
 *    two regardless of policy).
 *  - 'none': never calls this function — no EXIF block is attached at all.
 */
function buildExif(meta: ExportExifMeta, policy: ExportMetadataPolicy): Record<string, Record<string, string>> {
  const ifd0: Record<string, string> = {};
  const ifd2: Record<string, string> = {};
  if (policy === 'all') {
    ifd0.Software = 'silverbox';
    if (meta.cameraMake) ifd0.Make = meta.cameraMake;
    if (meta.cameraModel) ifd0.Model = meta.cameraModel;
    if (meta.timestampIso) {
      const dt = exifDateTime(meta.timestampIso);
      if (dt) {
        ifd0.DateTime = dt;
        ifd2.DateTimeOriginal = dt;
      }
    }
    if (meta.focalLength && Number.isFinite(meta.focalLength) && meta.focalLength > 0) {
      ifd2.FocalLength = rational(meta.focalLength, 10);
    }
  } else if (meta.cameraModel) {
    ifd0.Model = meta.cameraModel;
  }
  if (meta.isoSpeed && Number.isFinite(meta.isoSpeed)) ifd2.ISOSpeedRatings = String(Math.round(meta.isoSpeed));
  if (meta.shutter && Number.isFinite(meta.shutter) && meta.shutter > 0) {
    ifd2.ExposureTime = exposureTime(meta.shutter);
  }
  if (meta.aperture && Number.isFinite(meta.aperture) && meta.aperture > 0) {
    ifd2.FNumber = rational(meta.aperture, 10);
  }
  return { IFD0: ifd0, IFD2: ifd2 };
}

/**
 * The source pixels, resized and (spec F) sharpened, ready for the encoder.
 * Without sharpening this is the pre-sharpen pipeline unchanged. With it,
 * the sharpen always runs on 8-bit pixels (see exportSharpen.ts for why);
 * sRGB stays one pipeline, while Display P3 is resized and sharpened in
 * 8-bit, read back, and only then widened to 16-bit for its attach-only ICC.
 */
async function preparedSource(req: ExportEncodeRequest): Promise<Sharp> {
  const { width, height, maxDim } = req;
  const colorSpace: ExportColorSpace = req.colorSpace ?? 'srgb';
  const sharpen = sharpenParams(req.sharpen);
  const resize = (img: Sharp): Sharp =>
    maxDim && maxDim > 0 && maxDim < Math.max(width, height)
      ? img.resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
      : img;
  if (!sharpen) return resize(exportSourceImage(req.data, width, height, colorSpace));
  // sharp always applies `sharpen` after `resize`, whatever the call order.
  const sharpened = resize(exportSourceImage(req.data, width, height, 'srgb')).sharpen(sharpen);
  if (colorSpace === 'srgb') return sharpened;
  const { data, info } = await sharpened.raw().toBuffer({ resolveWithObject: true });
  return exportSourceImageRgb8(new Uint8Array(data.buffer, data.byteOffset, data.length), info.width, info.height, colorSpace);
}

async function buildPipeline(req: ExportEncodeRequest, attachExif: boolean): Promise<Sharp> {
  const { quality } = req;
  const policy: ExportMetadataPolicy = req.metadata ?? 'all';
  const colorSpace: ExportColorSpace = req.colorSpace ?? 'srgb';
  let img = await preparedSource(req);
  if (/\.png$/i.test(req.outPath)) {
    img = img.png();
  } else {
    img = img.jpeg({ quality: Math.min(100, Math.max(1, Math.round(quality))) });
  }
  // The color-space ICC profile is always attached regardless of metadata
  // policy — it's correctness (which primaries the pixel bytes mean), not
  // descriptive metadata, so 'none' does not affect it. It is attached
  // without changing the pixels only because exportSourceImage set the
  // source up that way.
  img = img.withIccProfile(iccProfileName(colorSpace));
  if (attachExif && policy !== 'none' && req.meta) img = img.withExif(buildExif(req.meta, policy));
  return img;
}

/**
 * `hooks.beforeClaim` (test harness only — main/index.ts wires it from
 * SILVERBOX_TEST_BATCH_WRITE_DELAY_MS): awaited between the encode and the
 * final-name claim of a `noOverwrite` write, so verify-batchexport can close
 * the window while a batch file is provably in flight.
 */
export async function encodeExport(
  req: ExportEncodeRequest,
  hooks?: { beforeClaim?: () => Promise<void> }
): Promise<ExportEncodeResult> {
  const expected = req.width * req.height * 4;
  if (req.data.byteLength !== expected) {
    throw new Error(`exportEncode: pixel buffer is ${req.data.byteLength} bytes, expected ${expected}`);
  }
  if (!/\.(jpg|jpeg|png)$/i.test(req.outPath)) {
    throw new Error('exportEncode: outPath must end with .jpg/.jpeg/.png');
  }
  sharpenParams(req.sharpen); // reject an unknown strength before anything is written
  // No-overwrite (batch export): encode into a hidden temp file next to the
  // destination, then claim the final name atomically — see noOverwrite.ts.
  // The format is still picked from `req.outPath` (buildPipeline), and the
  // temp name keeps the same extension.
  const writePath = req.noOverwrite ? tempPathFor(req.outPath) : req.outPath;
  let info: OutputInfo;
  try {
    info = await encodeTo(req, writePath);
  } catch (err) {
    if (req.noOverwrite) await rm(writePath, { force: true });
    throw err;
  }
  if (req.noOverwrite && hooks?.beforeClaim) {
    try {
      await hooks.beforeClaim();
    } catch (err) {
      await rm(writePath, { force: true });
      throw err;
    }
  }
  const path = req.noOverwrite ? await claimWithoutOverwrite(writePath, req.outPath) : req.outPath;
  return { path, width: info.width, height: info.height, bytes: info.size };
}

async function encodeTo(req: ExportEncodeRequest, path: string): Promise<OutputInfo> {
  try {
    return await (await buildPipeline(req, true)).toFile(path);
  } catch (err) {
    if (!req.meta || req.metadata === 'none') throw err;
    // EXIF strings are parsed by libvips at encode time — metadata problems
    // must never sink the export itself.
    console.warn('exportEncode: EXIF embedding failed, retrying without EXIF:', err);
    return (await buildPipeline(req, false)).toFile(path);
  }
}
