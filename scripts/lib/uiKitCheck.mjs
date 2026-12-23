/**
 * The UI kit check (docs/spec/vernia-ui.md "共通" 1 and 2), used by scripts/check-ui-kit.mjs:
 *
 *  - elements: a raw <button> / <input> / <select> (or createElement of one) in a TSX file outside src/renderer/ui/kit/
 *  - imports:  `vernia-ui` imported outside src/renderer/ui/kit/ (TS or TSX)
 *  - colors:   a hex colour, rgb() or hsl() in CSS or TSX outside styles/tokens.css and
 *              ui/kit/theme.ts (comments do not count)
 *
 * EXCEPTIONS (scripts/check-ui-kit.mjs) are the only way past it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const KIT_DIR = 'src/renderer/ui/kit/';
export const COLOR_FILES = new Set(['src/renderer/styles/tokens.css', 'src/renderer/ui/kit/theme.ts']);
export const KINDS = ['elements', 'imports', 'colors'];

const ELEMENT_RE = /<(?:button|input|select)\b|\bcreateElement\(\s*['"`](?:button|input|select)['"`]/g;
const IMPORT_RE = /\bfrom\s+['"]vernia-ui(?:\/[\w./-]*)?['"]|\bimport\s*\(\s*['"]vernia-ui/g;
/**
 * A hex colour (also one put together in a template: `#${hex}`, `#ff${gg}`, but not the reference
 * `url(#${id})`), and rgb() / hsl() in any case. An hsl() that starts with a computed hue is a
 * computed colour (the HSL rows' bands), which docs/spec/vernia-ui.md allows.
 */
const COLOR_RE =
  /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|(?<!\()#[0-9a-f]{0,6}\$\{|\brgba?\(|\bhsla?\((?!\s*\$\{)/gi;

/** Comments blanked out (line breaks kept, so line numbers stay). `//` after a `:` is a URL. */
export function stripComments(text, kind) {
  const keepLines = (m) => m.replace(/[^\n]/g, ' ');
  let out = text.replace(/\/\*[\s\S]*?\*\//g, keepLines);
  if (kind !== 'css') out = out.replace(/(^|[^:\\])\/\/[^\n]*/g, (m, pre) => pre + ' '.repeat(m.length - pre.length));
  return out;
}

/** Every violation in one file: [{ kind, line, text }]. `exceptions` = entries for this file. */
export function scanFile(path, text, exceptions = []) {
  const ext = path.endsWith('.css') ? 'css' : path.endsWith('.tsx') ? 'tsx' : 'ts';
  const lines = stripComments(text, ext).split('\n');
  const rawLines = text.split('\n');
  const inKit = path.startsWith(KIT_DIR);
  const found = [];
  const push = (kind, i, re) => {
    const n = [...lines[i].matchAll(re)].length;
    for (let k = 0; k < n; k++) {
      const exempt = exceptions.some((e) => e.kind === kind && (!e.match || e.match.test(rawLines[i])));
      if (!exempt) found.push({ kind, line: i + 1, text: rawLines[i].trim() });
    }
  };
  for (let i = 0; i < lines.length; i++) {
    if (!inKit && ext === 'tsx') push('elements', i, ELEMENT_RE);
    if (!inKit && ext !== 'css') push('imports', i, IMPORT_RE);
    if (!COLOR_FILES.has(path) && ext !== 'ts') push('colors', i, COLOR_RE);
  }
  return found;
}

/** The renderer's source files the check reads, repo-relative with forward slashes. */
export function listFiles(root, dir = 'src/renderer') {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(join(root, d))) {
      const rel = `${d}/${name}`;
      if (statSync(join(root, rel)).isDirectory()) walk(rel);
      else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(rel);
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * Runs the check over `files` (paths relative to `root`). Returns { failures: string[], counts }:
 * each failure is one line that says what to do.
 */
export function checkFiles(root, files, { exceptions = [] } = {}) {
  const failures = [];
  const counts = {};
  for (const file of files) {
    const rel = relative(root, join(root, file)).split(sep).join('/');
    const text = readFileSync(join(root, rel), 'utf8');
    const found = scanFile(rel, text, exceptions.filter((e) => e.file === rel));
    const c = Object.fromEntries(KINDS.map((k) => [k, found.filter((f) => f.kind === k).length]));
    if (KINDS.some((k) => c[k] > 0)) counts[rel] = c;
    for (const kind of KINDS) {
      if (c[kind] > 0) {
        const shown = found.filter((f) => f.kind === kind).slice(0, 8);
        failures.push(
          `${rel}: ${c[kind]} ${kind} (allowed 0). ${FIX[kind]}\n` +
            shown.map((f) => `    ${rel}:${f.line}  ${f.text.slice(0, 110)}`).join('\n')
        );
      }
    }
  }
  return { failures, counts };
}

export const FIX = {
  elements:
    'Use the kit part instead (src/renderer/ui/kit: Button, IconButton, Checkbox, Switch, Segmented, TextField, NumberField, Select, ParamRow; docs/design/silverbox.md "部品"). A surface that is not a part (a handle on the photo, a curve point) goes in EXCEPTIONS with its reason.',
  imports:
    'Import from src/renderer/ui/kit, not vernia-ui: the kit is the one place that follows vernia-ui\'s props. Add a wrapper to the kit when it lacks one.',
  colors:
    'Use a theme variable (--vn-*, kit/theme.ts) or a --sb-* token (src/renderer/styles/tokens.css; docs/design/silverbox.md "silverbox だけの色"). Data colours and computed colours (histogram channels, colour ramps) go in EXCEPTIONS with their reason.',
};
