/**
 * The i18n check (docs/spec/i18n.md L5), used by scripts/check-i18n.mjs: no Japanese string
 * literal, template or JSX text in the UI's code outside the dictionaries. The file is parsed, so
 * comments and regular expressions do not count.
 *
 * `allowed` ({ file: count }) lists the files that are not translated yet. A count can only go
 * down: more than it fails, and so does less, until the entry says so.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/** The dictionaries: src/renderer/i18n/ and main's own texts. */
export const DICTIONARY = /^src\/(?:renderer\/i18n\/|main\/texts\.ts$)/;
const ROOTS = ['src/renderer', 'src/main', 'shared'];

/** Kana, kanji, and the full-width punctuation and forms that only Japanese text uses. */
const JAPANESE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff01-\uff9f]/;

/** Every Japanese text in one file: [{ line, text }], one entry per literal, template or JSX text. */
export function scanFile(path, code) {
  // parsing is the slow part; a text can also be written in escapes only ('\\u4fdd\\u5b58')
  if (!JAPANESE.test(code) && !/\\u/.test(code)) return [];
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, false, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const add = (node, text) => {
    const start = node.getStart(source) + Math.max(0, node.getText(source).search(JAPANESE));
    found.push({ line: source.getLineAndCharacterOfPosition(start).line + 1, text: text.trim().replace(/\s+/g, ' ') });
  };
  const visit = (node) => {
    if (ts.isTemplateExpression(node)) {
      const text = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join('…');
      if (JAPANESE.test(text)) add(node, text);
    } else if ((ts.isStringLiteralLike(node) || ts.isJsxText(node)) && JAPANESE.test(node.text)) add(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The files the check reads, relative to `root`, without the dictionaries and the tests. */
export function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(join(root, dir))) {
      const rel = `${dir}/${name}`;
      if (statSync(join(root, rel)).isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(name) && !/\.(?:test|testStubs)\.tsx?$/.test(name) && !name.endsWith('.d.ts') && !DICTIONARY.test(rel)) out.push(rel);
    }
  };
  for (const dir of ROOTS) if (statSync(join(root, dir), { throwIfNoEntry: false })) walk(dir);
  return out.sort();
}

/** Failure messages, each with what to do. */
export function checkFiles(root, files, allowed = {}) {
  const failures = [];
  for (const file of Object.keys(allowed)) {
    if (!files.includes(file)) failures.push(`${file}: listed in NOT_TRANSLATED_YET but not checked (moved or deleted?). Remove its line.`);
  }
  for (const file of files) {
    const found = scanFile(file, readFileSync(join(root, file), 'utf8'));
    const limit = allowed[file] ?? 0;
    if (found.length > limit) {
      failures.push(
        `${file}: ${found.length} Japanese text(s), ${limit} allowed. Put the text in the file's area under src/renderer/i18n/ ` +
          `(both \`en\` and \`ja\`) and show it with useText('<area>') in a component, or text('<area>') elsewhere ` +
          `(main: src/main/texts.ts). Do not raise the number.\n` +
          found.map((f) => `    ${file}:${f.line}  ${f.text.slice(0, 90)}`).join('\n')
      );
    } else if (found.length < limit) {
      failures.push(
        `${file}: ${found.length} Japanese text(s) left, ${limit} allowed. ` +
          (found.length === 0 ? 'Remove its line from' : `Lower its number to ${found.length} in`) +
          ' NOT_TRANSLATED_YET in scripts/check-i18n.mjs.'
      );
    }
  }
  return failures;
}
