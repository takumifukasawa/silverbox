import { useRef, useState } from 'react';
import { rawOpenPresetSlug, useAppStore } from '../store/appStore';
import { Button, Dialog, DialogRow, NumberField, Select, Switch, TextField, type NumberFieldProps } from './kit';
import { settingNumber, type SettingGrid } from './settingsNumber';

/** Grids of the two number settings; the EV range is the one settings.ts clamps to. */
const EV_GRID: SettingGrid = { step: 0.25, base: 0 };
const EV_LIMIT = 5;
const LONG_EDGE_GRID: SettingGrid = { step: 64, base: 256 };

type SettingNumberProps = Pick<NumberFieldProps, 'label' | 'unit' | 'min' | 'max' | 'precision' | 'data-testid'> & {
  value: number;
  grid: SettingGrid;
  /** What gets saved for a new value; null = not acceptable, keep the present one. */
  accept?: (v: number, typed: boolean) => number | null;
  save: (v: number) => Promise<void>;
};

/**
 * A number that is written to settings.json. A drag is saved once, when it ends (every save is a
 * file write, and for the baseline exposure a re-decode); Escape during it saves nothing. The new
 * value is shown until the save has gone through, because the store's copy lags by the IPC trip.
 */
function SettingNumber({ value, grid, accept = (v) => v, save, ...field }: SettingNumberProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const dragged = useRef<number | null>(null);
  const shown = draft ?? value;

  const commit = (v: number) => {
    setDraft(v);
    void save(v).finally(() => setDraft((d) => (d === v ? null : d)));
  };

  return (
    <NumberField
      {...field}
      value={shown}
      step={grid.step}
      onChange={(v, how) => {
        const next = accept(settingNumber(grid, v, how, shown), how === 'type');
        if (next === null) return;
        if (how === 'drag') {
          dragged.current = next;
          setDraft(next);
        } else commit(next);
      }}
      onDragStart={() => {
        dragged.current = null;
      }}
      onDragEnd={(end) => {
        if (end === 'cancel') setDraft(null);
        else if (dragged.current !== null) commit(dragged.current);
      }}
    />
  );
}

/**
 * Settings dialog (UX pack C §4): the app-preferences that used to hide in
 * settings.json (or awkwardly in the export dialog's footer). Opened by the
 * toolbar's "Settings…" gear. All controls persist through updateSettings (the
 * existing settings.json IPC round-trip) — no separate save button; each edit
 * commits immediately (a number when its text is entered or its drag ends).
 *
 * Escape and a backdrop click both close it.
 */
export function SettingsDialog() {
  const open = useAppStore((s) => s.settingsDialogOpen);
  const setOpen = useAppStore((s) => s.setSettingsDialogOpen);
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const presets = useAppStore((s) => s.presets);

  if (!open) return null;

  const isTest = !!window.silverbox?.testFlags?.isTest;
  const openPreset = rawOpenPresetSlug(settings, isTest);
  const openPresetField = isTest ? 'rawOpenPresetTest' : 'rawOpenPreset';
  const openPresetMissing = openPreset !== '' && !presets.some((p) => p.slug === openPreset);

  return (
    <Dialog
      title="Settings"
      testId="settings-dialog"
      onBackdropClick={() => setOpen(false)}
      footer={
        <Button onClick={() => setOpen(false)} data-testid="settings-close-button">
          Close
        </Button>
      }
    >
      <div title="Saves the edits 1 second after the last change, while an image is open">
        <Switch
          checked={settings.autosaveSidecar}
          data-testid="settings-autosave-checkbox"
          onChange={(checked) => void updateSettings({ autosaveSidecar: checked })}
        >
          Autosave sidecar
        </Switch>
      </div>
      <DialogRow
        label="Preset on RAW open"
        title="Applied to a RAW with no saved edits, from the next open; also what Reset and the CLI start from. Edited photos keep their look"
        htmlFor="settings-raw-open-preset"
      >
        <Select
          id="settings-raw-open-preset"
          value={openPreset}
          data-testid="settings-raw-open-preset"
          onChange={(ev) => void updateSettings({ [openPresetField]: ev.target.value })}
        >
          <option value="">None (neutral)</option>
          {presets.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name}
            </option>
          ))}
          {openPresetMissing && <option value={openPreset}>{openPreset} (missing)</option>}
        </Select>
      </DialogRow>
      <DialogRow
        label="Baseline exposure"
        title="Exposure added to every RAW before the develop settings; applies at once to the open image"
      >
        <SettingNumber
          label="Baseline exposure"
          unit="EV"
          value={settings.baselineExposureEV}
          grid={EV_GRID}
          min={-EV_LIMIT}
          max={EV_LIMIT}
          precision={3}
          data-testid="settings-baseline-ev"
          save={(v) => updateSettings({ baselineExposureEV: v })}
        />
      </DialogRow>
      <DialogRow
        label="Preview long edge"
        title="Size of the preview while editing, from the next open; an export always uses the full resolution"
      >
        <SettingNumber
          label="Preview long edge"
          unit="px"
          value={settings.previewLongEdge}
          grid={LONG_EDGE_GRID}
          accept={(v, typed) => {
            // a typed size may be under the grid's start, as before; steps and drags stop there
            const px = typed ? Math.round(v) : Math.max(LONG_EDGE_GRID.base, v);
            return px > 0 ? px : null;
          }}
          data-testid="settings-preview-longedge"
          save={(v) => updateSettings({ previewLongEdge: v })}
        />
      </DialogRow>
      <DialogRow
        label="Quick project folder"
        title="Where photos go when no project is open; applies to the next new quick project, not to the open one"
        htmlFor="settings-quick-project-dir"
      >
        <TextField
          id="settings-quick-project-dir"
          value={settings.quickProjectDir}
          data-testid="settings-quick-project-dir"
          onChange={(ev) => void updateSettings({ quickProjectDir: ev.target.value })}
        />
      </DialogRow>
      <DialogRow
        label="Library folder"
        title="Where presets and shared looks are saved and read; presets in the old presets folder are still read"
        htmlFor="settings-library-dir"
      >
        <TextField
          id="settings-library-dir"
          value={settings.libraryDir}
          data-testid="settings-library-dir"
          onChange={(ev) => void updateSettings({ libraryDir: ev.target.value })}
        />
      </DialogRow>
    </Dialog>
  );
}
