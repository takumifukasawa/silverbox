/**
 * The UI language setting (docs/spec/i18n.md L1, L6), shared by main (settings.json, native
 * dialogs) and the renderer (src/renderer/i18n/).
 */
export type Language = 'en' | 'ja';
export type LanguageSetting = 'system' | Language;

/** What settings.json holds; an unknown value (a newer build's language) reads as `system`. */
export function sanitizeLanguage(raw: unknown): LanguageSetting {
  return raw === 'en' || raw === 'ja' ? raw : 'system';
}

/**
 * The language to show. `osLanguage` is a BCP 47 tag ("ja-JP"). `systemIsEnglish`: test mode, where
 * `system` must not depend on the machine the verify scripts run on.
 */
export function resolveLanguage(setting: LanguageSetting, osLanguage: string, systemIsEnglish: boolean): Language {
  if (setting !== 'system') return setting;
  return !systemIsEnglish && /^ja\b/i.test(osLanguage) ? 'ja' : 'en';
}
