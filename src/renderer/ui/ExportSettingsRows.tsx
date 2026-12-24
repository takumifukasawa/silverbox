import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import {
  EXPORT_COLOR_SPACES,
  EXPORT_SHARPEN_VALUES,
  type ExportColorSpace,
  type ExportMetadataPolicy,
  type ExportPreset,
  type ExportSharpen,
} from '../../../shared/ipc';
import type { ExportFormat } from '../../../shared/exportFormat';
import type { ExportOverrides } from '../engine/graph/graphDoc';
import { useAppStore } from '../store/appStore';
import { Button, DialogRow, NumberField, Segmented, Select, TextField } from './kit';
import { optionLabel } from './labels';
import { text, useText } from '../i18n';

/**
 * The settings rows both faces of the export dialog share (one photo: ExportDialog.tsx, the
 * filmstrip selection: BatchExportDialog.tsx), and the state behind them.
 */

const METADATA_VALUES: readonly ExportMetadataPolicy[] = ['all', 'minimal', 'none'];
/** Named while rendering: the language can change. */
const named = (ids: readonly string[]) => ids.map((id) => ({ id, label: optionLabel(id) }));

export type SettingKey = keyof ExportOverrides;

/** The settings in the order of the rows, as the "All outputs" list heads them. */
export const SETTING_COLUMNS: SettingKey[] = ['quality', 'maxDim', 'metadata', 'colorSpace', 'sharpen'];

/** A setting's value in the words its own row uses. */
export function settingText(settings: ExportOverrides, key: SettingKey): string {
  const t = text('exportDialogs');
  const value = settings[key];
  if (key === 'maxDim') return value == null ? t.fullSize : `${value} px`;
  if (key === 'colorSpace') return EXPORT_COLOR_SPACES.find((i) => i.id === value)?.label ?? String(value);
  return t.value(String(value));
}

/** The long edge the text stands for; null (full resolution) when empty or not a positive number. */
function parseMaxDim(text: string): number | null {
  const dim = Math.round(Number(text));
  return text.trim() !== '' && Number.isFinite(dim) && dim > 0 ? dim : null;
}

/** What the chosen output uses instead of the row's default, and how to drop that. */
export type RowOverride = { text: string; onClear: () => void };

// One component per row. The field always edits the default; `override` (absent: the default is
// what the export uses) adds the value the chosen output really uses.
export type FieldRowProps<T> = { value: T; disabled: boolean; onChange: (value: T) => void; override?: RowOverride };

/** After the field: "→ 80 (output setting)" and the button that removes the override. */
function OverrideNote({ name, label, override, disabled }: { name: string; label: string; override?: RowOverride; disabled: boolean }) {
  const t = useText('exportDialogs');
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
      <span data-testid={`export-effective-${name}`}>{t.outputSetting(override.text)}</span>
      <Button
        variant="link"
        aria-label={t.removeOverrideOf(label)}
        tip={t.removeOverrideTip}
        data-testid={`export-clear-override-${name}`}
        disabled={disabled}
        onClick={clear}
      >
        {t.removeOverride}
      </Button>
    </span>
  );
}

function QualityRow({ value, disabled, onChange, override, unusedNote }: FieldRowProps<number> & { unusedNote?: string }) {
  const t = useText('exportDialogs');
  return (
    <DialogRow label={t.settings.quality} title={t.qualityTip}>
      <NumberField
        label={t.settings.quality}
        value={value}
        min={1}
        max={100}
        step={1}
        data-testid="export-quality"
        disabled={disabled || unusedNote !== undefined}
        onChange={(v) => onChange(Math.round(v))}
      />
      {unusedNote !== undefined && <span className="toolbar-dim">{unusedNote}</span>}
      <OverrideNote name="quality" label={t.settings.quality} override={override} disabled={disabled} />
    </DialogRow>
  );
}

function LongEdgeRow({ value, disabled, onChange, override }: FieldRowProps<string>) {
  const t = useText('exportDialogs');
  return (
    <DialogRow label={t.settings.maxDim} title={t.longEdgeTip} htmlFor="export-maxdim">
      <TextField
        id="export-maxdim"
        numeric
        placeholder={t.longEdgeFull}
        value={value}
        invalid={value.trim() !== '' && parseMaxDim(value) === null}
        data-testid="export-maxdim"
        disabled={disabled}
        onChange={(ev) => onChange(ev.target.value)}
      />
      <OverrideNote name="maxdim" label={t.settings.maxDim} override={override} disabled={disabled} />
    </DialogRow>
  );
}

function MetadataRow({ value, disabled, onChange, override }: FieldRowProps<ExportMetadataPolicy>) {
  const t = useText('exportDialogs');
  return (
    <DialogRow label={t.settings.metadata} title={t.metadataTip}>
      <Segmented
        aria-label={t.settings.metadata}
        items={named(METADATA_VALUES)}
        value={value}
        data-testid="export-metadata"
        disabled={disabled}
        onChange={(id) => onChange(id as ExportMetadataPolicy)}
      />
      <OverrideNote name="metadata" label={t.settings.metadata} override={override} disabled={disabled} />
    </DialogRow>
  );
}

function ColorSpaceRow({ value, disabled, onChange, override }: FieldRowProps<ExportColorSpace>) {
  const t = useText('exportDialogs');
  return (
    <DialogRow label={t.settings.colorSpace} title={t.colorSpaceTip}>
      <Segmented
        aria-label={t.settings.colorSpace}
        items={[...EXPORT_COLOR_SPACES]}
        value={value}
        data-testid="export-colorspace"
        disabled={disabled}
        onChange={(id) => onChange(id as ExportColorSpace)}
      />
      <OverrideNote name="colorspace" label={t.settings.colorSpace} override={override} disabled={disabled} />
    </DialogRow>
  );
}

function SharpenRow({ value, disabled, onChange, override }: FieldRowProps<ExportSharpen>) {
  const t = useText('exportDialogs');
  return (
    <DialogRow label={t.settings.sharpen} title={t.sharpenTip}>
      <Segmented
        aria-label={t.settings.sharpen}
        items={named(EXPORT_SHARPEN_VALUES)}
        value={value}
        data-testid="export-sharpen"
        disabled={disabled}
        onChange={(id) => onChange(id as ExportSharpen)}
      />
      <OverrideNote name="sharpen" label={t.settings.sharpen} override={override} disabled={disabled} />
    </DialogRow>
  );
}

/**
 * The defaults the rows edit. Seeded from settings.export every time the dialog OPENS: what the
 * last export started with (rememberExportDefaults), not what was changed and then closed.
 */
export function useExportForm(open: boolean) {
  const saved = useAppStore((s) => s.settings.export);
  const [quality, setQuality] = useState(90);
  const [maxDim, setMaxDim] = useState('');
  const [metadata, setMetadata] = useState<ExportMetadataPolicy>('all');
  const [colorSpace, setColorSpace] = useState<ExportColorSpace>('srgb');
  const [sharpen, setSharpen] = useState<ExportSharpen>('none');
  const [format, setFormat] = useState<ExportFormat>('jpeg');
  const [presetName, setPresetName] = useState('');

  const apply = (values: Omit<ExportPreset, 'name'>) => {
    setQuality(values.quality);
    setMaxDim(values.maxDim != null ? String(values.maxDim) : '');
    setMetadata(values.metadata);
    setColorSpace(values.colorSpace);
    setSharpen(values.sharpen ?? 'none');
  };

  const wasOpenRef = useRef(false);
  // a layout effect: after an ordinary one, the values dropped at the last close would show for a frame
  useLayoutEffect(() => {
    if (open && !wasOpenRef.current) {
      apply(saved);
      setFormat(saved.format ?? 'jpeg');
    }
    wasOpenRef.current = open;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const defaults = {
    // a preset edited by hand in settings.json may hold anything
    quality: Math.min(100, Math.max(1, Math.round(quality || 90))),
    maxDim: parseMaxDim(maxDim),
    metadata,
    colorSpace,
    sharpen,
  };
  return {
    defaults,
    /** The long edge as typed (`defaults.maxDim` is what it stands for). */
    maxDimText: maxDim,
    format,
    presetName,
    setQuality,
    setMaxDim,
    setMetadata,
    setColorSpace,
    setSharpen,
    setFormat,
    setPresetName,
    apply,
  };
}

export type ExportForm = ReturnType<typeof useExportForm>;

/** Quality to Sharpen. `overrideOf`: what the chosen output uses instead of a row's default. */
export function ExportDefaultsRows({
  form,
  disabled,
  overrideOf,
  qualityNote,
}: {
  form: ExportForm;
  disabled: boolean;
  overrideOf?: (key: SettingKey) => RowOverride | undefined;
  /** Present: the quality does not apply, and why. */
  qualityNote?: string;
}) {
  const { defaults } = form;
  return (
    <>
      <QualityRow
        value={defaults.quality}
        disabled={disabled}
        onChange={form.setQuality}
        override={overrideOf?.('quality')}
        unusedNote={qualityNote}
      />
      <LongEdgeRow value={form.maxDimText} disabled={disabled} onChange={form.setMaxDim} override={overrideOf?.('maxDim')} />
      <MetadataRow value={defaults.metadata} disabled={disabled} onChange={form.setMetadata} override={overrideOf?.('metadata')} />
      <ColorSpaceRow
        value={defaults.colorSpace}
        disabled={disabled}
        onChange={form.setColorSpace}
        override={overrideOf?.('colorSpace')}
      />
      <SharpenRow value={defaults.sharpen} disabled={disabled} onChange={form.setSharpen} override={overrideOf?.('sharpen')} />
    </>
  );
}

/** Apply a saved export preset, or save the rows' values as one. */
export function ExportPresetRows({ form, disabled }: { form: ExportForm; disabled: boolean }) {
  const t = useText('exportDialogs');
  const presets = useAppStore((s) => s.settings.exportPresets);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const { presetName, setPresetName } = form;

  const applyPreset = (preset: ExportPreset) => {
    form.apply(preset);
    setPresetName(preset.name);
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    // over the preset it replaces: a key a newer build stored there stays
    const preset: ExportPreset = { ...presets.find((p) => p.name === name), name, ...form.defaults };
    void updateSettings({ exportPresets: [...presets.filter((p) => p.name !== name), preset] });
  };

  return (
    <>
      <DialogRow label={t.preset} title={t.presetTip} htmlFor="export-preset">
        <Select
          id="export-preset"
          value={presets.some((p) => p.name === presetName) ? presetName : ''}
          data-testid="export-preset"
          disabled={disabled || presets.length === 0}
          onChange={(ev) => {
            const preset = presets.find((p) => p.name === ev.target.value);
            if (preset) applyPreset(preset);
          }}
        >
          <option value="">–</option>
          {presets.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
            </option>
          ))}
        </Select>
      </DialogRow>
      <DialogRow>
        <TextField
          aria-label={t.presetName}
          placeholder={t.presetName}
          value={presetName}
          data-testid="export-preset-name"
          disabled={disabled}
          onChange={(ev) => setPresetName(ev.target.value)}
        />
        <Button
          onClick={savePreset}
          disabled={disabled || presetName.trim() === ''}
          data-testid="export-save-preset"
          tip={t.savePresetTip}
        >
          {t.savePreset}
        </Button>
      </DialogRow>
    </>
  );
}
