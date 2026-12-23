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
 * Escape (App.tsx's shortcut chain) and a backdrop click both close it — the
 * same patterns as ExportDialog.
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
      <div title="Debounced (1s) sidecar autosave while an image is open — persisted in settings.json">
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
        title="Preset applied when a RAW with no saved edits is opened (like Lightroom's raw defaults). Also what Reset all edits returns to, and what the CLI renders. Photos you have already edited keep their own look."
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
      <span className="toolbar-dim dialog-hint">unedited RAWs only; applies from the next open</span>
      <DialogRow
        label="Baseline exposure"
        title="Baseline exposure applied to RAW decodes (EV) — the linear first stage of the default look; the per-camera base curve is the second. Re-decodes the open image immediately (round-10 fix); will be calibrated against Lightroom."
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
      <span className="toolbar-dim dialog-hint">applies immediately to the open image; will be calibrated against Lightroom</span>
      <DialogRow
        label="Preview long edge"
        title="Long-edge cap (px) for the interactive decode preview. Applies from the next open; export always decodes full-res."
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
      <span className="toolbar-dim dialog-hint">applies from the next open</span>
      <DialogRow
        label="Quick project folder"
        title="Where a photo lands when no project is active yet — a real, visible folder you can open in Finder/git, never a hidden app cache. Only takes effect for a NEW quick project (an already-active one doesn't move — 'Save as project…' is planned separately)."
        htmlFor="settings-quick-project-dir"
      >
        <TextField
          id="settings-quick-project-dir"
          value={settings.quickProjectDir}
          data-testid="settings-quick-project-dir"
          onChange={(ev) => void updateSettings({ quickProjectDir: ev.target.value })}
        />
      </DialogRow>
      <span className="toolbar-dim dialog-hint">only affects a NEW quick project, not the one already active</span>
      <DialogRow
        label="Library folder"
        title="Where saved presets and shared-look templates live (docs/brief-bank/linked-looks-stage-e.md) — a real, visible folder you can open in Finder/git, never a hidden app cache. Changing this re-runs the one-time legacy-presets migration for the new location and re-arms its folder watch."
        htmlFor="settings-library-dir"
      >
        <TextField
          id="settings-library-dir"
          value={settings.libraryDir}
          data-testid="settings-library-dir"
          onChange={(ev) => void updateSettings({ libraryDir: ev.target.value })}
        />
      </DialogRow>
      <span className="toolbar-dim dialog-hint">
        presets/shared-look templates read from here + the legacy presets dir, written here only
      </span>
    </Dialog>
  );
}
