import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkFiles, listFiles, scanFile } from './i18nCheck.mjs';

const texts = (code, path = 'src/renderer/ui/A.tsx') => scanFile(path, code).map((f) => f.text);

describe('scanFile', () => {
  it('finds literals, templates and JSX text, once each', () => {
    expect(texts("const a = '保存';")).toEqual(['保存']);
    expect(texts('const a = `保存`;')).toEqual(['保存']);
    expect(texts('const a = `「${name}」を${n}枚`;')).toEqual(['「…」を…枚']);
    expect(texts('const a = <b title="保存">\n  選択中の{n}枚\n</b>;')).toEqual(['保存', '選択中の', '枚']);
    expect(texts("const a = `x ${on ? '入' : 'off'}`;")).toEqual(['入']);
    expect(texts("const a = 'a（b）';")).toEqual(['a（b）']);
  });

  it('finds a text written in escapes only, and not other escapes', () => {
    expect(scanFile('src/renderer/ui/A.tsx', "// x\nconst a = '\\u4fdd\\u5b58';")).toEqual([{ line: 2, text: '保存' }]);
    expect(texts("const a = '\\u{4fdd}';")).toEqual(['保']);
    expect(texts("const a = '\\u00d7'; const b = /[\\u3000-\\u30ff]/;")).toEqual([]);
  });

  it('skips comments, regular expressions and other scripts', () => {
    expect(texts("// 保存\n/* 保存 */ const a = <b>{/* 保存 */}Save — ⌘S · 100×100 …</b>;")).toEqual([]);
    expect(texts('const a = /共通ルック/;')).toEqual([]);
  });

  it('gives the line of the Japanese, not of the element around it', () => {
    expect(scanFile('src/renderer/ui/A.tsx', 'const a = (\n  <b>\n    保存\n  </b>\n);')).toEqual([{ line: 3, text: '保存' }]);
  });
});

describe('checkFiles', () => {
  let root;
  afterEach(() => root && rmSync(root, { recursive: true, force: true }));
  const run = (files, allowed) => {
    root = mkdtempSync(join(tmpdir(), 'i18n-check-'));
    for (const [path, code] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), code);
    }
    return checkFiles(root, listFiles(root), allowed);
  };
  const A = 'src/renderer/ui/A.tsx';

  it('passes the dictionaries, tests and files outside the UI', () => {
    const code = "export const a = '保存';";
    expect(run({ 'src/renderer/i18n/toolbar.ts': code, 'src/main/texts.ts': code, 'src/renderer/ui/a.test.ts': code, 'scripts/x.ts': code })).toEqual([]);
  });

  it('fails on a new text and says where it goes', () => {
    const failures = run({ [A]: "export const a = '保存';", 'src/main/index.ts': "const t = '開く';", 'shared/ipc.ts': "const t = '開く';" });
    expect(failures).toHaveLength(3);
    expect(failures.join('\n')).toMatch(/A\.tsx: 1 Japanese text\(s\), 0 allowed[\s\S]*src\/renderer\/i18n\//);
  });

  it('the allowed number only goes down', () => {
    const two = { [A]: "export const a = ['保存', '開く'];" };
    expect(run(two, { [A]: 2 })).toEqual([]);
    expect(run(two, { [A]: 1 })[0]).toMatch(/2 Japanese text\(s\), 1 allowed/);
    expect(run(two, { [A]: 3 })[0]).toMatch(/Lower its number to 2/);
    expect(run({ [A]: 'export {};' }, { [A]: 1 })[0]).toMatch(/Remove its line/);
    expect(run({}, { [A]: 1 })[0]).toMatch(/moved or deleted/);
  });
});
