/**
 * Every text the UI shows (docs/spec/i18n.md; how to add one: docs/design/silverbox.md "文言").
 * One file per screen area, each with an `en` object and a `ja` object typed from it, so a text
 * missing in one language does not compile. A sentence with a value in it is a function.
 *
 *   const t = useText('toolbar');          // in a component: renders again when the language changes
 *   <Button tip={t.saveTip}>{t.save}</Button>
 *
 *   text('notices').saved(name)            // outside React, called at the moment the text is needed
 *
 * Never keep the result in a module-level constant: it would stay in the language of the import.
 */
import { canvas } from './canvas';
import { dialogs } from './dialogs';
import { exportDialogs } from './exportDialogs';
import { filmstrip } from './filmstrip';
import { inspector } from './inspector';
import { kit } from './kit';
import { labels } from './labels';
import { currentLanguage, useLanguage } from './language';
import { menus } from './menus';
import { nodes } from './nodes';
import { notices } from './notices';
import { settings } from './settings';
import { shell } from './shell';
import { toolbar } from './toolbar';

export const AREAS = {
  canvas,
  dialogs,
  exportDialogs,
  filmstrip,
  inspector,
  kit,
  labels,
  menus,
  nodes,
  notices,
  settings,
  shell,
  toolbar,
};

export type TextArea = keyof typeof AREAS;
export type Texts<A extends TextArea> = (typeof AREAS)[A]['en'];

/** The texts of an area in the language shown now. */
export function text<A extends TextArea>(area: A): Texts<A> {
  return AREAS[area][currentLanguage()];
}

/** `text` for components. */
export function useText<A extends TextArea>(area: A): Texts<A> {
  return AREAS[area][useLanguage()];
}

export { currentLanguage, onLanguageChange, setLanguageSetting, useLanguage } from './language';
