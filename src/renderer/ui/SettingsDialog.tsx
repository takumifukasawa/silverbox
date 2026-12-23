import { useRef, useState } from 'react';
import { rawOpenPresetSlug, useAppStore } from '../store/appStore';
import { useText } from '../i18n';
import { LANGUAGE_NAMES } from '../i18n/settings';
import { sanitizeLanguage } from '../../../shared/language';
import { Button, Dialog, DialogRow, NumberField, Segmented, Select, Switch, TextField, type NumberFieldProps } from './kit';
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
  const t = useText('settings');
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
      title={t.title}
      testId="settings-dialog"
      className="settings-dialog"
      onBackdropClick={() => setOpen(false)}
      footer={
        <Button onClick={() => setOpen(false)} data-testid="settings-close-button">
          {t.close}
        </Button>
      }
    >
      <DialogRow label={t.language} title={t.languageTip}>
        <Segmented
          aria-label={t.language}
          data-testid="settings-language"
          items={[
            { id: 'system', label: t.languageSystem },
            { id: 'en', label: LANGUAGE_NAMES.en },
            { id: 'ja', label: LANGUAGE_NAMES.ja },
          ]}
          value={settings.language}
          onChange={(id) => void updateSettings({ language: sanitizeLanguage(id) })}
        />
      </DialogRow>
      <div title={t.autosaveTip}>
        <Switch
          checked={settings.autosaveSidecar}
          data-testid="settings-autosave-checkbox"
          onChange={(checked) => void updateSettings({ autosaveSidecar: checked })}
        >
          {t.autosave}
        </Switch>
      </div>
      <DialogRow
        label={t.rawPreset}
        title={t.rawPresetTip}
        htmlFor="settings-raw-open-preset"
      >
        <Select
          id="settings-raw-open-preset"
          value={openPreset}
          data-testid="settings-raw-open-preset"
          onChange={(ev) => void updateSettings({ [openPresetField]: ev.target.value })}
        >
          <option value="">{t.rawPresetNone}</option>
          {presets.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name}
            </option>
          ))}
          {openPresetMissing && <option value={openPreset}>{t.rawPresetMissing(openPreset)}</option>}
        </Select>
      </DialogRow>
      <DialogRow
        label={t.baselineExposure}
        title={t.baselineExposureTip}
      >
        <SettingNumber
          label={t.baselineExposure}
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
        label={t.previewLongEdge}
        title={t.previewLongEdgeTip}
      >
        <SettingNumber
          label={t.previewLongEdge}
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
        label={t.quickProjectFolder}
        title={t.quickProjectFolderTip}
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
        label={t.libraryFolder}
        title={t.libraryFolderTip}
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
