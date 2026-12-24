import { useRef, useState, type ReactNode } from 'react';
import type { ExportFormat } from '../../../shared/exportFormat';
import { outputName } from '../engine/graph/graphDoc';
import { useAppStore } from '../store/appStore';
import type { BatchExportOptions, BatchExportState, BatchExportSummary } from '../store/batchExport';
import {
  fileName,
  resultRows,
  sentence,
  startProblem,
  summaryCounts,
  type StartProblem,
} from './batchExportText';
import { ExportDefaultsRows, ExportPresetRows, type ExportForm } from './ExportSettingsRows';
import { Button, Dialog, DialogRow, Segmented, TextField } from './kit';
import { useScrollIntoView } from './useScrollIntoView';
import { useText } from '../i18n';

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
  const t = useText('exportDialogs');
  const setOpen = useAppStore((s) => s.setExportDialogOpen);
  const startBatchExport = useAppStore((s) => s.startBatchExport);
  const rememberExportDefaults = useAppStore((s) => s.rememberExportDefaults);
  const openPhoto = useAppStore((s) => s.fileName);
  const [phase, setPhase] = useState<Phase>('choosing');
  const [problem, setProblem] = useState<StartProblem | null>(null);
  const cancelWanted = useRef(false);

  const busy = phase !== 'choosing';
  const name = choices.name.trim();
  const missing =
    choices.output === 'name' && name === ''
      ? t.needName
      : choices.destination === 'chosen' && choices.folder === null
        ? t.needFolder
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
      const { defaults, format } = form;
      const r = await startBatchExport({
        output: output === 'name' ? { kind: 'name', name } : { kind: output },
        outDir: destination === 'chosen' ? folder : null,
        overrides: defaults,
        format,
        saveFirst,
        onStart: () => rememberExportDefaults({ ...defaults, format }),
      });
      if (!r.started && !cancelWanted.current) {
        const p = r.precondition;
        if (p.kind === 'needs-save-confirmation') next = 'confirm-save';
        else if (p.kind !== 'ready' && p.kind !== 'will-autosave') setProblem(startProblem(p));
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setProblem({ reason: sentence(reason), dirs: [], help: t.noPhotoExported });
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
      title={t.exportPhotos(photoCount)}
      testId="export-dialog"
      className="export-dialog"
      onBackdropClick={() => phase !== 'starting' && setOpen(false)}
      onEscape={leave}
      footer={
        phase === 'confirm-save' ? (
          <>
            <Button onClick={() => setPhase('choosing')} data-testid="batch-export-save-cancel">
              {t.cancel}
            </Button>
            <Button variant="primary" onClick={() => void start(true)} data-testid="batch-export-save-run">
              {t.saveAndExport}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={leave} data-testid="export-close-button">
              {phase === 'starting' ? t.cancel : t.close}
            </Button>
            <Button
              variant="primary"
              onClick={() => void start(false)}
              disabled={busy || missing !== null}
              tip={missing ?? undefined}
              data-testid="export-run-button"
            >
              {phase === 'starting' ? t.preparing : t.exportPhotos(photoCount)}
            </Button>
          </>
        )
      }
    >
      <DialogRow label={t.output} title={t.batchOutputTip}>
        <Segmented
          aria-label={t.output}
          items={[
            { id: 'first', label: t.outputFirst, tip: t.outputFirstTip },
            { id: 'all', label: t.outputAll, tip: t.outputAllTip },
            { id: 'name', label: t.outputByName, tip: t.outputByNameTip },
          ]}
          value={choices.output}
          data-testid="batch-export-output"
          disabled={busy}
          onChange={(id) => chooseOutput(id as BatchChoices['output'])}
        />
      </DialogRow>
      {choices.output === 'name' && (
        <>
          <DialogRow label={t.outputName} htmlFor="batch-export-output-name">
            <TextField
              id="batch-export-output-name"
              value={choices.name}
              data-testid="batch-export-output-name"
              disabled={busy}
              onChange={(ev) => change({ name: ev.target.value })}
            />
          </DialogRow>
          <span className="toolbar-dim dialog-hint">{t.outputNameHint}</span>
        </>
      )}
      <DialogRow label={t.destination} title={t.destinationTip}>
        <Segmented
          aria-label={t.destination}
          items={[
            { id: 'own', label: t.destinationOwn },
            { id: 'chosen', label: t.destinationOne },
          ]}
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
            {choices.folder ?? t.noFolder}
          </span>
          <Button onClick={() => void chooseFolder()} disabled={busy} data-testid="batch-export-choose-folder">
            {t.chooseFolder}
          </Button>
        </DialogRow>
      )}
      <DialogRow label={t.format} title={t.formatTip}>
        <Segmented
          aria-label={t.format}
          // PNG only when settings.json says so: the choice here is between JPEG and TIFF
          items={[
            { id: 'jpeg', label: 'JPEG' },
            ...(form.format === 'png' ? [{ id: 'png', label: 'PNG' }] : []),
            { id: 'tiff', label: t.tiff16 },
          ]}
          value={form.format}
          data-testid="batch-export-format"
          disabled={busy}
          onChange={(id) => form.setFormat(id as ExportFormat)}
        />
      </DialogRow>
      <div className="dialog-group-label" data-testid="export-defaults-label">
        {t.batchDefaults}
      </div>
      <ExportDefaultsRows
        form={form}
        disabled={busy}
        qualityNote={form.format === 'jpeg' ? undefined : t.notUsedFor(form.format.toUpperCase())}
      />
      <ExportPresetRows form={form} disabled={busy} />
      {phase === 'confirm-save' && (
        <Notice testId="batch-export-confirm-save">
          <b>{openPhoto}</b> {t.unsavedEdits}
        </Notice>
      )}
      {phase === 'starting' && <Notice testId="batch-export-starting">{t.starting}</Notice>}
      {problem && (
        <Notice testId="batch-export-problem" error about={problem}>
          {t.nothingExported} {problem.reason}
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
  const t = useText('exportDialogs');
  const cancelBatchExport = useAppStore((s) => s.cancelBatchExport);
  const { total, completed, currentPath, cancelRequested } = batch;
  // the last step of the run: the engine reopens the photo that was open
  const restoring = currentPath === null && (cancelRequested || completed === total);
  return (
    <Dialog
      title={t.exportingPhotos(total)}
      testId="export-dialog"
      className="export-dialog"
      onBackdropClick={() => undefined}
      onEscape={() => !restoring && cancelBatchExport()}
      footer={
        <Button onClick={cancelBatchExport} disabled={cancelRequested || restoring} data-testid="batch-export-cancel">
          {cancelRequested ? t.cancelling : t.cancel}
        </Button>
      }
    >
      <div
        className="export-progress"
        role="progressbar"
        aria-label={t.progress}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={completed}
      >
        <div style={{ width: `${(completed / Math.max(total, 1)) * 100}%` }} />
      </div>
      <div role="status" data-testid="batch-export-progress">
        {t.progressCount(completed, total)}
      </div>
      <div className="export-current" title={currentPath ?? undefined} data-testid="batch-export-current">
        {restoring ? t.restoring : currentPath !== null ? fileName(currentPath) : '…'}
      </div>
      <div className="dialog-group-label" data-testid="batch-export-cancel-note">
        {cancelRequested ? t.cancelledNote : t.cancelNote}
      </div>
    </Dialog>
  );
}

function BatchResult({ summary }: { summary: BatchExportSummary }) {
  const t = useText('exportDialogs');
  const setOpen = useAppStore((s) => s.setExportDialogOpen);
  const clearBatchExport = useAppStore((s) => s.clearBatchExport);
  const close = () => {
    setOpen(false);
    clearBatchExport();
  };
  return (
    <Dialog
      title={summary.cancelled ? t.cancelled : t.finished}
      testId="export-dialog"
      className="export-dialog"
      onBackdropClick={close}
      footer={
        <Button onClick={close} data-testid="export-close-button">
          {t.close}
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
          {t.restoreFailed}
          <div className="export-notice-help">{sentence(summary.restoreError)}</div>
        </div>
      )}
      <ul className="export-results" data-testid="batch-export-results">
        {resultRows(summary.results).map((r) => (
          <li key={r.input} data-status={r.status} data-path={r.input}>
            <div className="export-result-name">
              <span className={`export-status-${r.status}`}>{t.status[r.status]}</span>
              <span title={r.input}>{r.name}</span>
            </div>
            {r.folder !== null && <div className="export-result-detail">{t.inFolder(r.folder)}</div>}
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
