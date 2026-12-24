import { describe, expect, it } from 'vitest';
import type { KeyTarget } from './keys';
import { modalKeyAction } from './modal';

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
