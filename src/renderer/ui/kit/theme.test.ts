import { describe, expect, it } from 'vitest';
import { applySilverboxTheme, SILVERBOX_THEME } from './theme';

function target() {
  const props = new Map<string, string>();
  const classes = new Set<string>();
  return {
    props,
    classes,
    el: {
      style: { setProperty: (k: string, v: string) => void props.set(k, v) },
      classList: { add: (...c: string[]) => c.forEach((x) => classes.add(x)) },
    },
  };
}

const isNeutral = (hex: string) => hex.slice(1, 3) === hex.slice(3, 5) && hex.slice(3, 5) === hex.slice(5, 7);

describe('applySilverboxTheme', () => {
  it('marks the element as the vernia-ui theme root and writes the --vn-* variables', () => {
    const t = target();
    applySilverboxTheme(t.el);
    expect(t.classes.has('vn')).toBe(true);
    expect(t.props.get('--vn-panel')).toBe('#121212');
    expect(t.props.get('--vn-input')).toBe('#222222');
    expect(t.props.get('--vn-text')).toBe('#eeeeee');
    expect(t.props.get('--vn-font-size')).toBe('11px');
    expect(t.props.get('--vn-control-height')).toBe('18px');
    expect(t.props.get('--vn-font')).toMatch(/^'Geist'/);
  });

  it('keeps every grey and text step neutral (R = G = B) around the photo', () => {
    for (const v of Object.values(SILVERBOX_THEME.greys)) expect(isNeutral(v), v).toBe(true);
    for (const v of Object.values(SILVERBOX_THEME.text)) expect(isNeutral(v), v).toBe(true);
  });
});
