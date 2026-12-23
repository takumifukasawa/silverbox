/**
 * `<userData>/settings.json` — main-process owned, text-first app preferences.
 *
 * Same atomic-write discipline as writeSidecar in index.ts (write to a temp
 * file next to the target, rename over it) so a crash mid-save never leaves a
 * truncated settings.json. Sanitization follows graphDoc's parseGraphDoc
 * pattern: missing/invalid known fields fall back to defaults, and unknown
 * top-level fields (a newer Silverbox's not-yet-understood keys) are
 * preserved verbatim across a read→settingsUpdate→write round-trip — DESIGN.md
 * §9 ("documents outlive versions") applies to this document too.
 */
import { app } from 'electron';
import { sanitizeLanguage } from '../../shared/language';
import { sanitizePanelLayout } from '../../shared/panelLayout';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_SETTINGS,
  SETTINGS_VERSION,
  type ExportColorSpace,
  type ExportFormat,
  type ExportMetadataPolicy,
  type ExportPreset,
  type ExportSettingsShape,
  type ExportSharpen,
  type Settings,
  isExportColorSpace,
  isExportSharpen,
} from '../../shared/ipc';
import { isExportFormat } from '../../shared/exportFormat';

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

async function atomicWriteFile(target: string, content: string): Promise<void> {
  const tmpDir = await mkdtemp(join(dirname(target), '.silverbox-save-'));
  const tmpFile = join(tmpDir, 'settings.json');
  try {
    await writeFile(tmpFile, content, 'utf8');
    await rename(tmpFile, target);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Known export fields are validated with a default fallback; any OTHER key
 * rides through unchanged (spec F4 — a newer build's export field survives
 * this build's read→save round-trip, the same promise sanitizeSettings makes
 * for top-level keys). The renderer only ever reads the known fields off
 * this shape, so an unknown key never reaches the encoder.
 */
function sanitizeExportSettings(raw: unknown): ExportSettingsShape {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const defaults = DEFAULT_SETTINGS.export;
  const quality =
    typeof src.quality === 'number' && Number.isFinite(src.quality)
      ? Math.min(100, Math.max(1, Math.round(src.quality)))
      : defaults.quality;
  const maxDim =
    typeof src.maxDim === 'number' && Number.isFinite(src.maxDim) && src.maxDim > 0
      ? Math.round(src.maxDim)
      : null;
  const metadata: ExportMetadataPolicy =
    src.metadata === 'all' || src.metadata === 'minimal' || src.metadata === 'none' ? src.metadata : defaults.metadata;
  const colorSpace: ExportColorSpace =
    isExportColorSpace(src.colorSpace) ? src.colorSpace : defaults.colorSpace;
  // Absent (a settings.json or preset from before output sharpening) or
  // invalid → 'none', which exports byte-identically to before.
  const sharpen: ExportSharpen = isExportSharpen(src.sharpen) ? src.sharpen : 'none';
  // Batch export file format (spec G9). Absent (a settings.json from before
  // TIFF export) or invalid → 'jpeg', the batch's `.jpg` output until now.
  const format: ExportFormat = isExportFormat(src.format) ? src.format : 'jpeg';
  return { ...src, quality, maxDim, metadata, colorSpace, sharpen, format };
}

/**
 * Export presets share sanitizeExportSettings' validation and unknown-key
 * passthrough, minus `format`: the file format is not part of a preset (spec
 * G9), so neither the filled-in default nor a stored value rides through —
 * applying a preset can never switch the batch's format.
 */
function sanitizeExportPresets(raw: unknown): ExportPreset[] {
  if (!Array.isArray(raw)) return [];
  const presets: ExportPreset[] = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object' || typeof (p as Record<string, unknown>).name !== 'string') continue;
    const { format: _format, ...rest } = sanitizeExportSettings(p);
    presets.push({ ...rest, name: (p as Record<string, unknown>).name as string });
  }
  return presets;
}

/**
 * Sanitize an untrusted settings.json payload: every KNOWN field is validated
 * with a default fallback, while any OTHER top-level key on `raw` rides
 * through unchanged (spread first, known fields overwritten after) so a
 * future schema's fields survive an older build's round-trip untouched.
 */
export function sanitizeSettings(raw: unknown): Settings {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const result: Record<string, unknown> = { ...src };
  result.settingsVersion = SETTINGS_VERSION;
  result.language = sanitizeLanguage(src.language);
  result.autosaveSidecar =
    typeof src.autosaveSidecar === 'boolean' ? src.autosaveSidecar : DEFAULT_SETTINGS.autosaveSidecar;
  result.previewLongEdge =
    typeof src.previewLongEdge === 'number' && Number.isFinite(src.previewLongEdge) && src.previewLongEdge > 0
      ? src.previewLongEdge
      : DEFAULT_SETTINGS.previewLongEdge;
  result.baselineExposureEV =
    typeof src.baselineExposureEV === 'number' && Number.isFinite(src.baselineExposureEV)
      ? Math.min(5, Math.max(-5, src.baselineExposureEV))
      : DEFAULT_SETTINGS.baselineExposureEV;
  result.export = sanitizeExportSettings(src.export);
  result.exportPresets = sanitizeExportPresets(src.exportPresets);
  // Quick-project directory (project-storage migration): shared/ipc.ts's
  // DEFAULT_SETTINGS can't compute a real path (it's isomorphic, no
  // node:os) — this is the one place the actual default gets resolved, a
  // real VISIBLE folder under the user's home, never an app-internal cache
  // (see Settings.quickProjectDir's doc comment for the hidden-library
  // failure mode this avoids).
  result.quickProjectDir =
    typeof src.quickProjectDir === 'string' && src.quickProjectDir.trim() !== ''
      ? src.quickProjectDir
      : join(homedir(), 'Silverbox', 'Quick');
  // The visible library (docs/brief-bank/linked-looks-stage-e.md semantic
  // 1): same "this file can't call os.homedir(), so THIS is the one place
  // the real default gets resolved" reasoning as quickProjectDir just above.
  // A real, visible folder under the user's home — see Settings.libraryDir's
  // doc comment.
  result.libraryDir =
    typeof src.libraryDir === 'string' && src.libraryDir.trim() !== '' ? src.libraryDir : join(homedir(), 'Silverbox', 'Library');
  // In-engine ML denoise (denoise v2, stage 1): consent is a plain boolean
  // (see Settings.denoiseModelConsent's doc comment for why it persists
  // forever once true — "once per install, not per session"); the URL
  // override is lenient like everything else here (a non-string ⇒ default).
  result.denoiseModelConsent = src.denoiseModelConsent === true;
  result.denoiseModelUrl = typeof src.denoiseModelUrl === 'string' ? src.denoiseModelUrl : DEFAULT_SETTINGS.denoiseModelUrl;
  // Preset scoping (docs/brief-bank/preset-scoping-and-export-overrides.md
  // §1): last-used Save-dialog family checkboxes. Shape-only validation —
  // an unrecognized family id (a newer build's) is a normal string, not
  // rejected here; presetFamilies.ts's isKnownFamilyId is where semantic
  // filtering happens, at the one call site that needs it.
  result.presetSaveFamilies = Array.isArray(src.presetSaveFamilies)
    ? src.presetSaveFamilies.filter((id): id is string => typeof id === 'string')
    : DEFAULT_SETTINGS.presetSaveFamilies;
  // Linked looks (docs/brief-bank/linked-looks-stage-b.md): last-used
  // Create-shared-look dialog family checkboxes — same shape-only
  // validation as presetSaveFamilies above.
  result.sharedLookFamilies = Array.isArray(src.sharedLookFamilies)
    ? src.sharedLookFamilies.filter((id): id is string => typeof id === 'string')
    : DEFAULT_SETTINGS.sharedLookFamilies;
  // Panel layout: lenient per field (shared/panelLayout.ts); sizes are
  // clamped against the live window in the renderer, not here.
  result.panelLayout = sanitizePanelLayout(src.panelLayout);
  if (src.panelLayoutTest !== undefined) result.panelLayoutTest = sanitizePanelLayout(src.panelLayoutTest);
  result.rawOpenPreset = typeof src.rawOpenPreset === 'string' ? src.rawOpenPreset : DEFAULT_SETTINGS.rawOpenPreset;
  if (src.rawOpenPresetTest !== undefined) {
    result.rawOpenPresetTest = typeof src.rawOpenPresetTest === 'string' ? src.rawOpenPresetTest : '';
  }
  return result as unknown as Settings;
}

let cache: Settings | null = null;
let loading: Promise<Settings> | null = null;
let updateQueue = Promise.resolve();

/** Read + sanitize settings.json, writing fresh defaults if it is missing. */
export async function readSettings(): Promise<Settings> {
  if (cache) return cache;
  loading ??= loadSettings().finally(() => {
    loading = null;
  });
  return loading;
}

async function loadSettings(): Promise<Settings> {
  const target = settingsPath();
  let raw: unknown = null;
  try {
    raw = JSON.parse(await readFile(target, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('settings.json unreadable, falling back to defaults:', err);
    }
  }
  const sanitized = sanitizeSettings(raw);
  // Missing file (first run) or a payload sanitization changed (malformed
  // JSON, older/newer known-field shapes) — persist the sanitized result so
  // the file on disk always reflects what this build will actually read back.
  if (raw === null || JSON.stringify(raw) !== JSON.stringify(sanitized)) {
    await atomicWriteFile(target, JSON.stringify(sanitized, null, 2) + '\n');
  }
  cache = sanitized;
  return sanitized;
}

/** Merge `partial` into the persisted settings (one level deep for `export`), persist, return the full result. */
export function updateSettings(partial: Partial<Settings>): Promise<Settings> {
  const update = updateQueue.then(() => persistSettingsUpdate(partial));
  // A failed write rejects its caller while leaving the queue available for later updates.
  updateQueue = update.then(() => {}, () => {});
  return update;
}

async function persistSettingsUpdate(partial: Partial<Settings>): Promise<Settings> {
  const current = await readSettings();
  const merged: Record<string, unknown> = { ...current, ...partial };
  if (partial && typeof partial === 'object' && 'export' in partial && partial.export) {
    merged.export = { ...current.export, ...partial.export };
  }
  const sanitized = sanitizeSettings(merged);
  await atomicWriteFile(settingsPath(), JSON.stringify(sanitized, null, 2) + '\n');
  cache = sanitized;
  return sanitized;
}
