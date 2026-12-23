/**
 * The keyboard while a modal dialog is open. Every kit Dialog registers here while it is mounted;
 * the last one is on top and is the only thing the keyboard reaches:
 *
 * - Escape runs the top dialog's `onEscape` and nothing else (it keeps the filmstrip selection, the
 *   canvas modes, …), unless the focused field uses it (keys.ts: a drag or a text entry in
 *   progress) or it ends an input-method composition.
 * - With the focus outside the dialog (on <body>, or on the control it was opened from) no other
 *   key gets anywhere: no shortcut of the app, and no Space / Enter on the control behind. Tab
 *   moves into the dialog.
 * - With the focus inside, the key goes to the dialog's own controls. The app's window-level
 *   handlers ask `modalBlocksShortcut` (App.tsx) or `controlOwnsKey` (the panels' unmodified
 *   keys), and Dialog keeps Backspace / Delete from document, where React Flow listens.
 * - `editsDocument`: ⌘Z / ⌘⇧Z / ⌘Y and ⌘S still act (the export dialog of one photo changes the
 *   document: a removed override can be undone and saved).
 *
 * `installModalKeys` must run before any other window keydown listener is added, because it stops
 * the ones after it: App.tsx calls it in a layout effect, which React runs before every effect.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { controlOwnsKey, type KeyEventLike } from './keys';

export type ModalOptions = { onEscape: () => void; editsDocument?: boolean };
type OpenDialog = { box: HTMLElement; options: () => ModalOptions };

const openDialogs: OpenDialog[] = [];
/** The Escape that closed a dialog is still held down: its repeats must not reach the app. */
let escapeHeld = false;

/** Registers the dialog whose box is `boxRef` for as long as the calling component is mounted. */
export function useModalKeys(boxRef: RefObject<HTMLElement | null>, options: ModalOptions): void {
  const latest = useRef(options);
  latest.current = options;
  useLayoutEffect(() => {
    if (!boxRef.current) return;
    const entry: OpenDialog = { box: boxRef.current, options: () => latest.current };
    openDialogs.push(entry);
    return () => {
      openDialogs.splice(openDialogs.indexOf(entry), 1);
    };
  }, [boxRef]);
}

const isUndoOrSave = (ev: KeyEventLike) =>
  (ev.metaKey || ev.ctrlKey) && !ev.altKey && ['z', 'y', 's'].includes(ev.key.toLowerCase());

export type ModalKeyAction = 'escape' | 'pass' | 'block';

/** What the top dialog does with a keystroke; `inside` = the focus is in the dialog. */
export function modalKeyAction(
  ev: KeyEventLike & { isComposing?: boolean },
  inside: boolean,
  editsDocument: boolean
): ModalKeyAction {
  if (ev.key === 'Escape' && !ev.isComposing && !(inside && controlOwnsKey(ev))) return 'escape';
  if (inside || (editsDocument && isUndoOrSave(ev))) return 'pass';
  return 'block';
}

/** True when a dialog is open and this key is not one it leaves to the app. */
export function modalBlocksShortcut(ev: KeyEventLike): boolean {
  const top = openDialogs.at(-1);
  return top !== undefined && !(top.options().editsDocument && isUndoOrSave(ev));
}

function focusInto(box: HTMLElement, last: boolean) {
  const stops = [...box.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex]')].filter(
    (el) => el.tabIndex >= 0 && !el.matches(':disabled')
  );
  stops.at(last ? -1 : 0)?.focus();
}

function onKeyDown(ev: KeyboardEvent) {
  if (escapeHeld && ev.key === 'Escape' && ev.repeat) {
    ev.stopImmediatePropagation();
    return;
  }
  escapeHeld = false;
  const top = openDialogs.at(-1);
  if (!top) return;
  const { onEscape, editsDocument = false } = top.options();
  const action = modalKeyAction(ev, top.box.contains(ev.target as Node | null), editsDocument);
  if (action === 'pass') return;
  ev.stopImmediatePropagation();
  if (action === 'escape') {
    ev.preventDefault();
    escapeHeld = true;
    if (!ev.repeat) onEscape();
    return;
  }
  if (ev.key === 'Tab') {
    ev.preventDefault();
    focusInto(top.box, ev.shiftKey);
  } else if (!ev.metaKey && !ev.ctrlKey) {
    // not for ⌘ keys: the application menu (copy, quit) gets what the page leaves unhandled
    ev.preventDefault();
  }
}

/** Adds the listener described above; returns what removes it. */
export function installModalKeys(): () => void {
  window.addEventListener('keydown', onKeyDown, { capture: true });
  return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
}
