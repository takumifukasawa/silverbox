/**
 * Snapshots verify, the toolbar menu (docs/spec/features-next-3.md W2b). The
 * store and file format are verify-snapshots.mjs's; here every action goes
 * through the UI.
 *
 *  1. Save (button and Enter, duplicate names allowed), apply (one undo
 *     entry), editing afterwards leaves the menu intact.
 *  2. Rename and delete act on the SELECTED entry; delete asks first, and
 *     Cancel / Escape keep it.
 *  3. A refusal of the store (the 32-snapshot limit) is shown in the menu.
 */
import { execFileSync } from 'node:child_process';
import { linkSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, readLook, seedLibraryDir } from './lib/testProject.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
ensureTestProjectEnv();

if (process.env.SILVERBOX_SKIP_BUILD !== '1') {
  console.log('building…');
  execFileSync('npx', ['electron-vite', 'build'], { cwd: projectRoot, stdio: 'inherit' });
}

let failures = 0;
const check = (name, cond, actual) => {
  if (cond) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}  (actual: ${JSON.stringify(actual)})`);
  }
};

async function waitFor(fn, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await fn()) return true;
    } catch {
      // the file may be mid-write — keep polling
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

const workDir = mkdtempSync(join(tmpdir(), 'silverbox-snapshots-ui-'));
const A = join(workDir, 'a.ARW');
linkSync(ARW_PATH, A);

const ownUserData = !process.env.SILVERBOX_USER_DATA;
const userDataDir = process.env.SILVERBOX_USER_DATA ?? seedLibraryDir(mkdtempSync(join(tmpdir(), 'silverbox-snapshots-ui-userdata-')));
const env = { ...process.env, SILVERBOX_USER_DATA: userDataDir };

const app = await electron.launch({ args: [projectRoot], env });
try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });
  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, A);
  await page.waitForFunction((p) => {
    const s = window.__storeForVerify?.getState();
    return s?.imagePath === p && s.imageStatus === 'ready';
  }, A, { timeout: 120_000 });
  await page.evaluate(() => window.__debug.updateSettings({ autosaveSidecar: true }));

  const id = (testId) => page.getByTestId(testId);
  const rows = id('snapshot-row');
  const rowTexts = async () => (await rows.allTextContents()).map((t) => t.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d\s*/, ''));
  const names = () => (readLook(A).snapshots ?? []).map((s) => s.name);
  const state = (fn) => page.evaluate(`(${fn})(window.__storeForVerify.getState())`);
  const contrast = () => page.evaluate(() => window.__debug.graphState().nodes.find((n) => n.id === 'dev').develop.basic.contrast);
  const setContrast = (v) => page.evaluate((x) => window.__debug.updateNodeParam('dev', 'basic.contrast', x), v);

  console.log('verify-snapshots-ui (save and apply):');
  await setContrast(30);
  await id('snapshots-button').click();
  check('the menu opens and says there is nothing yet', (await id('snapshots-menu').textContent()).includes('No snapshots'), null);
  check('save needs a name', await id('snapshot-save').isDisabled(), null);
  check('apply, rename and delete need a selection', (await id('snapshot-apply').isDisabled()) && (await id('snapshot-rename').isDisabled()) && (await id('snapshot-delete').isDisabled()), null);
  await id('snapshot-name').fill('Look');
  await id('snapshot-save').click();
  check('the saved snapshot is listed', await waitFor(async () => (await rowTexts()).join() === 'Look'), await rowTexts());
  check('and the name field is empty again', (await id('snapshot-name').inputValue()) === '', null);
  await setContrast(50);
  await id('snapshot-name').pressSequentially('Look');
  await id('snapshot-name').press('Enter');
  check('Enter saves too, a duplicate name included', await waitFor(async () => (await rowTexts()).join() === 'Look,Look'), await rowTexts());

  await setContrast(-10);
  await rows.nth(0).click();
  const depth = await state('(s) => s.undoStack.undo.length');
  await id('snapshot-apply').click();
  check('apply restores the selected snapshot', await waitFor(async () => (await contrast()) === 30), await contrast());
  check('as one undo entry with its name', (await state('(s) => s.undoStack.undo.length')) === depth + 1 && (await state('(s) => s.undoStack.undo.at(-1).label')) === 'Apply snapshot "Look"', null);
  await setContrast(12);
  check('editing after an apply leaves the list and the selection', (await rowTexts()).join() === 'Look,Look' && (await rows.nth(0).getAttribute('aria-selected')) === 'true', await rowTexts());
  await rows.nth(1).click();
  await id('snapshot-apply').click();
  check('the second of the two same names applies its own graph', await waitFor(async () => (await contrast()) === 50), await contrast());

  console.log('verify-snapshots-ui (rename and delete):');
  await id('snapshot-rename').click();
  check('rename starts from the current name', (await id('snapshot-rename-name').inputValue()) === 'Look', null);
  await id('snapshot-rename-name').press('Escape');
  check('Escape closes the rename dialog and changes nothing', (await id('snapshot-rename-dialog').count()) === 0 && (await rowTexts()).join() === 'Look,Look', await rowTexts());
  await id('snapshot-rename').click();
  await id('snapshot-rename-name').fill('  ');
  check('an empty name cannot be confirmed', await id('snapshot-rename-confirm').isDisabled(), null);
  await id('snapshot-rename-name').fill('Punchy');
  await id('snapshot-rename-name').press('Enter');
  check('rename changes the selected entry only', await waitFor(async () => (await rowTexts()).join() === 'Look,Punchy'), await rowTexts());
  check('and keeps it selected', (await rows.nth(1).getAttribute('aria-selected')) === 'true', null);

  await id('snapshot-delete').click();
  check('delete asks first, naming the snapshot', (await id('snapshot-delete-dialog').textContent()).includes('Punchy') && (await rowTexts()).length === 2, null);
  await id('snapshot-delete-cancel').click();
  check('Cancel keeps it', (await id('snapshot-delete-dialog').count()) === 0 && (await rowTexts()).length === 2, await rowTexts());
  await id('snapshot-delete').click();
  await page.keyboard.press('Escape');
  check('so does Escape, and the menu stays', (await id('snapshot-delete-dialog').count()) === 0 && (await rows.count()) === 2, await rows.count());
  await id('snapshot-delete').click();
  await id('snapshot-delete-confirm').click();
  check('confirming deletes the selected one', await waitFor(async () => (await rowTexts()).join() === 'Look'), await rowTexts());
  check('nothing is selected afterwards', await id('snapshot-apply').isDisabled(), null);
  check('and the file follows', await waitFor(() => names().join() === 'Look'), names());

  console.log('verify-snapshots-ui (refusal):');
  await page.evaluate(() => {
    const s = window.__storeForVerify.getState();
    for (let i = 0; i < 31; i++) s.saveSnapshot(`n${i}`);
  });
  await id('snapshot-name').fill('One too many');
  await id('snapshot-save').click();
  const error = await id('snapshot-error').textContent();
  check('the limit is shown with the store reason', error.includes('32'), error);
  check('nothing was added and the typed name stays', (await rows.count()) === 32 && (await id('snapshot-name').inputValue()) === 'One too many', await rows.count());
  await rows.nth(31).click();
  await id('snapshot-delete').click();
  await id('snapshot-delete-confirm').click();
  check('the message goes away after the next successful action', await waitFor(async () => (await id('snapshot-error').count()) === 0), null);

  check('no page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
  rmSync(workDir, { recursive: true, force: true });
  if (ownUserData) rmSync(userDataDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
