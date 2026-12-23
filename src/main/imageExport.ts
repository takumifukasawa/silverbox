/**
 * Export encoder (REBUILD-SPEC §15) — main-process side.
 *
 * The renderer runs the graph at full resolution and reads back display-
 * encoded pixels (sRGB or Display P3 primaries, per `req.colorSpace`); this
 * module packages them with sharp: optional long-edge resize, optional
 * output sharpening (exportSharpen.ts), then by the output path's extension
 * (shared/exportFormat.ts):
 *  - JPEG (quality) or PNG from RGBA8, with a matching ICC profile and an
 *    EXIF block copied from the decode metadata (filtered by `req.metadata`);
 *  - 16-bit TIFF (deflate + horizontal predictor) from packed RGB16
 *    (docs/spec/features-next-2.md G), with the camera information as XMP
 *    (exportXmp.ts) because sharp writes no EXIF into a TIFF.
 * sharp is a native addon, hence main-process only.
 *
 * Color note: the pixels are already display-encoded in the target color
 * space — no gamma or colourspace operation may happen here, so the file
 * matches the preview/export GPU pass exactly. sharp's `withIccProfile`
 * TRANSFORMS from an assumed source profile as well as attaching, so the
 * source image is built by exportIcc.ts such that the transform is the
 * identity for both sRGB and P3 (S0; docs/decisions/0007). A 16-bit sRGB
 * TIFF has no such identity in sharp and gets its profile appended to the
 * finished file instead (tiffIccTag.ts).
 * Orientation is baked into the pixels (applied once at decode), so no
 * Orientation tag is written.
 */
import { rename, rm, stat } from 'node:fs/promises';
import sharp, { type OutputInfo, type Sharp } from 'sharp';
import { exportSourceImage, exportSourceImageRgb8, iccProfileName, srgbIccProfileBytes } from './exportIcc';
import { sharpenParams } from './exportSharpen';
import { buildXmpPacket, cameraXmpProperties, exposureTime, rational } from './exportXmp';
import { claimWithoutOverwrite, tempPathFor } from './noOverwrite';
import { appendIccProfileTag } from './tiffIccTag';
import { exportFormatFromPath } from '../../shared/exportFormat';
import type {
  ExportColorSpace,
  ExportEncodeRequest,
  ExportEncodeResult,
  ExportExifMeta,
  ExportMetadataPolicy,
} from '../../shared/ipc';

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
 * The 16-bit TIFF pipeline (spec G1/G6/G7/G8): packed RGB16 in, resized and
 * sharpened in 16-bit (the 8-bit detour of the JPEG/PNG path would throw the
 * extra precision away; a flat colour moves by at most ~41/65535 in the
 * sharpen's LabS round trip, see exportSharpen.ts), always written as
 * `rgb16` with deflate + horizontal predictor (sharp's TIFF default is JPEG,
 * which is 8-bit). sharp treats 16-bit input as Display P3, so
 * `withIccProfile('p3')` only attaches; sRGB gets no profile here and the
 * caller appends one to the finished file (tiffIccTag.ts). `quality` is not
 * used.
 */
function buildTiffPipeline(req: ExportEncodeRequest, attachXmp: boolean): Sharp {
  const { width, height, maxDim } = req;
  const policy: ExportMetadataPolicy = req.metadata ?? 'all';
  // A view, not a copy: the IPC already gave main its own ArrayBuffer.
  const rgb16 = new Uint16Array(req.data);
  let img = sharp(rgb16, { raw: { width, height, channels: 3 }, limitInputPixels: false });
  if (maxDim && maxDim > 0 && maxDim < Math.max(width, height)) {
    img = img.resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true });
  }
  const sharpen = sharpenParams(req.sharpen);
  if (sharpen) img = img.sharpen(sharpen);
  img = img.toColourspace('rgb16');
  if ((req.colorSpace ?? 'srgb') === 'p3') img = img.withIccProfile(iccProfileName('p3'));
  if (attachXmp) {
    const xmp = buildXmpPacket(cameraXmpProperties(req.meta, policy));
    if (xmp) img = img.withXmp(xmp);
  }
  return img.tiff({ compression: 'deflate', predictor: 'horizontal' });
}

/** Test-harness stage hooks of a TIFF write (main/index.ts wires them from SILVERBOX_TEST_EXPORT_FAULT); a throw there must leave nothing behind. */
export type TiffWriteStage = 'encoded' | 'icc-attached';

/**
 * `hooks.beforeClaim` (test harness only — main/index.ts wires it from
 * SILVERBOX_TEST_BATCH_WRITE_DELAY_MS): awaited between the encode and the
 * final-name claim of a `noOverwrite` write, so verify-batchexport can close
 * the window while a batch file is provably in flight. `hooks.onStage`
 * (test harness only, TIFF only): called after each stage of the TIFF write,
 * so verify-tiff can inject a failure there.
 */
export async function encodeExport(
  req: ExportEncodeRequest,
  hooks?: { beforeClaim?: () => Promise<void>; onStage?: (stage: TiffWriteStage) => void | Promise<void> }
): Promise<ExportEncodeResult> {
  const format = exportFormatFromPath(req.outPath);
  const pixelFormat = req.pixelFormat ?? 'rgba8';
  if (format === 'tiff') {
    if (pixelFormat !== 'rgb16') throw new Error("exportEncode: a .tif/.tiff export needs pixelFormat 'rgb16'");
    const expected = req.width * req.height * 6;
    if (req.data.byteLength !== expected) {
      throw new Error(`exportEncode: pixel buffer is ${req.data.byteLength} bytes, expected ${expected}`);
    }
    sharpenParams(req.sharpen);
    return encodeTiff(req, hooks);
  }
  const expected = req.width * req.height * 4;
  if (req.data.byteLength !== expected) {
    throw new Error(`exportEncode: pixel buffer is ${req.data.byteLength} bytes, expected ${expected}`);
  }
  if (format === null) {
    throw new Error('exportEncode: outPath must end with .jpg/.jpeg/.png/.tif/.tiff');
  }
  if (pixelFormat !== 'rgba8') throw new Error("exportEncode: a .jpg/.png export needs pixelFormat 'rgba8'");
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

/**
 * A TIFF is ALWAYS written to a hidden temp file next to the destination
 * (unlike JPEG/PNG, also for a single export or the CLI): the sRGB profile
 * is appended to the finished file (spec G6), and a failure at any stage —
 * encode, profile append, claim — must leave neither a partial file nor the
 * temp file (G5). The final name is then claimed without overwrite for a
 * batch, or by a rename over the target (replacing it, as JPEG/PNG do) for
 * everything else.
 */
async function encodeTiff(
  req: ExportEncodeRequest,
  hooks?: { beforeClaim?: () => Promise<void>; onStage?: (stage: TiffWriteStage) => void | Promise<void> }
): Promise<ExportEncodeResult> {
  const tmp = tempPathFor(req.outPath);
  try {
    let info: OutputInfo;
    try {
      info = await buildTiffPipeline(req, true).toFile(tmp);
    } catch (err) {
      if (!req.meta || req.metadata === 'none') throw err;
      console.warn('exportEncode: XMP embedding failed, retrying without XMP:', err);
      info = await buildTiffPipeline(req, false).toFile(tmp);
    }
    await hooks?.onStage?.('encoded');
    if ((req.colorSpace ?? 'srgb') === 'srgb') await appendIccProfileTag(tmp, await srgbIccProfileBytes());
    await hooks?.onStage?.('icc-attached');
    const { size } = await stat(tmp);
    if (req.noOverwrite && hooks?.beforeClaim) await hooks.beforeClaim();
    let path = req.outPath;
    if (req.noOverwrite) path = await claimWithoutOverwrite(tmp, req.outPath);
    else await rename(tmp, req.outPath);
    return { path, width: info.width, height: info.height, bytes: size };
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
