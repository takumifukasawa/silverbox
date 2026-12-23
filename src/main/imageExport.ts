/**
 * Export encoder (REBUILD-SPEC §15) — main-process side.
 *
 * The renderer runs the graph at full resolution and reads back display-
 * encoded pixels (in the primaries and curve of `req.colorSpace`); this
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
 * identity for both sRGB and P3 (S0; docs/decisions/0007). There is no such
 * identity for AdobeRGB, whose JPEG/PNG passes its profile through a tagged
 * intermediate image (exportIcc.ts), nor for a 16-bit sRGB or AdobeRGB TIFF,
 * which gets its profile appended to the finished file (tiffIccTag.ts).
 * Orientation is baked into the pixels (applied once at decode), so no
 * Orientation tag is written.
 */
import { rename, rm, stat } from 'node:fs/promises';
import sharp, { type OutputInfo, type Sharp } from 'sharp';
import {
  adobeRgbIccProfileBytes,
  exportSourceImage,
  exportSourceImageRgb8,
  iccProfileName,
  srgbIccProfileBytes,
  taggedAdobeRgbImage,
} from './exportIcc';
import { sharpenParams } from './exportSharpen';
import { buildReproductionInfo, buildXmpPacket, cameraXmpProperties, exposureTime, rational, reproductionXmpProperties } from './exportXmp';
import { claimWithoutOverwrite, tempPathFor } from './noOverwrite';
import { appendIccProfileTag } from './tiffIccTag';
import { exportFormatFromPath } from '../../shared/exportFormat';
import type {
  ExportColorSpace,
  ExportEncodeRequest,
  ExportEncodeResult,
  ExportExifMeta,
  ExportMetadataPolicy,
  ReproductionInfo,
} from '../../shared/ipc';

/**
 * A 16-bit TIFF's resolution tags (spec G): sharp's default is 1 px/mm,
 * which viewers show as 25.4 ppi. 72 ppi matches what our JPEG output
 * carries. sharp takes px/mm; with `resolutionUnit: 'inch'` libvips writes
 * xres × 25.4 = 72/1 exactly (checked with sips and tiffinfo).
 */
const TIFF_PPI = 72;
const TIFF_PX_PER_MM = TIFF_PPI / 25.4;

/**
 * Which metadata one encode attempt carries: `camera` = the EXIF block
 * (JPEG/PNG) or the camera XMP properties (TIFF); `reproduction` = the
 * reproduction JSON in its own XMP namespace (spec H), as `json`.
 */
interface MetadataParts {
  camera: boolean;
  reproduction: string | null;
}

/** Test-harness hooks of an encode (main/index.ts wires them from SILVERBOX_TEST_* env vars only). */
export interface EncodeHooks {
  beforeClaim?: () => Promise<void>;
  onStage?: (stage: TiffWriteStage) => void | Promise<void>;
  /** Make every encode attempt that carries the reproduction info throw, as a sharp failure would (verify-exportsettings). */
  failReproduction?: boolean;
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
 * AdobeRGB always takes that read-back, so its stored pixels are what an sRGB
 * export would store, and comes back with its profile already attached.
 */
async function preparedSource(req: ExportEncodeRequest): Promise<Sharp> {
  const { width, height, maxDim } = req;
  const colorSpace: ExportColorSpace = req.colorSpace ?? 'srgb';
  const sharpen = sharpenParams(req.sharpen);
  const resize = (img: Sharp): Sharp =>
    maxDim && maxDim > 0 && maxDim < Math.max(width, height)
      ? img.resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
      : img;
  if (!sharpen && colorSpace !== 'adobergb') return resize(exportSourceImage(req.data, width, height, colorSpace));
  // sharp always applies `sharpen` after `resize`, whatever the call order.
  const resized = resize(exportSourceImage(req.data, width, height, 'srgb'));
  const finished = sharpen ? resized.sharpen(sharpen) : resized;
  if (colorSpace === 'srgb') return finished;
  const { data, info } = await finished.raw().toBuffer({ resolveWithObject: true });
  const rgb = new Uint8Array(data.buffer, data.byteOffset, data.length);
  if (colorSpace === 'adobergb') return taggedAdobeRgbImage(rgb, info.width, info.height);
  return exportSourceImageRgb8(rgb, info.width, info.height, colorSpace);
}

async function buildPipeline(req: ExportEncodeRequest, parts: MetadataParts): Promise<Sharp> {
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
  // source up that way (an AdobeRGB source already carries its profile).
  if (colorSpace !== 'adobergb') img = img.withIccProfile(iccProfileName(colorSpace));
  if (parts.camera && policy !== 'none' && req.meta) img = img.withExif(buildExif(req.meta, policy));
  // Reproduction info (spec H): its own XMP packet; the EXIF block and the
  // ICC profile above are the same with or without it.
  if (parts.reproduction !== null) {
    const xmp = buildXmpPacket(reproductionXmpProperties(parts.reproduction));
    if (xmp) img = img.withXmp(xmp);
  }
  return img;
}

/**
 * The 16-bit TIFF pipeline (spec G1/G6/G7/G8): packed RGB16 in, resized and
 * sharpened in 16-bit (the 8-bit detour of the JPEG/PNG path would throw the
 * extra precision away; a flat colour moves by at most ~41/65535 in the
 * sharpen's LabS round trip, see exportSharpen.ts), always written as
 * `rgb16` with deflate + horizontal predictor (sharp's TIFF default is JPEG,
 * which is 8-bit). sharp treats 16-bit input as Display P3, so
 * `withIccProfile('p3')` only attaches; sRGB and AdobeRGB get no profile here
 * and the caller appends one to the finished file (tiffIccTag.ts). `quality`
 * is not used.
 */
function buildTiffPipeline(req: ExportEncodeRequest, parts: MetadataParts): Sharp {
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
  // One packet: the camera properties and the reproduction info (spec H) side by side.
  const xmp = buildXmpPacket([
    ...(parts.camera ? cameraXmpProperties(req.meta, policy) : []),
    ...(parts.reproduction !== null ? reproductionXmpProperties(parts.reproduction) : []),
  ]);
  if (xmp) img = img.withXmp(xmp);
  return img.tiff({
    compression: 'deflate',
    predictor: 'horizontal',
    xres: TIFF_PX_PER_MM,
    yres: TIFF_PX_PER_MM,
    resolutionUnit: 'inch',
  });
}

/** Test-harness stage hooks of a TIFF write (main/index.ts wires them from SILVERBOX_TEST_EXPORT_FAULT); a throw there must leave nothing behind. */
export type TiffWriteStage = 'encoded' | 'icc-attached';

/**
 * What an export asks to embed, before any attempt: the camera metadata
 * unless the policy is 'none' (or there is none), and the reproduction info
 * (spec H) only under 'all' and only when the renderer sent it. Reproduction
 * info that cannot be built (bad input, JSON over the size limit) is dropped
 * here with a warning — the file is still written.
 */
function wantedMetadata(
  req: ExportEncodeRequest,
  appVersion: string
): { want: MetadataParts; info: ReproductionInfo | null; warnings: string[] } {
  const policy: ExportMetadataPolicy = req.metadata ?? 'all';
  const warnings: string[] = [];
  let reproduction: string | null = null;
  let info: ReproductionInfo | null = null;
  if (policy === 'all' && req.reproduction) {
    const built = buildReproductionInfo(req.reproduction, appVersion);
    if ('error' in built) warnings.push(`reproduction info was not embedded: ${built.error}`);
    else {
      reproduction = built.json;
      info = built.info;
    }
  }
  return { want: { camera: policy !== 'none' && req.meta !== undefined, reproduction }, info, warnings };
}

/**
 * Run `attempt` with the wanted metadata, and on a throw (libvips parses
 * EXIF strings and XMP at encode time — metadata problems must never sink
 * the export itself) retry with less: first without the reproduction info,
 * keeping the camera metadata that worked before spec H; then without the
 * camera metadata (the pre-H fallback), still trying the reproduction info;
 * then with nothing. Each combination runs at most once; with nothing to
 * drop there is no retry at all (unchanged from before). Throws the last
 * attempt's error when every attempt fails.
 */
async function encodeWithFallback<T>(
  want: MetadataParts,
  hooks: EncodeHooks | undefined,
  attempt: (parts: MetadataParts) => Promise<T>
): Promise<{ value: T; parts: MetadataParts; firstError: unknown }> {
  const candidates: MetadataParts[] = [
    want,
    { camera: want.camera, reproduction: null },
    { camera: false, reproduction: want.reproduction },
    { camera: false, reproduction: null },
  ];
  const tried = new Set<string>();
  let firstError: unknown = null;
  let lastError: unknown = null;
  for (const parts of candidates) {
    const key = `${parts.camera}|${parts.reproduction !== null}`;
    if (tried.has(key)) continue;
    tried.add(key);
    try {
      if (hooks?.failReproduction && parts.reproduction !== null) throw new Error('injected reproduction-info embedding failure');
      return { value: await attempt(parts), parts, firstError };
    } catch (err) {
      if (tried.size === 1) firstError = err;
      lastError = err;
      console.warn(
        `exportEncode: encode failed (camera metadata ${parts.camera ? 'on' : 'off'}, reproduction info ${parts.reproduction !== null ? 'on' : 'off'}), retrying with less metadata:`,
        err
      );
    }
  }
  throw lastError;
}

/** The warning for reproduction info that was wanted but did not make it into the file. */
function reproductionWarnings(want: MetadataParts, got: MetadataParts, firstError: unknown): string[] {
  if (want.reproduction === null || got.reproduction !== null) return [];
  const reason = firstError instanceof Error ? firstError.message : String(firstError);
  return [`reproduction info was not embedded: ${reason}`];
}

/**
 * `hooks.beforeClaim` (test harness only — main/index.ts wires it from
 * SILVERBOX_TEST_BATCH_WRITE_DELAY_MS): awaited between the encode and the
 * final-name claim of a `noOverwrite` write, so verify-batchexport can close
 * the window while a batch file is provably in flight. `hooks.onStage`
 * (test harness only, TIFF only): called after each stage of the TIFF write,
 * so verify-tiff can inject a failure there. `hooks.failReproduction` (test
 * harness only): see EncodeHooks.
 *
 * `appVersion` goes into the reproduction info (spec H1); main/index.ts
 * passes `app.getVersion()`.
 */
export async function encodeExport(req: ExportEncodeRequest, hooks?: EncodeHooks, appVersion = 'unknown'): Promise<ExportEncodeResult> {
  const format = exportFormatFromPath(req.outPath);
  const pixelFormat = req.pixelFormat ?? 'rgba8';
  if (format === 'tiff') {
    if (pixelFormat !== 'rgb16') throw new Error("exportEncode: a .tif/.tiff export needs pixelFormat 'rgb16'");
    const expected = req.width * req.height * 6;
    if (req.data.byteLength !== expected) {
      throw new Error(`exportEncode: pixel buffer is ${req.data.byteLength} bytes, expected ${expected}`);
    }
    sharpenParams(req.sharpen);
    return encodeTiff(req, hooks, appVersion);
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
  const { want, info, warnings } = wantedMetadata(req, appVersion);
  let encoded: { value: OutputInfo; parts: MetadataParts; firstError: unknown };
  try {
    encoded = await encodeWithFallback(want, hooks, async (parts) => (await buildPipeline(req, parts)).toFile(writePath));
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
  return withReproduction({ path, width: encoded.value.width, height: encoded.value.height, bytes: encoded.value.size }, info, encoded.parts, [
    ...warnings,
    ...reproductionWarnings(want, encoded.parts, encoded.firstError),
  ]);
}

/** Add the embedded reproduction info and any warnings to a result — both keys only when there is something to say. */
function withReproduction(
  result: ExportEncodeResult,
  info: ReproductionInfo | null,
  parts: MetadataParts,
  warnings: string[]
): ExportEncodeResult {
  return {
    ...result,
    ...(info !== null && parts.reproduction !== null ? { reproduction: info } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * A TIFF is ALWAYS written to a hidden temp file next to the destination
 * (unlike JPEG/PNG, also for a single export or the CLI): the sRGB or
 * AdobeRGB profile is appended to the finished file (spec G6), and a failure at any stage —
 * encode, profile append, claim — must leave neither a partial file nor the
 * temp file (G5). The final name is then claimed without overwrite for a
 * batch, or by a rename over the target (replacing it, as JPEG/PNG do) for
 * everything else.
 */
async function encodeTiff(req: ExportEncodeRequest, hooks: EncodeHooks | undefined, appVersion: string): Promise<ExportEncodeResult> {
  const tmp = tempPathFor(req.outPath);
  try {
    const { want, info, warnings } = wantedMetadata(req, appVersion);
    const encoded = await encodeWithFallback(want, hooks, (parts) => buildTiffPipeline(req, parts).toFile(tmp));
    await hooks?.onStage?.('encoded');
    const colorSpace = req.colorSpace ?? 'srgb';
    if (colorSpace === 'adobergb') await appendIccProfileTag(tmp, adobeRgbIccProfileBytes());
    else if (colorSpace === 'srgb') await appendIccProfileTag(tmp, await srgbIccProfileBytes());
    await hooks?.onStage?.('icc-attached');
    const { size } = await stat(tmp);
    if (req.noOverwrite && hooks?.beforeClaim) await hooks.beforeClaim();
    let path = req.outPath;
    if (req.noOverwrite) path = await claimWithoutOverwrite(tmp, req.outPath);
    else await rename(tmp, req.outPath);
    return withReproduction({ path, width: encoded.value.width, height: encoded.value.height, bytes: size }, info, encoded.parts, [
      ...warnings,
      ...reproductionWarnings(want, encoded.parts, encoded.firstError),
    ]);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
