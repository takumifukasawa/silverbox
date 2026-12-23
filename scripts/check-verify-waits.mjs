/**
 * `page.waitForFunction(fn, { timeout })` is a mistake that nothing reports: the second argument
 * is the value handed to `fn`, so the timeout is ignored and Playwright's own 30s applies. The
 * options are the THIRD argument: `waitForFunction(fn, null, { timeout })`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));

const OPTIONS = new Set(['timeout', 'polling']);
let failures = 0;
for (const file of readdirSync(`${root}scripts`, { recursive: true }).filter((f) => f.endsWith('.mjs'))) {
  const text = readFileSync(`${root}scripts/${file}`, 'utf8');
  if (!text.includes('waitForFunction')) continue;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'waitForFunction' && node.arguments.length === 2) {
      const [fn, second] = node.arguments;
      const looksLikeOptions = ts.isObjectLiteralExpression(second) && second.properties.length > 0 && second.properties.every((p) => OPTIONS.has(p.name?.text));
      if (looksLikeOptions && !fn.parameters?.length) {
        failures++;
        console.log(`FAIL scripts/${file}:${source.getLineAndCharacterOfPosition(second.getStart()).line + 1}: these options are ignored; write waitForFunction(fn, null, { ... })`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
console.log(failures === 0 ? 'check-verify-waits: pass' : `check-verify-waits: ${failures} problem(s)`);
process.exit(failures === 0 ? 0 : 1);
