import { beforeEach, expect, it, vi } from 'vitest';

const os = { locale: 'ja-JP' };
const settings: { language: string; error?: Error } = { language: 'system' };
vi.mock('electron', () => ({ app: { getLocale: () => os.locale } }));
vi.mock('./settings', () => ({
  readSettings: async () => {
    if (settings.error) throw settings.error;
    return settings;
  },
}));
import { mainText } from './texts';

beforeEach(() => {
  settings.language = 'system';
  settings.error = undefined;
  os.locale = 'ja-JP';
  vi.stubEnv('SILVERBOX_TEST', '');
});

it('the dialogs follow the language setting as it is when they open', async () => {
  expect((await mainText()).exportImageTitle).toBe('画像を書き出し');
  settings.language = 'en';
  expect((await mainText()).exportImageTitle).toBe('Export image');
  settings.language = 'ja';
  expect((await mainText()).images).toBe('画像（RAW / JPEG）');
});

it('system is the OS language, and English in test mode', async () => {
  os.locale = 'en-US';
  expect((await mainText()).save).toBe('Save');
  os.locale = 'ja-JP';
  vi.stubEnv('SILVERBOX_TEST', '1');
  expect((await mainText()).save).toBe('Save');
});

it('settings that cannot be read do not keep a dialog from opening: it follows the OS', async () => {
  settings.error = new Error('EACCES: permission denied');
  expect((await mainText()).openImageTitle).toBe('画像を開く');
  os.locale = 'en-US';
  expect((await mainText()).openImageTitle).toBe('Open image');
});

it('nothing is left in English in Japanese, except the names of file formats', async () => {
  settings.language = 'ja';
  const left = Object.entries(await mainText()).filter(([, s]) => !/[\u3040-\u30ff\u4e00-\u9fff]/.test(s));
  expect(left.map(([key]) => key)).toEqual(['cubeLut', 'adobeCubeLut']);
});
