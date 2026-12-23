import { beforeEach, expect, it, vi } from 'vitest';

const os = { locale: 'ja-JP' };
const settings = { language: 'system' };
vi.mock('electron', () => ({ app: { getLocale: () => os.locale } }));
vi.mock('./settings', () => ({ readSettings: async () => settings }));
import { mainText } from './texts';

beforeEach(() => {
  settings.language = 'system';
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
