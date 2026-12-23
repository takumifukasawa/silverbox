/** What the batch export dialog says, apart from its fixed labels (BatchExportDialog.tsx). */
import type { BatchExportPhotoResult, BatchExportPrecondition, BatchExportSummary } from '../store/batchExport';

export const photosText = (n: number) => `${n} photo${n === 1 ? '' : 's'}`;

export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 1));

/** The engine's reasons start in lower case, to follow "error:" in a log; Electron puts its own prefix before an error thrown in main. */
export function sentence(text: string): string {
  const plain = text.replace(/Error invoking remote method '[^']*': (?:Error: )?/, '');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

/** Why a run did not start: what happened, the folders it is about, and what to do. */
export type StartProblem = { reason: string; dirs: { dir: string; error: string }[]; help: string };

/** Node's "EACCES: permission denied, open '<probe file>'" without the probe file, which no longer exists. */
const withoutProbe = (error: string) => error.replace(/, \w+ '.*'$/, '');

export function startProblem(p: Exclude<BatchExportPrecondition, { kind: 'ready' | 'will-autosave' | 'needs-save-confirmation' }>): StartProblem {
  if (p.kind === 'destination-unwritable') {
    return {
      reason: p.dirs.length === 1 ? 'This folder does not take new files:' : 'These folders do not take new files:',
      dirs: p.dirs.map((d) => ({ dir: d.dir, error: withoutProbe(d.error) })),
      help: 'Choose another destination, or allow writing there, then export again.',
    };
  }
  const reason = sentence(p.reason);
  if (p.kind === 'blocked') return { reason, dirs: [], help: 'Export again when this no longer applies.' };
  // some of the engine's reasons already say what to do
  if (/try again$/.test(p.reason)) return { reason, dirs: [], help: 'The edits are still in the open photo.' };
  return {
    reason,
    dirs: [],
    help: 'The edits are still in the open photo. Export again once it can be saved, or open another photo first.',
  };
}

/** "3 exported · 1 exported with warnings · 1 failed · 2 not exported": the counts that are not 0. */
export function summaryCounts(s: BatchExportSummary): { status: BatchExportPhotoResult['status']; text: string }[] {
  const counts = [
    { status: 'ok' as const, n: s.succeeded, text: 'exported' },
    { status: 'warning' as const, n: s.warned, text: 'exported with warnings' },
    { status: 'failed' as const, n: s.failed, text: 'failed' },
    { status: 'skipped' as const, n: s.skipped, text: 'not exported' },
  ];
  return counts.filter((c) => c.n > 0).map((c) => ({ status: c.status, text: `${c.n} ${c.text}` }));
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
      reasons: [...(r.error !== null ? [r.error] : []), ...r.warnings].map(sentence),
      files: r.outputs.map(fileName),
    }))
    .sort((a, b) => ORDER[a.status] - ORDER[b.status]);
}
