import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkFiles, listFiles, scanFile, stripComments } from './uiKitCheck.mjs';

let root;
function repo(files) {
  root = mkdtempSync(join(tmpdir(), 'ui-kit-check-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
afterEach(() => root && rmSync(root, { recursive: true, force: true }));

const CLEAN = {
  'src/renderer/ui/Panel.tsx': "import { Button } from './kit';\nexport const P = () => <Button>Save</Button>;\n",
  'src/renderer/ui/kit/Button.tsx': "import { Button as B } from 'vernia-ui/experimental';\nexport const Button = (p) => <button {...p} />;\n",
  'src/renderer/styles/tokens.css': ':root { --sb-pick: #6bcb77; --sb-edge: rgba(0, 0, 0, 0.6); }\n',
  'src/renderer/ui/kit/theme.ts': "export const T = { panel: '#121212' };\n",
  'src/renderer/styles/base.css': 'body { color: var(--vn-text); } /* was #d4d4d4 */\n',
};

describe('check-ui-kit', () => {
  it('passes the kit, the token files and comments', () => {
    const r = repo(CLEAN);
    expect(checkFiles(r, listFiles(r)).failures).toEqual([]);
  });

  it('fails on a raw <button> added outside the kit, and says what to use', () => {
    const r = repo({ ...CLEAN, 'src/renderer/ui/Panel.tsx': 'export const P = () => <button onClick={go}>Save</button>;\n' });
    const { failures } = checkFiles(r, listFiles(r));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/Panel\.tsx: 1 elements \(allowed 0\)/);
    expect(failures[0]).toMatch(/kit/);
  });

  it('fails on raw <input> / <select> and on a vernia-ui import outside the kit', () => {
    const r = repo({
      ...CLEAN,
      'src/renderer/ui/Form.tsx': "import { NumberField } from 'vernia-ui';\nexport const F = () => <><input /><select /></>;\n",
    });
    const { failures } = checkFiles(r, listFiles(r));
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatch(/^src\/renderer\/ui\/Form\.tsx: 2 elements \(allowed 0\)/);
    expect(failures[1]).toMatch(/^src\/renderer\/ui\/Form\.tsx: 1 imports \(allowed 0\)/);
  });

  it('fails on hex and rgb() colours outside tokens.css and theme.ts, in CSS and TSX', () => {
    const r = repo({
      ...CLEAN,
      'src/renderer/styles/toolbar.css': '.a { color: #fff; background: rgba(0, 0, 0, 0.5); }\n',
      'src/renderer/ui/Badge.tsx': "export const B = () => <span style={{ color: '#e06c75' }} />;\n",
    });
    const { failures } = checkFiles(r, listFiles(r));
    expect(failures.some((f) => f.startsWith('src/renderer/styles/toolbar.css: 2 colors'))).toBe(true);
    expect(failures.some((f) => f.startsWith('src/renderer/ui/Badge.tsx: 1 colors'))).toBe(true);
  });

  it('finds the other spellings of an element and of a colour, and leaves references and computed hues alone', () => {
    const kinds = (code) => scanFile('src/renderer/ui/A.tsx', code).map((f) => f.kind);
    expect(kinds("const b = React.createElement('button', null);")).toEqual(['elements']);
    expect(kinds("const d = document.createElement('div');")).toEqual([]);
    expect(kinds("const c = 'RGBA(0, 0, 0, 0.5)';")).toEqual(['colors']);
    expect(kinds("const c = 'hsl(20, 80%, 50%)';")).toEqual(['colors']);
    expect(kinds('const c = `#${hex}`;')).toEqual(['colors']);
    expect(kinds('const c = `#ff${gg}00`;')).toEqual(['colors']);
    expect(kinds('const m = `url(#${id})`;')).toEqual([]);
    expect(kinds('const c = `hsl(${hue}, 80%, 55%)`;')).toEqual([]);
  });

  it('skips the lines an exception names, only for its file and kind', () => {
    const r = repo({
      ...CLEAN,
      'src/renderer/ui/Curve.tsx': "export const C = () => <><input className=\"curve-point\" /><input /></>;\n",
    });
    const exceptions = [{ file: 'src/renderer/ui/Curve.tsx', kind: 'elements', match: /curve-point/, reason: 'a curve point' }];
    // both inputs sit on one line, so the line-level exception covers both
    expect(checkFiles(r, listFiles(r), { exceptions }).failures).toEqual([]);
  });

  it('blanks comments but not URLs', () => {
    const stripped = stripComments('a // <button>\nb /* #fff */ c', 'tsx');
    expect(stripped).not.toMatch(/button|#fff/);
    expect(stripped.split('\n')).toHaveLength(2);
    expect(stripped).toMatch(/^a +\nb +c$/);
    expect(stripComments("const u = 'https://x.y/';", 'tsx')).toBe("const u = 'https://x.y/';");
    expect(scanFile('src/renderer/ui/A.tsx', "const c = '#abcdef'; // #fff").map((f) => f.kind)).toEqual(['colors']);
  });
});
