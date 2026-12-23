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
