import { describe, expect, it } from 'vitest';
import { controlOwnsKey, type KeyEventLike, type KeyTarget } from './keys';

type Fake = KeyTarget & { attrs: Record<string, string>; parents: Record<string, Fake | null> };

function el(tagName: string, attrs: Record<string, string> = {}, parents: Record<string, Fake | null> = {}): Fake {
  const self: Fake = {
    tagName,
    type: attrs.type,
    attrs,
    parents,
    getAttribute: (n) => attrs[n] ?? null,
    hasAttribute: (n) => n in attrs,
    closest: (sel) => parents[sel] ?? null,
  };
  return self;
}

/** vernia-ui's NumberField: the focusable box inside `.vn-num`, and its typing input. */
const numRoot = (dragging = false) => el('DIV', dragging ? { 'data-dragging': 'true' } : {});
const numBox = (dragging = false) => el('DIV', { role: 'spinbutton' }, { '.vn-num': numRoot(dragging) });
const numTyping = () => el('INPUT', { type: '' }, { '.vn-num': numRoot() });
const vnCheckbox = () => el('BUTTON', { role: 'checkbox' });
const vnSwitch = () => el('BUTTON', { role: 'switch' });

function key(target: KeyTarget | null, k: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
  const code = /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : /^\d$/.test(k) ? `Digit${k}` : k === '=' ? 'Equal' : k;
  return { key: k, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target, ...mods };
}

/** The app's unmodified single-key shortcuts (App.tsx, CanvasView.tsx). */
const APP_LETTERS = ['\\', 'g', 'y', 'c', 'o', 'p', 'x', 'u', 'm', '0', '1', '2', '3', '4', '5', '[', ']'];

describe('controlOwnsKey: NumberField', () => {
  it('owns the keys the focused field uses', () => {
    for (const k of ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Enter', 'q', 'Q']) {
      expect(controlOwnsKey(key(numBox(), k)), k).toBe(true);
    }
    expect(controlOwnsKey(key(numBox(), '=', { metaKey: true }))).toBe(true);
  });

  it('owns Escape only while a drag is in progress', () => {
    expect(controlOwnsKey(key(numBox(true), 'Escape'))).toBe(true);
    expect(controlOwnsKey(key(numBox(false), 'Escape'))).toBe(false);
  });

  it('lets the app keys it does not use through (after a drag the field keeps focus)', () => {
    for (const k of [...APP_LETTERS, 'ArrowLeft', 'ArrowRight', ' ']) {
      expect(controlOwnsKey(key(numBox(), k)), k).toBe(false);
    }
  });

  it('owns Backspace / Delete (the field resets): the app must not also remove a spot, mask or photo', () => {
    expect(controlOwnsKey(key(numBox(), 'Backspace'))).toBe(true);
    expect(controlOwnsKey(key(numBox(), 'Delete'))).toBe(true);
  });

  it('never claims the modified app shortcuts (undo, open, save, export, copy / paste settings)', () => {
    for (const [k, mods] of [
      ['z', { metaKey: true }],
      ['z', { metaKey: true, shiftKey: true }],
      ['y', { ctrlKey: true }],
      ['o', { metaKey: true }],
      ['s', { metaKey: true }],
      ['e', { metaKey: true }],
      ['c', { metaKey: true, shiftKey: true }],
      ['v', { metaKey: true, shiftKey: true }],
      ['r', { metaKey: true, shiftKey: true }],
    ] as const) {
      expect(controlOwnsKey(key(numBox(), k, mods)), `${k} ${JSON.stringify(mods)}`).toBe(false);
      expect(controlOwnsKey(key(vnCheckbox(), k, mods)), `${k} on a checkbox`).toBe(false);
    }
  });

  it('owns every unmodified key while typing, and none of the command shortcuts', () => {
    for (const k of [...APP_LETTERS, 'Escape', 'Enter', 'ArrowLeft', 'Backspace', ' ']) {
      expect(controlOwnsKey(key(numTyping(), k)), k).toBe(true);
    }
    expect(controlOwnsKey(key(numTyping(), 'z', { metaKey: true }))).toBe(false);
  });
});

describe('controlOwnsKey: toggles', () => {
  it('owns T Y 1 P / F N 0 M, Space and Enter on a vernia-ui checkbox or switch', () => {
    for (const k of ['t', 'y', '1', 'p', 'f', 'n', '0', 'm', ' ', 'Enter']) {
      expect(controlOwnsKey(key(vnCheckbox(), k)), k).toBe(true);
      expect(controlOwnsKey(key(vnSwitch(), k)), k).toBe(true);
    }
  });

  it('lets the other app keys through', () => {
    for (const k of ['\\', 'g', 'c', 'o', 'x', 'u', '2', '5', 'ArrowLeft', 'Escape', '[']) {
      expect(controlOwnsKey(key(vnCheckbox(), k)), k).toBe(false);
    }
  });

  it('a letter with Alt is not a toggle key', () => {
    expect(controlOwnsKey(key(vnCheckbox(), 'm', { altKey: true }))).toBe(false);
  });
});

describe('controlOwnsKey: native controls (as before the kit)', () => {
  it('a range input owns the arrows and the paging keys', () => {
    const range = el('INPUT', { type: 'range' });
    for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
      expect(controlOwnsKey(key(range, k)), k).toBe(true);
    }
    expect(controlOwnsKey(key(range, 'm'))).toBe(false);
  });

  it('a select owns the arrows, Space and Enter; any input owns ← →', () => {
    const select = el('SELECT');
    for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowDown', ' ', 'Enter']) expect(controlOwnsKey(key(select, k)), k).toBe(true);
    expect(controlOwnsKey(key(select, '1'))).toBe(false);
    const checkbox = el('INPUT', { type: 'checkbox' });
    expect(controlOwnsKey(key(checkbox, 'ArrowRight'))).toBe(true);
    expect(controlOwnsKey(key(checkbox, ' '))).toBe(true);
    expect(controlOwnsKey(key(checkbox, 'p'))).toBe(false);
  });

  it('a button owns Space and Enter only', () => {
    const button = el('BUTTON');
    expect(controlOwnsKey(key(button, ' '))).toBe(true);
    expect(controlOwnsKey(key(button, 'Enter'))).toBe(true);
    expect(controlOwnsKey(key(button, 'c'))).toBe(false);
    expect(controlOwnsKey(key(button, 'ArrowRight'))).toBe(false);
  });

  it('the canvas and the page own nothing', () => {
    expect(controlOwnsKey(key(el('DIV'), 'ArrowRight'))).toBe(false);
    expect(controlOwnsKey(key(el('BODY'), ' '))).toBe(false);
    expect(controlOwnsKey(key(null, 'm'))).toBe(false);
  });
});

describe('controlOwnsKey: inside a dialog', () => {
  const dialog = el('DIV', { role: 'dialog' });
  const inDialog = (dragging = false) =>
    el('DIV', { role: 'spinbutton' }, { '.vn-num': numRoot(dragging), '[role="dialog"]': dialog });

  it('a number field keeps every unmodified key from the photo behind, except Escape', () => {
    for (const k of [...APP_LETTERS, 'ArrowLeft', 'ArrowRight', ' ', 'Backspace']) {
      expect(controlOwnsKey(key(inDialog(), k)), k).toBe(true);
    }
    expect(controlOwnsKey(key(inDialog(), 'Escape'))).toBe(false);
    expect(controlOwnsKey(key(inDialog(true), 'Escape'))).toBe(true);
    expect(controlOwnsKey(key(inDialog(), 's', { metaKey: true }))).toBe(false);
  });

  it('any other control does too; outside a dialog the arrows still step the filmstrip', () => {
    const radio = el('BUTTON', { role: 'radio' }, { '[role="dialog"]': dialog });
    const button = el('BUTTON', {}, { '[role="dialog"]': dialog });
    for (const target of [radio, button]) {
      for (const k of [...APP_LETTERS, 'f', 'ArrowLeft', 'ArrowRight', 'Delete']) {
        expect(controlOwnsKey(key(target, k)), k).toBe(true);
      }
      expect(controlOwnsKey(key(target, 'Escape'))).toBe(false);
      expect(controlOwnsKey(key(target, 'z', { metaKey: true }))).toBe(false);
    }
    expect(controlOwnsKey(key(el('BUTTON', { role: 'radio' }), 'ArrowRight'))).toBe(false);
  });
});
