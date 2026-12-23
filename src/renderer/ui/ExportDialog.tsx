import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  EXPORT_SHARPEN_VALUES,
  type ExportColorSpace,
  type ExportMetadataPolicy,
  type ExportPreset,
  type ExportSharpen,
} from '../../../shared/ipc';
import { useAppStore } from '../store/appStore';
import {
  describeExportOverrides,
  hasExportOverride,
  outputName,
  resolveExportSettings,
  withoutExportOverride,
  type ExportOverrides,
  type GraphNode,
} from '../engine/graph/graphDoc';
import { Button, Dialog, DialogRow, NumberField, Segmented, Select, TextField } from './kit';

const METADATA_ITEMS = [
  { id: 'all', label: 'all' },
  { id: 'minimal', label: 'minimal' },
  { id: 'none', label: 'none' },
];
const COLOR_SPACE_ITEMS = [
  { id: 'srgb', label: 'sRGB' },
  { id: 'p3', label: 'Display P3' },
];
const SHARPEN_ITEMS = EXPORT_SHARPEN_VALUES.map((id) => ({ id, label: id }));

type SettingKey = keyof ExportOverrides;

/** The settings in the order of the rows, as the "All outputs" list heads them. */
const SETTING_COLUMNS: { key: SettingKey; label: string }[] = [
  { key: 'quality', label: 'Quality' },
  { key: 'maxDim', label: 'Long edge' },
  { key: 'metadata', label: 'Metadata' },
  { key: 'colorSpace', label: 'Color space' },
  { key: 'sharpen', label: 'Sharpen' },
];

/** A setting's value in the words its own row uses. */
function settingText(settings: ExportOverrides, key: SettingKey): string {
  const value = settings[key];
  if (key === 'maxDim') return value == null ? 'full' : `${value} px`;
  if (key === 'colorSpace') return COLOR_SPACE_ITEMS.find((i) => i.id === value)?.label ?? String(value);
  return String(value);
}

/** The long edge the text stands for; null (full resolution) when empty or not a positive number. */
function parseMaxDim(text: string): number | null {
  const dim = Math.round(Number(text));
  return text.trim() !== '' && Number.isFinite(dim) && dim > 0 ? dim : null;
}

/** What the chosen output uses instead of the row's default, and how to drop that. */
type RowOverride = { text: string; onClear: () => void };

// One component per row. The field always edits the default; `override` (absent: the default is
// what the export uses) adds the value the chosen output really uses.
type FieldRowProps<T> = { value: T; disabled: boolean; onChange: (value: T) => void; override?: RowOverride };

/** After the field: "→ 80 (output setting)" and the button that removes the override. */
function OverrideNote({ name, label, override, disabled }: { name: string; label: string; override?: RowOverride; disabled: boolean }) {
  if (!override) return null;
  const clear = (ev: MouseEvent<HTMLButtonElement>) => {
    // This button goes away with the override; hand its focus to the row's field, not to <body>.
    // Not to Long edge's text field, which would keep Cmd+Z from undoing the removal.
    ev.currentTarget
      .closest('.sb-dialog-row')
      ?.querySelector<HTMLElement>('[role="spinbutton"], [role="radio"][aria-checked="true"]')
      ?.focus();
    override.onClear();
  };
  return (
    <span className="export-override-note">
      <span data-testid={`export-effective-${name}`}>→ {override.text} (output setting)</span>
      <Button
        variant="link"
        aria-label={`Remove override: ${label}`}
        tip="Remove this output's own value, so it uses the default"
        data-testid={`export-clear-override-${name}`}
        disabled={disabled}
        onClick={clear}
      >
        Remove
      </Button>
    </span>
  );
}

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

function QualityRow({ value, disabled, onChange, override }: FieldRowProps<number>) {
  return (
    <DialogRow label="Quality" title="JPEG quality (1–100)">
      <NumberField
        label="Quality"
        value={value}
        min={1}
        max={100}
        step={1}
        data-testid="export-quality"
        disabled={disabled}
        onChange={(v) => onChange(Math.round(v))}
      />
      <OverrideNote name="quality" label="Quality" override={override} disabled={disabled} />
    </DialogRow>
  );
}

function LongEdgeRow({ value, disabled, onChange, override }: FieldRowProps<string>) {
  return (
    <DialogRow label="Long edge" title="Long-edge resize in px (empty = full resolution)" htmlFor="export-maxdim">
      <TextField
        id="export-maxdim"
        numeric
        placeholder="full"
        value={value}
        invalid={value.trim() !== '' && parseMaxDim(value) === null}
        data-testid="export-maxdim"
        disabled={disabled}
        onChange={(ev) => onChange(ev.target.value)}
      />
      <OverrideNote name="maxdim" label="Long edge" override={override} disabled={disabled} />
    </DialogRow>
  );
}

function MetadataRow({ value, disabled, onChange, override }: FieldRowProps<ExportMetadataPolicy>) {
  return (
    <DialogRow
      label="Metadata"
      title="EXIF metadata carried into the export ('all' | 'minimal' | 'none' — the color-space ICC profile is always attached regardless)"
    >
      <Segmented
        aria-label="Metadata"
        items={METADATA_ITEMS}
        value={value}
        data-testid="export-metadata"
        disabled={disabled}
        onChange={(id) => onChange(id as ExportMetadataPolicy)}
      />
      <OverrideNote name="metadata" label="Metadata" override={override} disabled={disabled} />
    </DialogRow>
  );
}

function ColorSpaceRow({ value, disabled, onChange, override }: FieldRowProps<ExportColorSpace>) {
  return (
    <DialogRow label="Color space" title="Export color space / ICC profile">
      <Segmented
        aria-label="Color space"
        items={COLOR_SPACE_ITEMS}
        value={value}
        data-testid="export-colorspace"
        disabled={disabled}
        onChange={(id) => onChange(id as ExportColorSpace)}
      />
      <OverrideNote name="colorspace" label="Color space" override={override} disabled={disabled} />
    </DialogRow>
  );
}

function SharpenRow({ value, disabled, onChange, override }: FieldRowProps<ExportSharpen>) {
  return (
    <DialogRow label="Sharpen" title="Output sharpening, applied after the resize">
      <Segmented
        aria-label="Sharpen"
        items={SHARPEN_ITEMS}
        value={value}
        data-testid="export-sharpen"
        disabled={disabled}
        onChange={(id) => onChange(id as ExportSharpen)}
      />
      <OverrideNote name="sharpen" label="Sharpen" override={override} disabled={disabled} />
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
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // braces: scrollIntoView returns a promise in this Chromium, which React would take for a cleanup
    root.current?.scrollIntoView({ block: 'nearest' });
  }, [warnings]);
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
 * button (or ⌘E, see App.tsx). Two things this dialog adds over the old
 * inline controls:
 *  - an output-target selector: export one named output, or "All outputs"
 *    (every output node, one file each, suffixed with its name — see
 *    appStore.ts's exportSelectedOutputs/suffixExportPath);
 *  - an autosaveSidecar checkbox in the footer, so the setting the user
 *    could previously only reach via settings.json is discoverable here.
 *
 * Persistence is unchanged: quality/maxDim/metadata/colorSpace/sharpen/presets
 * still live in settings.export / settings.exportPresets, same seed-once-from-
 * settings pattern the old toolbar controls used.
 *
 * The rows edit the defaults, whichever output is chosen (docs/spec/
 * features-next.md B). What an output overrides is shown next to the row with
 * a button that removes it from the document; "All outputs" lists the
 * effective values instead, since they differ per file.
 */
export function ExportDialog() {
  const open = useAppStore((s) => s.exportDialogOpen);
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
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const outputs = graph.nodes.filter((n) => n.kind === 'output');
  const defaultTarget = (activeOutputId && outputs.some((n) => n.id === activeOutputId) ? activeOutputId : outputs[0]?.id) ?? '';

  const [target, setTarget] = useState(defaultTarget);
  const [quality, setQuality] = useState(90);
  const [maxDim, setMaxDim] = useState('');
  const [metadata, setMetadata] = useState<ExportMetadataPolicy>('all');
  const [colorSpace, setColorSpace] = useState<ExportColorSpace>('srgb');
  const [sharpen, setSharpen] = useState<ExportSharpen>('none');
  const [presetName, setPresetName] = useState('');

  // Re-seed the controls (including the output target) every time the dialog
  // OPENS — a settingsGet() round-trip may have landed while it was closed,
  // and the active output may have changed since the last time it was open.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setTarget(defaultTarget);
      setQuality(settings.export.quality);
      setMaxDim(settings.export.maxDim != null ? String(settings.export.maxDim) : '');
      setMetadata(settings.export.metadata);
      setColorSpace(settings.export.colorSpace);
      setSharpen(settings.export.sharpen ?? 'none');
    }
    wasOpenRef.current = open;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const exporting = exportStatus === 'working';
  // a preset edited by hand in settings.json may hold anything
  const q = Math.min(100, Math.max(1, Math.round(quality || 90)));
  const maxDimValue = parseMaxDim(maxDim);
  const defaults = { quality: q, maxDim: maxDimValue, metadata, colorSpace, sharpen };

  const targetNode = outputs.find((n) => n.id === target);
  const effective = resolveExportSettings(targetNode, defaults);
  const overrideOf = (key: SettingKey): RowOverride | undefined =>
    targetNode && hasExportOverride(targetNode, key)
      ? {
          text: settingText(effective, key),
          onClear: () => setExportOverrides(targetNode.id, withoutExportOverride(targetNode, key), null),
        }
      : undefined;

  const applyPreset = (preset: ExportPreset) => {
    setQuality(preset.quality);
    setMaxDim(preset.maxDim != null ? String(preset.maxDim) : '');
    setMetadata(preset.metadata);
    setColorSpace(preset.colorSpace);
    setSharpen(preset.sharpen ?? 'none');
    setPresetName(preset.name);
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    // over the preset it replaces: a key a newer build stored there stays
    const preset: ExportPreset = { ...settings.exportPresets.find((p) => p.name === name), name, ...defaults };
    const exportPresets = [...settings.exportPresets.filter((p) => p.name !== name), preset];
    void updateSettings({ exportPresets });
  };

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
      <QualityRow value={q} disabled={exporting} onChange={setQuality} override={overrideOf('quality')} />
      <LongEdgeRow value={maxDim} disabled={exporting} onChange={setMaxDim} override={overrideOf('maxDim')} />
      <MetadataRow value={metadata} disabled={exporting} onChange={setMetadata} override={overrideOf('metadata')} />
      <ColorSpaceRow value={colorSpace} disabled={exporting} onChange={setColorSpace} override={overrideOf('colorSpace')} />
      <SharpenRow value={sharpen} disabled={exporting} onChange={setSharpen} override={overrideOf('sharpen')} />
      {target === 'all' && <EffectiveSettingsTable outputs={outputs} defaults={defaults} />}
      <DialogRow label="Preset" title="Apply a saved export preset (quality/long edge/metadata/color space/sharpen)" htmlFor="export-preset">
        <Select
          id="export-preset"
          value={settings.exportPresets.some((p) => p.name === presetName) ? presetName : ''}
          data-testid="export-preset"
          disabled={exporting || settings.exportPresets.length === 0}
          onChange={(ev) => {
            const preset = settings.exportPresets.find((p) => p.name === ev.target.value);
            if (preset) applyPreset(preset);
          }}
        >
          <option value="">–</option>
          {settings.exportPresets.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
            </option>
          ))}
        </Select>
      </DialogRow>
      <DialogRow>
        <TextField
          aria-label="Preset name"
          placeholder="preset name"
          value={presetName}
          data-testid="export-preset-name"
          disabled={exporting}
          onChange={(ev) => setPresetName(ev.target.value)}
        />
        <Button
          onClick={savePreset}
          disabled={exporting || presetName.trim() === ''}
          data-testid="export-save-preset"
          tip="Save the current quality/long edge/metadata/color space/sharpen as a named preset"
        >
          Save preset
        </Button>
      </DialogRow>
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
