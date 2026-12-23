#!/usr/bin/env node
/**
 * i18n check (docs/spec/i18n.md L5; the rule is in scripts/lib/i18nCheck.mjs): no Japanese text in
 * the UI's code outside the dictionaries (src/renderer/i18n/, src/main/texts.ts). Registered as a
 * fast check in .harness/checks.sh.
 */
import { fileURLToPath } from 'node:url';
import { checkFiles, listFiles } from './lib/i18nCheck.mjs';

/**
 * Files not translated yet, with the number of Japanese texts in each. Lower the number as texts
 * move to the dictionaries and remove the line at 0; never raise one or add a file. The empty
 * lines keep the changes of two branches apart in a merge: leave them.
 */
export const NOT_TRANSLATED_YET = {
  'src/renderer/store/appStore.ts': 22,

  'src/renderer/ui/InspectorPanel.tsx': 26,

  'src/renderer/ui/NodeEditorPanel.tsx': 1,
};

const root = fileURLToPath(new URL('..', import.meta.url));
const failures = checkFiles(root, listFiles(root), NOT_TRANSLATED_YET);
if (failures.length > 0) {
  console.log(`check-i18n: ${failures.length} problem(s)\n`);
  for (const f of failures) console.log(`FAIL ${f}\n`);
  process.exit(1);
}
console.log('check-i18n: pass');
