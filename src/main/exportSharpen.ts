/**
 * Output sharpening (docs/spec/features-next-2.md F) — main-process side.
 *
 * Applied after the long-edge resize and before the encode, with sharp's
 * `sharpen` (libvips `vips_sharpen`: an unsharp mask on the L channel of
 * LabS, so it never shifts hue). `sigma` is the Gaussian radius in output
 * pixels; `m1` is the slope for "flat" detail (an L* step below libvips'
 * `x1`, default 2) and `m2` the slope for "jagged" detail (edges, texture).
 * A low `m1` keeps smooth skies and sensor noise from being amplified while
 * `m2` crisps real edges.
 *
 * 'none' never calls `sharpen` at all (callers check `sharpenParams` for
 * null), so those exports stay byte-identical to a build without this file.
 *
 * Bit depth: LabS stores a* and b* as 1/256 steps, so a 16-bit sharpen moves a
 * flat, saturated colour by up to ~41/65535 in its darkest channel — enough
 * to flip the encoder's 16 → 8-bit reduction by one code. An 8-bit sharpen
 * of a flat colour is exact. imageExport.ts therefore always sharpens the
 * 8-bit pixels, including on the Display P3 path (which otherwise widens to
 * 16-bit for its attach-only ICC, see exportIcc.ts); that also makes the
 * strength identical between sRGB and P3 exports.
 */
import type { SharpenOptions } from 'sharp';
import type { ExportSharpen } from '../../shared/ipc';

/**
 * Per-strength sharp parameters (spec F5). Tunable "feel" constants, picked
 * by eye on real photos exported at a 2048 px long edge — calibration
 * candidates against Lightroom's "Sharpen for Screen" low/standard/high.
 * `m1` stays small so noise in smooth, dark areas (the main failure of a
 * strong output sharpen) grows less than edge detail does; at 'high' the
 * noise of a dim RAW still visibly coarsens, which is the price of that
 * strength. libvips' x1/y2/y3 (flat/jagged threshold, max brightening and
 * darkening) keep sharp's defaults. Measured on the 2048 px test photos,
 * the luma gradient energy grows to about 1.1x / 1.5x / 2.1x of 'none'.
 */
export const EXPORT_SHARPEN_LOW: SharpenOptions = { sigma: 0.6, m1: 0.1, m2: 1.0 };
export const EXPORT_SHARPEN_STANDARD: SharpenOptions = { sigma: 0.8, m1: 0.2, m2: 1.5 };
export const EXPORT_SHARPEN_HIGH: SharpenOptions = { sigma: 1.0, m1: 0.3, m2: 2.0 };

/** sharp `sharpen` options for a strength; null for 'none' (do not sharpen). Throws on a value outside ExportSharpen. */
export function sharpenParams(strength: ExportSharpen | undefined): SharpenOptions | null {
  switch (strength ?? 'none') {
    case 'none':
      return null;
    case 'low':
      return EXPORT_SHARPEN_LOW;
    case 'standard':
      return EXPORT_SHARPEN_STANDARD;
    case 'high':
      return EXPORT_SHARPEN_HIGH;
    default:
      throw new Error(`exportEncode: sharpen must be none|low|standard|high, got ${JSON.stringify(strength)}`);
  }
}
