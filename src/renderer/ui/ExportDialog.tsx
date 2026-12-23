import { useState } from 'react';
import { useAppStore } from '../store/appStore';
import { batchExportPhotoPaths } from '../store/batchExport';
import {
  describeExportOverrides,
  hasExportOverride,
  outputName,
  resolveExportSettings,
  withoutExportOverride,
  type ExportOverrides,
  type GraphNode,
} from '../engine/graph/graphDoc';
import { BatchExportDialog, useBatchChoices } from './BatchExportDialog';
import {
  ExportDefaultsRows,
  ExportPresetRows,
  SETTING_COLUMNS,
  settingText,
  useExportForm,
  type ExportForm,
  type FieldRowProps,
  type RowOverride,
  type SettingKey,
} from './ExportSettingsRows';
import { Button, Dialog, DialogRow, Select } from './kit';
import { useScrollIntoView } from './useScrollIntoView';

function OutputTargetRow({ outputs, value, disabled, onChange }: FieldRowProps<string> & { outputs: GraphNode[] }) {
  return (
    <DialogRow label="Output" title="Which output(s) to render and write" htmlFor="export-output-target">
      <Select
        id="export-output-target"
        data-testid="export-output-target"
        value={value}
        disabled={disabled}
        onChange={(ev) => onChange(ev.target.value)}
      >
        {outputs.map((n) => {
          const badge = describeExportOverrides(n);
          return (
            <option key={n.id} value={n.id}>
              {outputName(n)}
              {badge ? ` — ${badge}` : ''}
            </option>
          );
        })}
        <option value="all">All outputs</option>
      </Select>
    </DialogRow>
  );
}

/** "All outputs": what each file will be written with; "→" marks a value the output sets itself. */
function EffectiveSettingsTable({ outputs, defaults }: { outputs: GraphNode[]; defaults: ExportOverrides }) {
  return (
    <div className="export-effective">
      <table data-testid="export-effective-table">
        <caption>Used for each output (→ = output setting)</caption>
        <thead>
          <tr>
            <th scope="col">Output</th>
            {SETTING_COLUMNS.map((c) => (
              <th key={c.key} scope="col">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {outputs.map((node) => {
            const effective = resolveExportSettings(node, defaults);
            return (
              <tr key={node.id} data-testid={`export-effective-row-${node.id}`}>
                <th scope="row" title={outputName(node)}>
                  {outputName(node)}
                </th>
                {SETTING_COLUMNS.map(({ key }) => {
                  const overridden = hasExportOverride(node, key);
                  return (
                    <td key={key} data-setting={key} className={overridden ? 'overridden' : undefined}>
                      {overridden && '→ '}
                      {settingText(effective, key)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Every warning of the last export in full, scrolled into view: in a low window it is below the fold. */
function ExportWarnings({ warnings }: { warnings: string[] }) {
  const root = useScrollIntoView<HTMLDivElement>(warnings);
  return (
    <div ref={root} className="export-warnings" role="status" data-testid="export-warnings">
      {warnings.length} warning{warnings.length === 1 ? '' : 's'}
      <ul>
        {warnings.map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Export dialog (UX pack B §4): the quality/long-edge/metadata/color-space/
 * preset controls used to crowd the persistent toolbar (Toolbar.tsx's old
 * ExportControls) — they now live here, opened by the toolbar's "Export…"
 * button (or ⌘E, see App.tsx). What this dialog adds over the old inline
 * controls is an output-target selector: export one named output, or "All
 * outputs" (every output node, one file each, suffixed with its name — see
 * appStore.ts's exportSelectedOutputs/suffixExportPath).
 *
 * Persistence is unchanged: quality/maxDim/metadata/colorSpace/sharpen/presets
 * still live in settings.export / settings.exportPresets, same seed-once-from-
 * settings pattern the old toolbar controls used.
 *
 * The rows edit the defaults, whichever output is chosen (docs/spec/
 * features-next.md B). What an output overrides is shown next to the row with
 * a button that removes it from the document; "All outputs" lists the
 * effective values instead, since they differ per file.
 *
 * With 2 or more photos selected the dialog is BatchExportDialog instead, and stays it until the
 * result of a batch is dismissed (the open photo and the selection change while one runs).
 */
export function ExportDialog() {
  const open = useAppStore((s) => s.exportDialogOpen);
  const photoCount = useAppStore((s) => batchExportPhotoPaths(s.imagePath, s.filmstripSelection).length);
  const hasBatch = useAppStore((s) => s.batchExport !== null);
  // kept here, so they outlive the switch between the two faces and (the choices) a closed dialog
  const form = useExportForm(open);
  const [choices, setChoices] = useBatchChoices();

  if (!open) return null;
  if (hasBatch || photoCount >= 2) {
    return <BatchExportDialog photoCount={photoCount} form={form} choices={choices} onChoices={setChoices} />;
  }
  return <SingleExportDialog form={form} />;
}

/** Mounted only while open, so the output target starts at the active output every time. */
function SingleExportDialog({ form }: { form: ExportForm }) {
  const setOpen = useAppStore((s) => s.setExportDialogOpen);
  const graph = useAppStore((s) => s.graph);
  const activeOutputId = useAppStore((s) => s.activeOutputId);
  const exportStatus = useAppStore((s) => s.exportStatus);
  const exportError = useAppStore((s) => s.exportError);
  const exportInfo = useAppStore((s) => s.exportInfo);
  const exportBatchInfo = useAppStore((s) => s.exportBatchInfo);
  const exportWarnings = useAppStore((s) => s.exportWarnings);
  const setExportOverrides = useAppStore((s) => s.setExportOverrides);
  const exportSelectedOutputs = useAppStore((s) => s.exportSelectedOutputs);
  const exportLut = useAppStore((s) => s.exportLut);
  const exportLutInfo = useAppStore((s) => s.exportLutInfo);
  const imageStatus = useAppStore((s) => s.imageStatus);

  const outputs = graph.nodes.filter((n) => n.kind === 'output');
  const defaultTarget = (activeOutputId && outputs.some((n) => n.id === activeOutputId) ? activeOutputId : outputs[0]?.id) ?? '';
  const [chosen, setTarget] = useState(defaultTarget);
  // an undo behind the open dialog can remove the chosen output, or leave one where "all" was chosen
  const target = (chosen === 'all' ? outputs.length > 1 : outputs.some((n) => n.id === chosen)) ? chosen : defaultTarget;

  const exporting = exportStatus === 'working';
  const { defaults } = form;

  const targetNode = outputs.find((n) => n.id === target);
  const effective = resolveExportSettings(targetNode, defaults);
  const overrideOf = (key: SettingKey): RowOverride | undefined =>
    targetNode && hasExportOverride(targetNode, key)
      ? {
          text: settingText(effective, key),
          onClear: () => setExportOverrides(targetNode.id, withoutExportOverride(targetNode, key), null),
        }
      : undefined;

  const runExport = () => {
    void exportSelectedOutputs(target || 'active', undefined, defaults);
  };

  const runLutExport = () => {
    void exportLut();
  };

  return (
    <Dialog
      title="Export"
      testId="export-dialog"
      className="export-dialog"
      onBackdropClick={() => !exporting && setOpen(false)}
      onEscape={() => !exporting && setOpen(false)}
      editsDocument={!exporting}
      footer={
        <>
          <Button onClick={() => setOpen(false)} disabled={exporting} data-testid="export-close-button">
            Close
          </Button>
          <Button variant="primary" onClick={runExport} disabled={exporting || outputs.length === 0} data-testid="export-run-button">
            {exporting ? 'Exporting…' : 'Export'}
          </Button>
        </>
      }
    >
      {outputs.length > 1 && <OutputTargetRow outputs={outputs} value={target} disabled={exporting} onChange={setTarget} />}
      <div className="dialog-group-label" data-testid="export-defaults-label">
        Defaults (per-output overrides win)
      </div>
      <ExportDefaultsRows form={form} disabled={exporting} overrideOf={overrideOf} />
      {target === 'all' && <EffectiveSettingsTable outputs={outputs} defaults={defaults} />}
      <ExportPresetRows form={form} disabled={exporting} />
      <Button
        onClick={runLutExport}
        disabled={exporting || imageStatus !== 'ready'}
        data-testid="export-lut-button"
        tip="Export the active output's color pipeline as a .cube + Unity/Unreal strip LUTs + a WebGL snippet (geometry, spatial ops and masked local adjustments can't be captured — see the note below)"
      >
        {exporting ? 'Exporting…' : 'Export LUT (.cube + engine strips)'}
      </Button>
      {exportLutInfo && (
        <>
          <span className="toolbar-dim" data-testid="export-lut-info">
            lut: {exportLutInfo.count} file{exportLutInfo.count === 1 ? '' : 's'}
          </span>
          {exportLutInfo.skipped.length > 0 && (
            <span className="toolbar-dim" data-testid="export-lut-skipped" title={exportLutInfo.skipped.join('\n')}>
              LUT excludes: {exportLutInfo.skipped.join('; ')}
            </span>
          )}
        </>
      )}
      {exportStatus === 'error' && (
        <span className="toolbar-error" title={exportError ?? ''}>
          export failed: {exportError}
        </span>
      )}
      {exportBatchInfo ? (
        <span className="toolbar-dim" data-testid="export-info">
          exported {exportBatchInfo.count} file{exportBatchInfo.count === 1 ? '' : 's'}
        </span>
      ) : (
        exportInfo && (
          <span className="toolbar-dim" data-testid="export-info">
            exported {exportInfo.width}×{exportInfo.height} ({(exportInfo.bytes / 1024 / 1024).toFixed(1)}MB)
          </span>
        )
      )}
      {exportWarnings.length > 0 && <ExportWarnings warnings={exportWarnings} />}
    </Dialog>
  );
}
