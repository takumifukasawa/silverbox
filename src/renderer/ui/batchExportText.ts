/** What the batch export dialog says, apart from its fixed labels (BatchExportDialog.tsx). */
import type { BatchExportPhotoResult, BatchExportPrecondition, BatchExportSummary } from '../store/batchExport';
import { currentLanguage, text } from '../i18n';
import { REASONS_JA } from '../i18n/exportDialogs';
import { notices } from '../i18n/notices';

export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 1));

/** The engine's reasons start in lower case, to follow "error:" in a log; Electron puts its own prefix before an error thrown in main. */
export function sentence(text: string): string {
  const plain = text.replace(/Error invoking remote method '[^']*': (?:Error: )?/, '');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

/** A reason in the language shown now; one that is not in REASONS_JA (an error of the OS) stays as it is. */
export function reasonText(reason: string): string {
  if (currentLanguage() === 'ja') {
    for (const [form, japanese] of REASONS_JA) {
      const m = form.exec(reason);
      if (m) return japanese(...m.slice(1));
    }
  }
  return reason;
}

/** Why a run did not start: what happened, the folders it is about, and what to do. */
export type StartProblem = { reason: string; dirs: { dir: string; error: string }[]; help: string };

/** Node's "EACCES: permission denied, open '<probe file>'" without the probe file, which no longer exists. */
const withoutProbe = (error: string) => error.replace(/, \w+ '.*'$/, '');

/** The store words these in the language shown, so both are looked for. */
const SAYS_TO_RETRY = new Set([notices.en, notices.ja].flatMap((n) => [n.selectionKeptChanging, n.editedWhileSaving]));

export function startProblem(p: Exclude<BatchExportPrecondition, { kind: 'ready' | 'will-autosave' | 'needs-save-confirmation' }>): StartProblem {
  const t = text('exportDialogs');
  if (p.kind === 'destination-unwritable') {
    return {
      reason: t.unwritable(p.dirs.length),
      dirs: p.dirs.map((d) => ({ dir: d.dir, error: withoutProbe(d.error) })),
      help: t.unwritableHelp,
    };
  }
  const reason = sentence(reasonText(p.reason));
  if (p.kind === 'blocked') return { reason, dirs: [], help: t.blockedHelp };
  // some of the engine's reasons already say what to do
  if (/try again$/.test(p.reason) || SAYS_TO_RETRY.has(p.reason)) return { reason, dirs: [], help: t.editsKept };
  return { reason, dirs: [], help: t.cannotSaveHelp };
}

/** "3 exported · 1 exported with warnings · 1 failed · 2 not exported": the counts that are not 0. */
export function summaryCounts(s: BatchExportSummary): { status: BatchExportPhotoResult['status']; text: string }[] {
  const t = text('exportDialogs').counts;
  const counts = [
    { status: 'ok' as const, n: s.succeeded },
    { status: 'warning' as const, n: s.warned },
    { status: 'failed' as const, n: s.failed },
    { status: 'skipped' as const, n: s.skipped },
  ];
  return counts.filter((c) => c.n > 0).map(({ status, n }) => ({ status, text: t[status](n) }));
}

export type ResultRow = {
  input: string;
  name: string;
  /** Only when another photo of the run has the same name. */
  folder: string | null;
  status: BatchExportPhotoResult['status'];
  reasons: string[];
  /** The names of the files written; a failed photo can have some, with "all outputs". */
  files: string[];
};

const ORDER: Record<BatchExportPhotoResult['status'], number> = { failed: 0, warning: 1, ok: 2, skipped: 3 };

/** One row per photo, the ones to look at first; run order within a status. */
export function resultRows(results: readonly BatchExportPhotoResult[]): ResultRow[] {
  const names = results.map((r) => fileName(r.input));
  return results
    .map((r, i) => ({
      input: r.input,
      name: names[i]!,
      folder: names.filter((n) => n === names[i]).length > 1 ? folderOf(r.input) : null,
      status: r.status,
      reasons: [...(r.error !== null ? [r.error] : []), ...r.warnings].map((reason) => sentence(reasonText(reason))),
      files: r.outputs.map(fileName),
    }))
    .sort((a, b) => ORDER[a.status] - ORDER[b.status]);
}
