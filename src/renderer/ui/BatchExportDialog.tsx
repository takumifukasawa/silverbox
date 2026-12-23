import { useRef, useState, type ReactNode } from 'react';
import type { ExportFormat } from '../../../shared/exportFormat';
import { outputName } from '../engine/graph/graphDoc';
import { useAppStore } from '../store/appStore';
import type { BatchExportOptions, BatchExportState, BatchExportSummary } from '../store/batchExport';
import {
  fileName,
  photosText,
  resultRows,
  sentence,
  startProblem,
  summaryCounts,
  type StartProblem,
} from './batchExportText';
import { ExportDefaultsRows, ExportPresetRows, type ExportForm } from './ExportSettingsRows';
import { Button, Dialog, DialogRow, Segmented, TextField } from './kit';
import { useScrollIntoView } from './useScrollIntoView';

const OUTPUT_ITEMS = [
  { id: 'first', label: 'First', tip: "Each photo's first output" },
  { id: 'all', label: 'All', tip: 'Every output of each photo, one file each' },
  { id: 'name', label: 'By name', tip: 'The output with this name in each photo' },
];
const FORMAT_ITEMS = [
  { id: 'jpeg', label: 'JPEG' },
  { id: 'png', label: 'PNG' },
  { id: 'tiff', label: 'TIFF 16-bit' },
];
const DESTINATION_ITEMS = [
  { id: 'own', label: "Each photo's folder" },
  { id: 'chosen', label: 'One folder' },
];

export type BatchChoices = {
  output: BatchExportOptions['output']['kind'];
  /** For output 'name'. */
  name: string;
  destination: 'own' | 'chosen';
  /** The chosen folder; kept while the destination is 'own'. */
  folder: string | null;
};

export const useBatchChoices = () =>
  useState<BatchChoices>({ output: 'first', name: '', destination: 'own', folder: null });

/**
 * The export dialog for 2 or more photos (docs/spec/features-next.md A): the choices, then the
 * progress while the batch runs, then its result. What it shows follows the store's `batchExport`
 * (null, running, with a summary), so a run it did not start itself is shown too.
 */
export function BatchExportDialog({ photoCount, form, choices, onChoices }: BatchFormProps) {
  const batch = useAppStore((s) => s.batchExport);
  if (batch?.summary) return <BatchResult summary={batch.summary} />;
  if (batch) return <BatchProgress batch={batch} />;
  return <BatchForm photoCount={photoCount} form={form} choices={choices} onChoices={onChoices} />;
}

type BatchFormProps = {
  photoCount: number;
  form: ExportForm;
  choices: BatchChoices;
  onChoices: (choices: BatchChoices) => void;
};

/** `starting`: startBatchExport is saving the open photo or checking the folders, before the run. */
type Phase = 'choosing' | 'picking-folder' | 'confirm-save' | 'starting';

function BatchForm({ photoCount, form, choices, onChoices }: BatchFormProps) {
  const setOpen = useAppStore((s) => s.setExportDialogOpen);
  const startBatchExport = useAppStore((s) => s.startBatchExport);
  const openPhoto = useAppStore((s) => s.fileName);
  const [phase, setPhase] = useState<Phase>('choosing');
  const [problem, setProblem] = useState<StartProblem | null>(null);
  const cancelWanted = useRef(false);

  const busy = phase !== 'choosing';
  const name = choices.name.trim();
  const missing =
    choices.output === 'name' && name === ''
      ? 'Enter the name of the output to export.'
      : choices.destination === 'chosen' && choices.folder === null
        ? 'Choose the destination folder.'
        : null;

  const change = (patch: Partial<BatchChoices>) => {
    setProblem(null);
    onChoices({ ...choices, ...patch });
  };

  const chooseOutput = (output: BatchChoices['output']) => {
    if (output !== 'name' || name !== '') return change({ output });
    // start from the open photo's output, a name that is right for at least one photo
    const { graph, activeOutputId } = useAppStore.getState();
    const outputs = graph.nodes.filter((n) => n.kind === 'output');
    const node = outputs.find((n) => n.id === activeOutputId) ?? outputs[0];
    change({ output, name: node ? outputName(node) : '' });
  };

  const chooseFolder = async () => {
    setPhase('picking-folder');
    try {
      const picked = await window.silverbox.openFolderDialog();
      change({ destination: 'chosen', folder: picked.canceled ? choices.folder : picked.path });
    } finally {
      setPhase('choosing');
    }
  };

  const start = async (saveFirst: boolean) => {
    setProblem(null);
    setPhase('starting');
    cancelWanted.current = false;
    // A cancel asked for before the run has begun: passed on the moment it does, which is before
    // its first photo (the store calls its listeners synchronously).
    const unsubscribe = useAppStore.subscribe((s) => {
      if (cancelWanted.current && s.batchExport?.running && !s.batchExport.cancelRequested) s.cancelBatchExport();
    });
    let next: Phase = 'choosing';
    try {
      const { destination, folder, output } = choices;
      const r = await startBatchExport({
        output: output === 'name' ? { kind: 'name', name } : { kind: output },
        outDir: destination === 'chosen' ? folder : null,
        overrides: form.defaults,
        format: form.format,
        saveFirst,
      });
      if (!r.started && !cancelWanted.current) {
        const p = r.precondition;
        if (p.kind === 'needs-save-confirmation') next = 'confirm-save';
        else if (p.kind !== 'ready' && p.kind !== 'will-autosave') setProblem(startProblem(p));
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setProblem({ reason: sentence(reason), dirs: [], help: 'No photo was exported.' });
    } finally {
      unsubscribe();
      setPhase(next);
    }
  };

  const leave = () => {
    if (phase === 'starting') cancelWanted.current = true;
    else setOpen(false);
  };

  return (
    <Dialog
      title={`Export ${photosText(photoCount)}`}
      testId="export-dialog"
      className="export-dialog"
      onBackdropClick={() => phase !== 'starting' && setOpen(false)}
      onEscape={leave}
      footer={
        phase === 'confirm-save' ? (
          <>
            <Button onClick={() => setPhase('choosing')} data-testid="batch-export-save-cancel">
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void start(true)} data-testid="batch-export-save-run">
              Save and export
            </Button>
          </>
        ) : (
          <>
            <Button onClick={leave} data-testid="export-close-button">
              {phase === 'starting' ? 'Cancel' : 'Close'}
            </Button>
            <Button
              variant="primary"
              onClick={() => void start(false)}
              disabled={busy || missing !== null}
              tip={missing ?? undefined}
              data-testid="export-run-button"
            >
              {phase === 'starting' ? 'Preparing…' : `Export ${photosText(photoCount)}`}
            </Button>
          </>
        )
      }
    >
      <DialogRow label="Output" title="Which output(s) of each photo to render and write">
        <Segmented
          aria-label="Output"
          items={OUTPUT_ITEMS}
          value={choices.output}
          data-testid="batch-export-output"
          disabled={busy}
          onChange={(id) => chooseOutput(id as BatchChoices['output'])}
        />
      </DialogRow>
      {choices.output === 'name' && (
        <>
          <DialogRow label="Output name" htmlFor="batch-export-output-name">
            <TextField
              id="batch-export-output-name"
              value={choices.name}
              data-testid="batch-export-output-name"
              disabled={busy}
              onChange={(ev) => change({ name: ev.target.value })}
            />
          </DialogRow>
          <span className="toolbar-dim dialog-hint">A photo without an output of this name is reported as failed</span>
        </>
      )}
      <DialogRow label="Destination" title="Existing files are never replaced: a new file gets a number instead">
        <Segmented
          aria-label="Destination"
          items={DESTINATION_ITEMS}
          value={choices.destination}
          data-testid="batch-export-destination"
          disabled={busy}
          onChange={(id) => {
            if (id === 'chosen' && choices.folder === null) void chooseFolder();
            else change({ destination: id as BatchChoices['destination'] });
          }}
        />
      </DialogRow>
      {choices.destination === 'chosen' && (
        <DialogRow>
          <span className="export-folder" data-testid="batch-export-folder">
            {choices.folder ?? 'no folder chosen'}
          </span>
          <Button onClick={() => void chooseFolder()} disabled={busy} data-testid="batch-export-choose-folder">
            Choose…
          </Button>
        </DialogRow>
      )}
      <DialogRow label="Format" title="The file format of every photo">
        <Segmented
          aria-label="Format"
          // PNG only when settings.json says so: the choice here is between JPEG and TIFF
          items={FORMAT_ITEMS.filter((i) => i.id !== 'png' || form.format === 'png')}
          value={form.format}
          data-testid="batch-export-format"
          disabled={busy}
          onChange={(id) => form.setFormat(id as ExportFormat)}
        />
      </DialogRow>
      <div className="dialog-group-label" data-testid="export-defaults-label">
        Defaults. Each photo uses its own saved look, and the settings stored on its outputs win over these.
      </div>
      <ExportDefaultsRows
        form={form}
        disabled={busy}
        qualityNote={form.format === 'jpeg' ? undefined : `not used for ${form.format.toUpperCase()}`}
      />
      <ExportPresetRows form={form} disabled={busy} />
      {phase === 'confirm-save' && (
        <Notice testId="batch-export-confirm-save">
          <b>{openPhoto}</b> has unsaved edits. Photos are exported from their saved looks, so these edits have to be saved
          first.
        </Notice>
      )}
      {phase === 'starting' && <Notice testId="batch-export-starting">Saving the open photo’s edits and checking the folders…</Notice>}
      {problem && (
        <Notice testId="batch-export-problem" error about={problem}>
          Nothing was exported. {problem.reason}
          {problem.dirs.length > 0 && (
            <ul>
              {problem.dirs.map((d) => (
                <li key={d.dir}>
                  {d.dir}
                  <br />
                  {d.error}
                </li>
              ))}
            </ul>
          )}
          <div className="export-notice-help">{problem.help}</div>
        </Notice>
      )}
    </Dialog>
  );
}

/**
 * A message at the end of the choices, scrolled into view when it appears (in a low window it is
 * below the fold) and when `about` changes; not on every render, which an edit of a row causes.
 */
function Notice({ testId, error = false, about, children }: { testId: string; error?: boolean; about?: unknown; children: ReactNode }) {
  const root = useScrollIntoView<HTMLDivElement>(about);
  return (
    <div ref={root} className={`export-notice${error ? ' error' : ''}`} role={error ? 'alert' : 'status'} data-testid={testId}>
      {children}
    </div>
  );
}

function BatchProgress({ batch }: { batch: BatchExportState }) {
  const cancelBatchExport = useAppStore((s) => s.cancelBatchExport);
  const { total, completed, currentPath, cancelRequested } = batch;
  // the last step of the run: the engine reopens the photo that was open
  const restoring = currentPath === null && (cancelRequested || completed === total);
  return (
    <Dialog
      title={`Exporting ${photosText(total)}`}
      testId="export-dialog"
      className="export-dialog"
      onBackdropClick={() => undefined}
      onEscape={() => !restoring && cancelBatchExport()}
      footer={
        <Button onClick={cancelBatchExport} disabled={cancelRequested || restoring} data-testid="batch-export-cancel">
          {cancelRequested ? 'Cancelling…' : 'Cancel'}
        </Button>
      }
    >
      <div
        className="export-progress"
        role="progressbar"
        aria-label="Photos exported"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={completed}
      >
        <div style={{ width: `${(completed / Math.max(total, 1)) * 100}%` }} />
      </div>
      <div role="status" data-testid="batch-export-progress">
        {completed} of {photosText(total)} done
      </div>
      <div className="export-current" title={currentPath ?? undefined} data-testid="batch-export-current">
        {restoring ? 'Going back to the photo that was open…' : currentPath !== null ? fileName(currentPath) : '…'}
      </div>
      <div className="dialog-group-label" data-testid="batch-export-cancel-note">
        {cancelRequested
          ? 'Cancelled: the photo in progress is written in full, the ones after it are not exported.'
          : 'Cancel (Esc) takes effect after the photo in progress.'}
      </div>
    </Dialog>
  );
}

const STATUS_LABEL = { ok: 'exported', warning: 'warning', failed: 'failed', skipped: 'not exported' };

function BatchResult({ summary }: { summary: BatchExportSummary }) {
  const setOpen = useAppStore((s) => s.setExportDialogOpen);
  const clearBatchExport = useAppStore((s) => s.clearBatchExport);
  const close = () => {
    setOpen(false);
    clearBatchExport();
  };
  return (
    <Dialog
      title={summary.cancelled ? 'Export cancelled' : 'Export finished'}
      testId="export-dialog"
      className="export-dialog"
      onBackdropClick={close}
      footer={
        <Button onClick={close} data-testid="export-close-button">
          Close
        </Button>
      }
    >
      <div className="export-counts" role="status" data-testid="batch-export-counts">
        {summaryCounts(summary).map((c) => (
          <span key={c.status} className={`export-status-${c.status}`} data-status={c.status}>
            {c.text}
          </span>
        ))}
      </div>
      {summary.restoreError !== null && (
        <div className="export-notice error" role="alert" data-testid="batch-export-restore-error">
          The photo that was open could not be opened again. The filmstrip and its selection are as before; click a photo
          to open it.
          <div className="export-notice-help">{sentence(summary.restoreError)}</div>
        </div>
      )}
      <ul className="export-results" data-testid="batch-export-results">
        {resultRows(summary.results).map((r) => (
          <li key={r.input} data-status={r.status} data-path={r.input}>
            <div className="export-result-name">
              <span className={`export-status-${r.status}`}>{STATUS_LABEL[r.status]}</span>
              <span title={r.input}>{r.name}</span>
            </div>
            {r.folder !== null && <div className="export-result-detail">in {r.folder}</div>}
            {r.reasons.map((reason, i) => (
              <div key={i} className="export-result-reason">
                {reason}
              </div>
            ))}
            {r.files.length > 0 && <div className="export-result-detail">→ {r.files.join(', ')}</div>}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
