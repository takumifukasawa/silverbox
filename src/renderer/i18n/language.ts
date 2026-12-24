/**
 * The language the UI shows now. It lives outside the app store so that the store itself can use
 * the texts (notices) without an import cycle; appStore.ts passes `settings.language` in whenever
 * the settings change.
 */
import { useSyncExternalStore } from 'react';
import { resolveLanguage, type Language, type LanguageSetting } from '../../../shared/language';

let setting: LanguageSetting = 'system';
let language = resolve();
const listeners = new Set<() => void>();

function resolve(): Language {
  // unit tests have no document; there `system` is English, not the language of the machine
  if (typeof document === 'undefined') return resolveLanguage(setting, '', true);
  const flags = window.silverbox?.testFlags;
  // the CLI runs in this renderer too, and what it prints is never translated (L4)
  if (flags?.forceDefaults) return 'en';
  // Electron sets navigator.language from the OS's preferred languages
  return resolveLanguage(setting, navigator.language, !!flags?.isTest);
}

/** Shows `next` from now on: every component that uses `useText` renders again. */
export function setLanguageSetting(next: LanguageSetting): void {
  if (next === setting) return;
  setting = next;
  const resolved = resolve();
  if (resolved === language) return;
  language = resolved;
  applyToDocument();
  for (const listener of [...listeners]) listener();
}

export const currentLanguage = (): Language => language;

export function onLanguageChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The last argument is for a static render (renderToStaticMarkup in a test), which throws without it. */
export const useLanguage = (): Language => useSyncExternalStore(onLanguageChange, currentLanguage, currentLanguage);

/** `<html lang>` picks the Japanese glyph shapes and line breaks. */
function applyToDocument(): void {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}
applyToDocument();
