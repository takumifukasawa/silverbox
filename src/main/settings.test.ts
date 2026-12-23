import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { getPath } = vi.hoisted(() => ({ getPath: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath } }));

let dir: string;

beforeEach(async () => {
  vi.resetModules();
  dir = await mkdtemp(join(tmpdir(), 'silverbox-settings-test-'));
  getPath.mockReturnValue(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('persists both settings updates when requested concurrently on first launch', async () => {
  const { updateSettings, readSettings } = await import('./settings');
  await Promise.all([
    updateSettings({ rawOpenPreset: 'portrait' }),
    updateSettings({ baselineExposureEV: 1 }),
  ]);

  const persisted = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'));
  expect(persisted).toMatchObject({ rawOpenPreset: 'portrait', baselineExposureEV: 1 });
  expect(await readSettings()).toEqual(persisted);
});

it('keeps the last saved settings visible after a failed write and allows a retry', async () => {
  const { updateSettings, readSettings } = await import('./settings');
  const initial = await readSettings();
  getPath.mockReturnValue(join(dir, 'missing'));

  await expect(updateSettings({ rawOpenPreset: 'lost' })).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readSettings()).toEqual(initial);

  getPath.mockReturnValue(dir);
  await expect(updateSettings({ baselineExposureEV: 1 })).resolves.toMatchObject({
    rawOpenPreset: initial.rawOpenPreset,
    baselineExposureEV: 1,
  });
});

// Output sharpening (docs/spec/features-next-2.md F3/F4).
it("fills export.sharpen with 'none' when absent or invalid, keeps a valid one, and keeps unknown export keys", async () => {
  const { sanitizeSettings } = await import('./settings');
  expect(sanitizeSettings({}).export.sharpen).toBe('none');
  expect(sanitizeSettings({ export: { quality: 80 } }).export).toMatchObject({ quality: 80, sharpen: 'none' });
  expect(sanitizeSettings({ export: { sharpen: 'max' } }).export.sharpen).toBe('none');
  const kept = sanitizeSettings({ export: { sharpen: 'high', futureKey: { a: 1 } } }).export as unknown as Record<string, unknown>;
  expect(kept.sharpen).toBe('high');
  expect(kept.futureKey).toEqual({ a: 1 });
});

it("export presets: an old preset reads as sharpen 'none', a valid one is kept, unknown keys survive", async () => {
  const { sanitizeSettings } = await import('./settings');
  const presets = sanitizeSettings({
    exportPresets: [
      { name: 'old', quality: 80, maxDim: 2048, metadata: 'minimal', colorSpace: 'srgb' },
      { name: 'web', quality: 85, maxDim: 2048, metadata: 'all', colorSpace: 'srgb', sharpen: 'standard', futureKey: 3 },
      { name: 'bad', sharpen: 42 },
    ],
  }).exportPresets as unknown as Record<string, unknown>[];
  expect(presets.map((p) => [p.name, p.sharpen])).toEqual([
    ['old', 'none'],
    ['web', 'standard'],
    ['bad', 'none'],
  ]);
  expect(presets[0]).toMatchObject({ quality: 80, maxDim: 2048, metadata: 'minimal' });
  expect(presets[1]!.futureKey).toBe(3);
});

it('export.sharpen survives an updateSettings round trip through settings.json', async () => {
  const { updateSettings } = await import('./settings');
  await updateSettings({ export: { quality: 90, maxDim: null, metadata: 'all', colorSpace: 'srgb', sharpen: 'low' } });
  const persisted = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'));
  expect(persisted.export.sharpen).toBe('low');
});

// Batch export file format (docs/spec/features-next-2.md G9).
it("fills export.format with 'jpeg' when absent or invalid and keeps a valid one", async () => {
  const { sanitizeSettings } = await import('./settings');
  expect(sanitizeSettings({}).export.format).toBe('jpeg');
  expect(sanitizeSettings({ export: { format: 'webp' } }).export.format).toBe('jpeg');
  expect(sanitizeSettings({ export: { format: 'TIFF' } }).export.format).toBe('jpeg');
  for (const f of ['jpeg', 'png', 'tiff']) expect(sanitizeSettings({ export: { format: f } }).export.format).toBe(f);
});

it('export presets never carry a format, neither the default nor a stored one', async () => {
  const { sanitizeSettings } = await import('./settings');
  const presets = sanitizeSettings({
    exportPresets: [
      { name: 'plain', quality: 80, maxDim: null, metadata: 'all', colorSpace: 'srgb' },
      { name: 'sneaky', quality: 80, maxDim: null, metadata: 'all', colorSpace: 'srgb', format: 'tiff', futureKey: 1 },
    ],
  }).exportPresets as unknown as Record<string, unknown>[];
  expect(presets.map((p) => 'format' in p)).toEqual([false, false]);
  expect(presets[1]!.futureKey).toBe(1);
});

it('export.format survives an updateSettings round trip and a partial export update', async () => {
  const { updateSettings, readSettings } = await import('./settings');
  await updateSettings({ export: { ...(await readSettings()).export, format: 'tiff' } });
  await updateSettings({ export: { quality: 70, maxDim: null, metadata: 'all', colorSpace: 'srgb' } });
  const persisted = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'));
  expect(persisted.export).toMatchObject({ quality: 70, format: 'tiff' });
});

// UI language (docs/spec/i18n.md L1).
it("language: 'system' when absent or unknown, a known one is kept and survives a round trip", async () => {
  const { sanitizeSettings, updateSettings } = await import('./settings');
  expect(sanitizeSettings({}).language).toBe('system');
  for (const raw of ['fr', 'JA', 1, null]) expect(sanitizeSettings({ language: raw }).language).toBe('system');
  for (const known of ['system', 'en', 'ja']) expect(sanitizeSettings({ language: known }).language).toBe(known);
  await updateSettings({ language: 'ja' });
  expect(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')).language).toBe('ja');
});

it("keeps the 'adobergb' color space in the export defaults and in presets, and falls back to sRGB on an unknown one", async () => {
  const { sanitizeSettings } = await import('./settings');
  const s = sanitizeSettings({ export: { colorSpace: 'adobergb' }, exportPresets: [{ name: 'print', colorSpace: 'adobergb' }] });
  expect([s.export.colorSpace, s.exportPresets[0]!.colorSpace]).toEqual(['adobergb', 'adobergb']);
  expect(sanitizeSettings({ export: { colorSpace: 'prophoto' } }).export.colorSpace).toBe('srgb');
});
