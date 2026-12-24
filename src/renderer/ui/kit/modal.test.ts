import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyTarget } from './keys';
import { installModalKeys, modalKeyAction, pushLayer } from './modal';

const target = (tagName: string, inNumberField = false): KeyTarget => ({
  tagName,
  getAttribute: () => null,
  hasAttribute: () => false,
  closest: (sel) => (inNumberField && sel === '.vn-num' ? target('DIV') : null),
});
const key = (k: string, over = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  target: target('BODY'),
  ...over,
});

describe('modalKeyAction', () => {
  it('Escape closes the dialog wherever the focus is, but not a field entry or a composition', () => {
    expect(modalKeyAction(key('Escape'), false, false)).toBe('escape');
    expect(modalKeyAction(key('Escape', { target: target('BUTTON') }), true, false)).toBe('escape');
    expect(modalKeyAction(key('Escape', { target: target('INPUT', true) }), true, false)).toBe('pass');
    expect(modalKeyAction(key('Escape', { target: target('INPUT'), isComposing: true }), true, false)).toBe('pass');
  });

  it('nothing else passes from outside the dialog', () => {
    for (const k of ['5', 'p', 'c', 'Delete', 'ArrowRight', ' ', 'Enter', 'Tab']) {
      expect(modalKeyAction(key(k), false, false), k).toBe('block');
      expect(modalKeyAction(key(k), true, false), k).toBe('pass');
    }
    for (const k of ['o', 'e']) expect(modalKeyAction(key(k, { metaKey: true }), false, true), k).toBe('block');
  });

  it('undo and save pass only when the dialog edits the document', () => {
    expect(modalKeyAction(key('z', { metaKey: true }), false, true)).toBe('pass');
    expect(modalKeyAction(key('Z', { metaKey: true, shiftKey: true }), false, true)).toBe('pass');
    expect(modalKeyAction(key('s', { metaKey: true }), false, true)).toBe('pass');
    for (const k of ['z', 's']) expect(modalKeyAction(key(k, { metaKey: true }), false, false), k).toBe('block');
    expect(modalKeyAction(key('z'), false, true)).toBe('block');
  });
});

describe('the stack of open dialogs and menus', () => {
  let press: (k: string, over?: object) => { stopped: boolean };
  let uninstall: () => void;
  const removers: (() => void)[] = [];
  const open = (layer: Parameters<typeof pushLayer>[0]): (() => void) => {
    const remove = pushLayer(layer);
    removers.push(remove);
    return remove;
  };
  const dialog = (onEscape: () => void) => ({
    box: { contains: () => false } as unknown as HTMLElement,
    options: () => ({ onEscape }),
  });

  beforeEach(() => {
    let listener!: (ev: unknown) => void;
    vi.stubGlobal('window', {
      addEventListener: (_type: string, l: typeof listener) => (listener = l),
      removeEventListener: () => {},
    });
    uninstall = installModalKeys();
    press = (k, over = {}) => {
      const ev = { ...key(k), repeat: false, isComposing: false, preventDefault: () => {}, stopped: false, ...over };
      listener({ ...ev, stopImmediatePropagation: () => (ev.stopped = true) });
      return ev;
    };
  });
  afterEach(() => {
    removers.splice(0).forEach((remove) => remove());
    press('a'); // forgets a held Escape
    uninstall();
    vi.unstubAllGlobals();
  });

  it('Escape closes the menu and goes no further; every other key is the app\'s', () => {
    const close = vi.fn();
    const remove = open({ close });
    expect(press('a').stopped).toBe(false);
    expect(press('Escape').stopped).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    remove();
    expect(press('Escape', { repeat: true }).stopped).toBe(true); // still held down
    expect(press('Escape').stopped).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('Escape reaches only the last one opened: a dialog over a menu, a menu over a dialog', () => {
    const closed: string[] = [];
    const removeMenu = open({ close: () => closed.push('menu') });
    const removeDialog = open(dialog(() => closed.push('dialog')));
    press('Escape');
    expect(closed).toEqual(['dialog']);
    removeDialog();
    press('Escape');
    expect(closed).toEqual(['dialog', 'menu']);
    removeMenu();

    open(dialog(() => closed.push('dialog 2')));
    const removeMenu2 = open({ close: () => closed.push('menu 2') });
    press('Escape');
    expect(closed.at(-1)).toBe('menu 2');
    expect(press('a').stopped).toBe(true); // the dialog under the menu still keeps the keys from the app
    removeMenu2();
    press('Escape');
    expect(closed.at(-1)).toBe('dialog 2');
  });

  it('a layer that closes out of order leaves the others in place', () => {
    const closed: string[] = [];
    const removeFirst = open({ close: () => closed.push('first') });
    open({ close: () => closed.push('second') });
    removeFirst();
    press('Escape');
    expect(closed).toEqual(['second']);
  });

  it('an Escape that ends an input-method composition closes no menu', () => {
    const close = vi.fn();
    open({ close });
    expect(press('Escape', { isComposing: true }).stopped).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });
});
