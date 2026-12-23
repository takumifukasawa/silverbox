import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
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
import { capitalized } from './labels';

/**
 * The settings rows both faces of the export dialog share (one photo: ExportDialog.tsx, the
 * filmstrip selection: BatchExportDialog.tsx), and the state behind them.
 */

const METADATA_ITEMS = [
  { id: 'all', label: 'All' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'none', label: 'None' },
];
const COLOR_SPACE_ITEMS = [
  { id: 'srgb', label: 'sRGB' },
  { id: 'p3', label: 'Display P3' },
];
const SHARPEN_ITEMS = EXPORT_SHARPEN_VALUES.map((id) => ({ id, label: capitalized(id) }));

export type SettingKey = keyof ExportOverrides;

/** The settings in the order of the rows, as the "All outputs" list heads them. */
export const SETTING_COLUMNS: { key: SettingKey; label: string }[] = [
  { key: 'quality', label: 'Quality' },
  { key: 'maxDim', label: 'Long edge' },
  { key: 'metadata', label: 'Metadata' },
  { key: 'colorSpace', label: 'Color space' },
  { key: 'sharpen', label: 'Sharpen' },
];

/** A setting's value in the words its own row uses. */
export function settingText(settings: ExportOverrides, key: SettingKey): string {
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
export type RowOverride = { text: string; onClear: () => void };

// One component per row. The field always edits the default; `override` (absent: the default is
// what the export uses) adds the value the chosen output really uses.
export type FieldRowProps<T> = { value: T; disabled: boolean; onChange: (value: T) => void; override?: RowOverride };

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

function QualityRow({ value, disabled, onChange, override, unusedNote }: FieldRowProps<number> & { unusedNote?: string }) {
  return (
    <DialogRow label="Quality" title="JPEG quality (1–100)">
      <NumberField
        label="Quality"
        value={value}
        min={1}
        max={100}
        step={1}
        data-testid="export-quality"
        disabled={disabled || unusedNote !== undefined}
        onChange={(v) => onChange(Math.round(v))}
      />
      {unusedNote !== undefined && <span className="toolbar-dim">{unusedNote}</span>}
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
        placeholder="Full"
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

/**
 * The defaults the rows edit. Seeded from settings.export every time the dialog OPENS — a
 * settingsGet() round-trip may have landed while it was closed.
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
  useEffect(() => {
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
      <DialogRow label="Preset" title="Apply a saved export preset (quality/long edge/metadata/color space/sharpen)" htmlFor="export-preset">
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
          aria-label="Preset name"
          placeholder="Preset name"
          value={presetName}
          data-testid="export-preset-name"
          disabled={disabled}
          onChange={(ev) => setPresetName(ev.target.value)}
        />
        <Button
          onClick={savePreset}
          disabled={disabled || presetName.trim() === ''}
          data-testid="export-save-preset"
          tip="Save the current quality/long edge/metadata/color space/sharpen as a named preset"
        >
          Save preset
        </Button>
      </DialogRow>
    </>
  );
}
