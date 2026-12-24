import { useState } from 'react';
import { useAppStore } from '../store/appStore';
import { batchExportPhotoPaths } from '../store/batchExport';
import {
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
import { reasonText } from '../store/reasonText';
import { overridesBadge } from './nodeText';
import { useText } from '../i18n';
import { useScrollIntoView } from './useScrollIntoView';

function OutputTargetRow({ outputs, value, disabled, onChange }: FieldRowProps<string> & { outputs: GraphNode[] }) {
  const t = useText('exportDialogs');
  return (
    <DialogRow label={t.output} title={t.outputTip} htmlFor="export-output-target">
      <Select
        id="export-output-target"
        data-testid="export-output-target"
        value={value}
        disabled={disabled}
        onChange={(ev) => onChange(ev.target.value)}
      >
        {outputs.map((n) => {
          const badge = overridesBadge(n.export);
          return (
            <option key={n.id} value={n.id}>
              {outputName(n)}
              {badge ? ` — ${badge}` : ''}
            </option>
          );
        })}
        <option value="all">{t.allOutputs}</option>
      </Select>
    </DialogRow>
  );
}

/** "All outputs": what each file will be written with; "→" marks a value the output sets itself. */
function EffectiveSettingsTable({ outputs, defaults }: { outputs: GraphNode[]; defaults: ExportOverrides }) {
  const t = useText('exportDialogs');
  return (
    <div className="export-effective">
      <table data-testid="export-effective-table">
        <caption>{t.effectiveCaption}</caption>
        <thead>
          <tr>
            <th scope="col">{t.output}</th>
            {SETTING_COLUMNS.map((key) => (
              <th key={key} scope="col">
                {t.settings[key]}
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
                {SETTING_COLUMNS.map((key) => {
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
  const t = useText('exportDialogs');
  const root = useScrollIntoView<HTMLDivElement>(warnings);
  return (
    <div ref={root} className="export-warnings" role="status" data-testid="export-warnings">
      {t.warnings(warnings.length)}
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
 * Persistence: the rows start from settings.export every time the dialog opens,
 * and starting an export (not the LUT one) stores their values there
 * (rememberExportDefaults); closing without one drops them. Presets live in
 * settings.exportPresets.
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
  const t = useText('exportDialogs');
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
  const rememberExportDefaults = useAppStore((s) => s.rememberExportDefaults);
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
    void exportSelectedOutputs(target || 'active', undefined, defaults, () => rememberExportDefaults(defaults));
  };

  const runLutExport = () => {
    void exportLut();
  };

  return (
    <Dialog
      title={t.title}
      testId="export-dialog"
      className="export-dialog"
      onBackdropClick={() => !exporting && setOpen(false)}
      onEscape={() => !exporting && setOpen(false)}
      editsDocument={!exporting}
      footer={
        <>
          <Button onClick={() => setOpen(false)} disabled={exporting} data-testid="export-close-button">
            {t.close}
          </Button>
          <Button variant="primary" onClick={runExport} disabled={exporting || outputs.length === 0} data-testid="export-run-button">
            {exporting ? t.exporting : t.export}
          </Button>
        </>
      }
    >
      {outputs.length > 1 && <OutputTargetRow outputs={outputs} value={target} disabled={exporting} onChange={setTarget} />}
      <div className="dialog-group-label" data-testid="export-defaults-label">
        {t.defaults}
      </div>
      <ExportDefaultsRows form={form} disabled={exporting} overrideOf={overrideOf} />
      {target === 'all' && <EffectiveSettingsTable outputs={outputs} defaults={defaults} />}
      <ExportPresetRows form={form} disabled={exporting} />
      <Button
        onClick={runLutExport}
        disabled={exporting || imageStatus !== 'ready'}
        data-testid="export-lut-button"
        tip={t.exportLutTip}
      >
        {exporting ? t.exporting : t.exportLut}
      </Button>
      {exportLutInfo && (
        <>
          <span className="toolbar-dim" data-testid="export-lut-info">
            {t.lutDone(exportLutInfo.count)}
          </span>
          {exportLutInfo.skipped.length > 0 && (
            <span className="toolbar-dim" data-testid="export-lut-skipped" title={exportLutInfo.skipped.map(reasonText).join('\n')}>
              {t.lutExcludes(exportLutInfo.skipped.map(reasonText).join('; '))}
            </span>
          )}
        </>
      )}
      {exportStatus === 'error' && (
        <span className="toolbar-error" title={exportError ?? ''}>
          {t.failed(exportError ?? '')}
        </span>
      )}
      {exportBatchInfo ? (
        <span className="toolbar-dim" data-testid="export-info">
          {t.doneFiles(exportBatchInfo.count)}
        </span>
      ) : (
        exportInfo && (
          <span className="toolbar-dim" data-testid="export-info">
            {t.doneSize(exportInfo.width, exportInfo.height, (exportInfo.bytes / 1024 / 1024).toFixed(1))}
          </span>
        )
      )}
      {exportWarnings.length > 0 && <ExportWarnings warnings={exportWarnings} />}
    </Dialog>
  );
}
