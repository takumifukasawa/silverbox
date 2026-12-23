/**
 * Texts main itself shows: the titles, buttons and file type names of the native dialogs
 * (docs/spec/i18n.md L3). Same shape as an area of src/renderer/i18n/. What the CLI prints and
 * the console log are never translated.
 */
import { app } from 'electron';
import { resolveLanguage } from '../../shared/language';
import { readSettings } from './settings';

const en = {};

const ja: typeof en = {};

/** The texts in the language of the settings, read at the moment a dialog opens. */
export async function mainText(): Promise<typeof en> {
  const { language } = await readSettings();
  return { en, ja }[resolveLanguage(language, app.getLocale(), process.env['SILVERBOX_TEST'] === '1')];
}
