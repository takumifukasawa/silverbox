/**
 * The vernia-ui theme of the renderer (docs/design/silverbox.md "テーマの値"): `<html>` carries
 * the class `vn` and the `--vn-*` variables, set once from main.tsx, so every vernia-ui part,
 * including one that portals to `<body>`, finds its theme.
 *
 * The greys and text colours are vernia-ui's lightness steps made neutral (R = G = B): a tinted
 * grey around a photo shifts how its colours read. Sizes, gaps and the accent are vernia-ui's
 * defaults, spelled out so this file is the one place to read them.
 */
import { applyTheme, createTheme, type Theme, type ThemeTarget } from 'vernia-ui';

/** Geist (bundled, styles/base.css @font-face) for Latin; Japanese falls back to the OS faces. */
export const FONT_STACK =
  "'Geist', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Segoe UI', sans-serif";

export const SILVERBOX_THEME: Theme = createTheme({
  font: { family: FONT_STACK, size: 11 },
  controlHeight: 18,
  padding: 8,
  radius: 3,
  gaps: { related: 6, control: 9, section: 18 },
  accent: '#fa934e',
  greys: {
    panel: '#121212',
    input: '#222222',
    inputHover: '#292929',
    control: '#313131',
    controlHover: '#3a3a3a',
    border: '#3f3f3f',
  },
  text: { primary: '#eeeeee', muted: '#b4b4b4', inert: '#7b7b7b' },
});

/** Makes `el` (`document.documentElement`) the vernia-ui theme root with silverbox's values. */
export function applySilverboxTheme(el: ThemeTarget): void {
  applyTheme(el, SILVERBOX_THEME);
}
