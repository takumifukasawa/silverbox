/**
 * Export file formats (docs/spec/features-next-2.md G9). The format is never
 * stored on a document: every export path (single export, CLI, batch)
 * carries it as the output path's extension, and main's encoder picks the
 * encoder from that extension alone. A single export gets the extension from
 * the save dialog's filter, the CLI from `--format`, a batch from
 * `settings.export.format` (or `BatchExportOptions.format`).
 *
 * - `jpeg` / `png`: 8-bit, RGBA8 pixels from the renderer (unchanged).
 * - `tiff`: 16-bit RGB (deflate + horizontal predictor), packed RGB u16
 *   pixels from the renderer's 16-bit readback (renderToPixels16).
 *
 * Isomorphic (main, preload and renderer import it), so no node imports.
 */
export type ExportFormat = 'jpeg' | 'png' | 'tiff';

export const EXPORT_FORMAT_VALUES: readonly ExportFormat[] = ['jpeg', 'png', 'tiff'];

export function isExportFormat(v: unknown): v is ExportFormat {
  return typeof v === 'string' && (EXPORT_FORMAT_VALUES as readonly string[]).includes(v);
}

/** The extension (with the dot) a new file of this format gets: `.jpg`, `.png`, `.tif`. */
export function exportFormatExtension(format: ExportFormat): string {
  return format === 'tiff' ? '.tif' : format === 'png' ? '.png' : '.jpg';
}

/** The format an output path's extension selects (case-insensitive: .jpg/.jpeg, .png, .tif/.tiff); null for anything else. */
export function exportFormatFromPath(path: string): ExportFormat | null {
  const m = /\.([^./\\]+)$/.exec(path);
  const ext = m ? m[1]!.toLowerCase() : '';
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg';
  if (ext === 'png') return 'png';
  if (ext === 'tif' || ext === 'tiff') return 'tiff';
  return null;
}
