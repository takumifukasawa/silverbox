/**
 * The screens scripts/verify-i18n.mjs reads in both languages, one file per screen area (the same
 * split as src/renderer/i18n/), so that two branches never edit the same list.
 *
 * A screen: {
 *   name,
 *   root,        a CSS selector; every visible text, title, aria-label and placeholder under it is read
 *   open(c)?,    shows the screen; c = { page, byId(testid), setState(partial of the app store) }
 *   close(c)?,   puts the app back
 *   ja,          labels that must be there in Japanese (exact text)
 *   same?,       regular expressions for texts that are the same in both languages (names users
 *                gave, file names, terms the spec keeps in Latin letters)
 * }
 * The script fails on Japanese in the English screen, and on a text with Latin words that is the
 * same in both languages, or holds three English words in a row, and is not in `same` (= not
 * translated).
 *
 * The app it runs in: photo a.JPG open and linked to the shared look "Coast", b.JPG selected with
 * it, a saved preset "Sunset", two outputs ("main", "main copy"), compare view on.
 */
import { screens as canvas } from './canvas.mjs';
import { screens as exportDialogs } from './exportDialogs.mjs';
import { screens as filmstrip } from './filmstrip.mjs';
import { screens as inspector } from './inspector.mjs';
import { screens as nodes } from './nodes.mjs';
import { screens as notices } from './notices.mjs';
import { screens as shell } from './shell.mjs';
import { screens as toolbar } from './toolbar.mjs';

export const SCREENS = [...toolbar, ...shell, ...inspector, ...canvas, ...nodes, ...filmstrip, ...exportDialogs, ...notices];
