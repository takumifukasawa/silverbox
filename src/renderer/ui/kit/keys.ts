/**
 * Which keystrokes belong to the focused control and not to the app's window-level shortcuts
 * (App.tsx, CanvasView.tsx). One rule for every shortcut handler, so a key acts once (docs/spec/
 * vernia-ui.md "共通" 4). isTextEntry (textEntry.ts) still decides text entry on its own; this
 * covers the controls that hold focus without being text fields.
 *
 * The app's unmodified keys: \ G Y C O P X U M, 0-5, ← →, Space, Escape, Backspace / Delete,
 * [ ] (spot mode, CanvasView). Its modified ones (⌘O ⌘S ⌘E ⌘Z ⌘⇧Z ⌘Y ⌘⇧C ⌘⇧V ⌘⇧R) are never
 * claimed here, so undo and open work with a field focused.
 *
 * - NumberField (vernia-ui `.vn-num`), focused: ↑ ↓ PageUp PageDown Home End Enter Q, ⌘= (Ctrl+=
 *   off macOS), Escape while a drag is in progress, and Backspace / Delete (the field's reset to
 *   its default; they must not also remove a spot or a photo here, nor a graph node in React
 *   Flow, which the field's `nokey` wrapper keeps out). Everything else passes
 *   through: after a drag the field keeps focus, and single letters and digits must still work.
 * - NumberField while typing: every unmodified key (the text input; Escape and Enter close it).
 * - Checkbox / Switch (vernia-ui role checkbox / switch): T Y 1 P (on), F N 0 M (off), Space,
 *   Enter.
 * - Range input: arrows, PageUp / PageDown, Home / End. Select: arrows, Space, Enter. Any other
 *   input: ← → (as before the kit), and Space on a native checkbox or radio.
 * - A button, radio or tab: Space and Enter (activation).
 * - In a dialog (role=dialog, kit/Dialog.tsx) the photo behind must not change under a field: a
 *   NumberField keeps every unmodified key but Escape (which closes the dialog), and a Segmented
 *   item keeps the arrows, as the number input and the select they replaced did.
 */
import { checkboxKey, keyId } from 'vernia-ui';

/** The parts of a DOM element this rule reads (an Element in the app). */
export type KeyTarget = {
  tagName: string;
  type?: string;
  getAttribute(name: string): string | null;
  closest(selector: string): KeyTarget | null;
  hasAttribute(name: string): boolean;
};

export type KeyEventLike = {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | KeyTarget | null;
};

const NUMBER_FIELD_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Enter']);
const DESTRUCTIVE_KEYS = new Set(['Backspace', 'Delete']);
const RANGE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
const SELECT_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Enter']);
const DIALOG = '[role="dialog"]';
const ACTIVATION_KEYS = new Set([' ', 'Enter']);

const asTarget = (t: KeyEventLike['target']): KeyTarget | null => {
  const el = t as Partial<KeyTarget> | null;
  return el && typeof el.tagName === 'string' && typeof el.closest === 'function' ? (el as KeyTarget) : null;
};

/** True when the focused control uses this keystroke: the app's shortcut must not also run. */
export function controlOwnsKey(ev: KeyEventLike): boolean {
  const el = asTarget(ev.target);
  if (!el) return false;
  const command = ev.metaKey || ev.ctrlKey;
  const tag = el.tagName.toUpperCase();
  const role = el.getAttribute('role');

  const numberField = el.closest('.vn-num');
  if (numberField) {
    if (tag === 'INPUT') return !command; // typing: the text input owns the keyboard
    if (command) return !ev.altKey && keyId(ev) === '=';
    if (ev.key !== 'Escape' && el.closest(DIALOG)) return true;
    if (NUMBER_FIELD_KEYS.has(ev.key) || DESTRUCTIVE_KEYS.has(ev.key) || keyId(ev) === 'q') return true;
    return ev.key === 'Escape' && numberField.hasAttribute('data-dragging');
  }

  if (command || ev.altKey) return false;

  if (role === 'checkbox' || role === 'switch') {
    if (tag === 'INPUT') return ev.key === ' ';
    return ACTIVATION_KEYS.has(ev.key) || checkboxKey(ev) !== null;
  }
  if (tag === 'INPUT') {
    const type = (el.type ?? '').toLowerCase();
    if (type === 'range') return RANGE_KEYS.has(ev.key);
    if ((type === 'checkbox' || type === 'radio') && ev.key === ' ') return true;
    return ev.key === 'ArrowLeft' || ev.key === 'ArrowRight';
  }
  if (tag === 'SELECT') return SELECT_KEYS.has(ev.key);
  if (role === 'radio' && RANGE_KEYS.has(ev.key) && el.closest(DIALOG)) return true;
  if (tag === 'BUTTON' || role === 'button' || role === 'radio' || role === 'tab') return ACTIVATION_KEYS.has(ev.key);
  return false;
}
