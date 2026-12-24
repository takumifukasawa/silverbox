import { afterEach, expect, it, vi } from 'vitest';
import { resolveLanguage, sanitizeLanguage } from '../../../shared/language';
import { AREAS, currentLanguage, onLanguageChange, setLanguageSetting, text } from './index';
import { addKindLabel, optionLabel } from '../ui/labels';

afterEach(() => setLanguageSetting('system'));

const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff\uff01-\uff9f]/;

/** Every text of a dictionary with its path; a sentence is called with stand-in values. */
function entries(value: unknown, path: string): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (typeof value === 'function') return [[path, String((value as (...a: unknown[]) => unknown)(2, 3, 4))]];
  return Object.entries(value as object).flatMap(([k, v]) => entries(v, `${path}.${k}`));
}

it('the English texts hold no Japanese', () => {
  for (const [area, { en }] of Object.entries(AREAS)) {
    for (const [path, s] of entries(en, area)) expect(s, path).not.toMatch(JAPANESE);
  }
});

it('the Japanese texts follow the wording rules of docs/spec/i18n.md', () => {
  for (const [area, { ja }] of Object.entries(AREAS)) {
    for (const [path, s] of entries(ja, area)) {
      expect(s.trim(), path).not.toBe('');
      expect(s, `${path}: write バージョン`).not.toMatch(/版(?!画)/);
    }
  }
});

/** Japanese texts without a Japanese character, each with why it is right. */
const SAME_IN_JAPANESE: Record<string, string> = {
  'inspector.baseTones.aces': "the tone mapper's own name",
  'inspector.baseTones.agx': "the tone mapper's own name",
  'inspector.baseTones.agx_punchy': "the tone mapper's own name",
  'inspector.baseTones.reinhard': "the tone mapper's own name",
  'inspector.baseTones.sigmoid': "the tone mapper's own name",
  'inspector.hsl': 'spec i18n.md: written in Latin letters everywhere',
  'inspector.lut': 'spec i18n.md: written in Latin letters everywhere',
  'inspector.opTitles.lut': 'spec i18n.md: written in Latin letters everywhere',
  'labels.families.hsl': 'spec i18n.md: written in Latin letters everywhere',
  'labels.kinds.lut': 'spec i18n.md: written in Latin letters everywhere',
  'toolbar.addLut': 'spec i18n.md: written in Latin letters everywhere',
};

it('no Japanese text is left in English', () => {
  const left = Object.entries(AREAS)
    .flatMap(([area, { ja }]) => entries(ja, area))
    .filter(([, s]) => /[A-Za-z]{2}/.test(s) && !JAPANESE.test(s))
    .map(([path]) => path);
  // a text that is right as it is: add it to the list with the reason
  expect(left.sort()).toEqual(Object.keys(SAME_IN_JAPANESE).sort());
});

it('a missing, extra or wrongly typed Japanese text does not compile', () => {
  const en = { save: 'Save', saved: (n: number) => `${n} saved` };
  // @ts-expect-error `saved` is missing
  const missing: typeof en = { save: '保存' };
  // @ts-expect-error `close` is not in the English
  const extra: typeof en = { save: '保存', saved: (n) => `${n} 枚`, close: '閉じる' };
  // @ts-expect-error a sentence with a value stays a function
  const plain: typeof en = { save: '保存', saved: '保存しました' };
  expect([missing, extra, plain]).toHaveLength(3);
});

it('system follows the OS language, except in test mode', () => {
  expect(resolveLanguage('system', 'ja', false)).toBe('ja');
  expect(resolveLanguage('system', 'ja-JP', false)).toBe('ja');
  expect(resolveLanguage('system', 'en-JP', false)).toBe('en');
  expect(resolveLanguage('system', 'fr', false)).toBe('en');
  expect(resolveLanguage('system', 'ja-JP', true)).toBe('en');
  expect(resolveLanguage('ja', 'en-US', true)).toBe('ja');
  expect(resolveLanguage('en', 'ja-JP', false)).toBe('en');
  expect(['ja', 'en', 'system', 'fr', 3, undefined].map(sanitizeLanguage)).toEqual(['ja', 'en', 'system', 'system', 'system', 'system']);
});

it('switching changes the texts and tells the listeners once', () => {
  const listener = vi.fn();
  const stop = onLanguageChange(listener);
  expect(text('settings').title).toBe('Settings');
  setLanguageSetting('ja');
  setLanguageSetting('ja');
  expect(currentLanguage()).toBe('ja');
  expect(text('settings').title).toBe('設定');
  expect(addKindLabel('exposure')).toBe('露光量');
  expect(optionLabel('minimal')).toBe('最小限');
  setLanguageSetting('en');
  expect(listener).toHaveBeenCalledTimes(2);
  setLanguageSetting('system'); // English here: nothing to show anew
  expect(listener).toHaveBeenCalledTimes(2);
  expect(optionLabel('minimal')).toBe('Minimal');
  stop();
});
