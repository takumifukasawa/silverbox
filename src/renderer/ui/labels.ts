import type { AddableKind } from '../engine/graph/graphDoc';
import { currentLanguage, text } from '../i18n';
import { OPTION_NAMES_JA } from '../i18n/labels';

/*
 * Call these while rendering, in a component that uses `useText` / `useLanguage`: a list built
 * once at module level would keep the language of the import.
 */

/** A node kind as the two add menus (Toolbar, PortAddMenu) name it: in words, like every menu. */
export function addKindLabel(kind: AddableKind): string {
  return text('labels').kinds[kind];
}

/** A choice stored as a word ('minimal', 'red'), as a control shows it. */
export function optionLabel(id: string): string {
  return (currentLanguage() === 'ja' ? OPTION_NAMES_JA[id] : undefined) ?? capitalized(id);
}

/** English only: for the screens that are not translated yet. Others use `optionLabel`. */
export function capitalized(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}
