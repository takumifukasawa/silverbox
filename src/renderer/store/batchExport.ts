/**
 * Batch export of the filmstrip selection (docs/spec/features-next.md, A) —
 * the pure half: which photos, which outputs, whether it may start, the
 * end-of-run summary, and the "is this a user edit?" test the store uses to
 * freeze the document while a batch runs. appStore.ts's `startBatchExport`
 * is the impure loop (open, render, write, restore) built on top of these.
 */
import type { ExportOverrides } from '../engine/graph/graphDoc';
import type { ExportFormat } from '../../../shared/exportFormat';

/** Which outputs of each photo to export (A4). `name` never falls back to another output — a photo without it fails, same as the CLI's `--output <name>`. */
export type BatchExportOutputChoice = { kind: 'first' } | { kind: 'all' } | { kind: 'name'; name: string };

export interface BatchExportOptions {
  output: BatchExportOutputChoice;
  /** Destination folder; null = next to each photo (A5). */
  outDir: string | null;
  /** Dialog fallbacks — an output node's own export overrides still win per field. */
  overrides?: ExportOverrides;
  /**
   * File format of every file of the run (docs/spec/features-next-2.md G9):
   * names end in `.jpg`/`.png`/`.tif`, and 'tiff' writes 16-bit TIFFs.
   * Absent → `settings.export.format` (sanitized to 'jpeg' when never set).
   * Never overridden per output.
   */
  format?: ExportFormat;
  /**
   * The "保存して書き出す" answer to a `needs-save-confirmation` precondition
   * (A3): save the open photo's edits first, then start. Without it a dirty
   * doc with autosave OFF does not start.
   */
  saveFirst?: boolean;
  /** Called once when the run starts, after every check; never when it is refused. */
  onStart?: () => void;
}

/**
 * Whether a batch may start right now (A3), for the dialog to act on:
 * - `ready`: start.
 * - `will-autosave`: unsaved edits, autosave ON — start saves them first (waits for the save), no question to ask.
 * - `needs-save-confirmation`: unsaved edits, autosave OFF — ask "保存して書き出す / キャンセル"; start again with `saveFirst`.
 * - `cannot-save`: unsaved edits that cannot be saved (e.g. the look file is unreadable) — do not start, show `reason`.
 * - `blocked`: something else prevents a start (fewer than 2 photos, a batch or export already running, …).
 * - `destination-unwritable`: a folder the run would write into does not take a new file (checked once per
 *   folder before anything renders) — do not start, show `reason`; `dirs` lists each failing folder and why.
 */
export type BatchExportPrecondition =
  | { kind: 'ready' }
  | { kind: 'will-autosave' }
  | { kind: 'needs-save-confirmation' }
  | { kind: 'cannot-save'; reason: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'destination-unwritable'; reason: string; dirs: { dir: string; error: string }[] };

export interface BatchPreconditionInput {
  photoCount: number;
  running: boolean;
  imageLoading: boolean;
  exportBusy: boolean;
  hasRenderer: boolean;
  graphDirty: boolean;
  autosave: boolean;
  /** Why the open photo's look cannot be saved right now; null when it can. */
  saveBlockedReason: string | null;
}

/** Per-photo outcome (A8). `skipped` = never reached because the batch was cancelled. */
export interface BatchExportPhotoResult {
  input: string;
  status: 'ok' | 'warning' | 'failed' | 'skipped';
  /** Files actually written (their final, de-duplicated names). */
  outputs: string[];
  warnings: string[];
  error: string | null;
}

export interface BatchExportSummary {
  total: number;
  succeeded: number;
  warned: number;
  failed: number;
  skipped: number;
  cancelled: boolean;
  /** Set when the originally open photo could not be reopened (A10); the filmstrip list and selection were still restored. */
  restoreError: string | null;
  results: BatchExportPhotoResult[];
}

/**
 * Store-visible batch state for the dialog (A7). `running` stays true until
 * the original photo has been restored; `summary` is set once it has.
 */
export interface BatchExportState {
  running: boolean;
  total: number;
  /** Photos finished so far (any outcome). */
  completed: number;
  /** The photo being exported now; null between photos and after the run. */
  currentPath: string | null;
  /** Cancel was requested; takes effect before the next photo starts. */
  cancelRequested: boolean;
  summary: BatchExportSummary | null;
}

/** The photos a batch covers (A1): the open photo first, then the secondary selection, duplicates removed. */
export function batchExportPhotoPaths(imagePath: string | null, selection: readonly string[]): string[] {
  return Array.from(new Set([...(imagePath ? [imagePath] : []), ...selection]));
}

/** The folders a run writes into (A5): the chosen folder, or each photo's own folder once. */
export function batchDestinationDirs(photos: readonly string[], outDir: string | null): string[] {
  if (outDir !== null) return [outDir];
  return Array.from(new Set(photos.map((p) => p.slice(0, Math.max(p.lastIndexOf('/'), 1)))));
}

/**
 * The start-or-not verdict of the destination check: null when every folder
 * takes a new file. With no chosen folder (`outDir` null) a photo folder
 * that does not exist is not a reason to stop the run — that photo is
 * missing and fails on its own (A8), like any other missing photo.
 */
export function resolveDestinationCheck(
  checks: readonly { dir: string; error: string | null }[],
  outDir: string | null
): Extract<BatchExportPrecondition, { kind: 'destination-unwritable' }> | null {
  const failing = checks.filter(
    (c): c is { dir: string; error: string } => c.error !== null && !(outDir === null && /ENOENT/.test(c.error))
  );
  if (failing.length === 0) return null;
  const reason =
    failing.length === 1
      ? `cannot write to ${failing[0]!.dir}: ${failing[0]!.error}`
      : `cannot write to ${failing.length} folders: ${failing.map((f) => f.dir).join(', ')}`;
  return { kind: 'destination-unwritable', reason, dirs: failing };
}

export function resolveBatchPrecondition(i: BatchPreconditionInput): BatchExportPrecondition {
  if (i.running) return { kind: 'blocked', reason: 'a batch export is already running' };
  if (i.photoCount < 2) return { kind: 'blocked', reason: 'select 2 or more photos to export them together' };
  if (i.imageLoading) return { kind: 'blocked', reason: 'a photo is still opening' };
  if (i.exportBusy) return { kind: 'blocked', reason: 'another export is running' };
  if (!i.hasRenderer) return { kind: 'blocked', reason: 'the renderer is not ready' };
  if (!i.graphDirty) return { kind: 'ready' };
  if (i.saveBlockedReason !== null) return { kind: 'cannot-save', reason: i.saveBlockedReason };
  return i.autosave ? { kind: 'will-autosave' } : { kind: 'needs-save-confirmation' };
}

/**
 * Resolve the output choice against ONE photo's own output nodes (A4) —
 * name-based because node ids differ between photos. `suffix` is the
 * `-<出力名>` part of the file name: only when one photo writes 2+ files
 * (`all` on a multi-output doc), matching exportSelectedOutputs and the CLI.
 */
export function resolveBatchTargets(
  outputs: readonly { id: string; name: string }[],
  choice: BatchExportOutputChoice
): { targets: { id: string; suffix: string | null }[] } | { error: string } {
  if (outputs.length === 0) return { error: 'document has no output nodes' };
  const picked =
    choice.kind === 'all' ? outputs : choice.kind === 'name' ? outputs.filter((o) => o.name === choice.name) : outputs.slice(0, 1);
  if (picked.length === 0) return { error: `no output named "${choice.kind === 'name' ? choice.name : ''}"` };
  return { targets: picked.map((o) => ({ id: o.id, suffix: picked.length > 1 ? o.name : null })) };
}

export function summarizeBatchResults(
  results: BatchExportPhotoResult[],
  cancelled: boolean,
  restoreError: string | null
): BatchExportSummary {
  const count = (s: BatchExportPhotoResult['status']) => results.filter((r) => r.status === s).length;
  return {
    total: results.length,
    succeeded: count('ok'),
    warned: count('warning'),
    failed: count('failed'),
    skipped: count('skipped'),
    cancelled,
    restoreError,
    results,
  };
}

/**
 * The store-level freeze (A11, "グラフとパラメータの編集"): while a batch
 * runs, an update that edits the document is dropped. An edit is anything
 * that touches the undo stack, marks the doc dirty, or replaces the graph
 * without explicitly calling it clean (an open's commit always sets
 * `graphDirty: false`, which is how the batch's own opens get through).
 * Checked against the partial an update returns, not the merged state.
 */
export function isBlockedBatchUpdate(
  prev: { graph: unknown; undoStack: unknown },
  next: { graph?: unknown; graphDirty?: boolean; undoStack?: unknown }
): boolean {
  if ('undoStack' in next && next.undoStack !== prev.undoStack) return true;
  if (next.graphDirty === true) return true;
  if ('graph' in next && next.graph !== prev.graph && next.graphDirty !== false) return true;
  return false;
}
