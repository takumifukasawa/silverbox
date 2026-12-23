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
