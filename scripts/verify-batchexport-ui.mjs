/**
 * The export dialog for a filmstrip selection (docs/spec/features-next.md A), driven with real
 * clicks and keys. What the batch itself writes and restores is verify-batchexport's.
 *
 *  1. ⌘-clicked photos: the Export button's tip and the dialog say how many. While a dialog is
 *     open no shortcut acts on the photo or the graph (focus on <body>, on a filmstrip cell, in
 *     the dialog), Esc closes only the dialog and keeps the selection; the same keys act again
 *     after it. Settings behaves the same way, also for the brush size keys of the spot mode. An
 *     Escape that ends an input-method composition is not a shortcut.
 *  2. Unwritable folders: not started, each folder with its error and what to do.
 *  3. A run with one failing photo and one warning, TIFF, into a chosen folder: progress, photo
 *     name, no closing, no native dialog, no drop; then counts, reasons, and a normal dialog.
 *  4. Output by name; Esc during a run is a cancel that takes effect between photos.
 *  5. Unsaved edits: autosave OFF asks (Cancel / Save and export), autosave ON saves and starts;
 *     edits that cannot be saved are refused with the reason.
 *  6. A cancel before the run has begun: nothing is exported.
 *  7. The original photo that cannot be reopened is reported.
 *
 * SILVERBOX_SHOT_DIR=<dir> also writes a screenshot of each state there.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { ensureTestProjectEnv, seedLibraryDir } from './lib/testProject.mjs';
import { chooseSegment, readSegment } from './lib/ui.mjs';

process.env.SILVERBOX_TEST = '1';
// every batch write waits this long, so a run lasts long enough to be driven
process.env.SILVERBOX_TEST_BATCH_WRITE_DELAY_MS = '900';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const JPG_PATH = process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG';
ensureTestProjectEnv();
if (!process.env.SILVERBOX_USER_DATA) {
  process.env.SILVERBOX_USER_DATA = mkdtempSync(join(tmpdir(), 'silverbox-batchexport-ui-verify-'));
  seedLibraryDir(process.env.SILVERBOX_USER_DATA);
}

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

const work = mkdtempSync(join(tmpdir(), 'silverbox-batchexport-ui-'));
const photos = join(work, '写真');
mkdirSync(photos);
// small copies: the run's length comes from the write delay, not from decoding
const small = await sharp(JPG_PATH).resize({ width: 900 }).jpeg().toBuffer();
const photo = (name) => {
  const p = join(photos, name);
  writeFileSync(p, small);
  return p;
};
const A = photo('A.JPG');
const LONG = photo('2026年12月23日_夕方の海岸で撮影した家族写真_とても長いファイル名の確認用_その1_現像前の原本.JPG');
const EXT = photo('EXT_外部ノード付き.JPG');
const GONE = photo('GONE_削除された写真.JPG'); // deleted once it is on the playlist
const BAD = photo('LOOK_BROKEN.JPG'); // gets an unreadable look file
const ORIG = photo('ORIGINAL.JPG'); // deleted while its batch runs
const folder = (name) => {
  const p = join(work, name);
  mkdirSync(p);
  return p;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = await electron.launch({ args: [projectRoot], env: { ...process.env } });
const page = await app.firstWindow();
try {
  await page.waitForSelector('.app-layout', { timeout: 30_000 });
  await page.waitForFunction(() => window.__debug?.settingsState() != null && window.__storeForVerify != null, null, { timeout: 30_000 });

  const S = (fn, arg) => page.evaluate(fn, arg);
  const byId = (id) => page.locator(`[data-testid="${id}"]`);
  const dialog = byId('export-dialog');
  const title = () => dialog.locator('h3').textContent();
  const cell = (path) => page.locator(`[data-testid="filmstrip-cell"][data-path="${path}"]`);
  const shot = async (name) => {
    if (process.env.SILVERBOX_SHOT_DIR) await page.screenshot({ path: join(process.env.SILVERBOX_SHOT_DIR, `F4b-${name}.png`) });
  };
  const waitOpen = (path) =>
    page.waitForFunction(
      (p) => window.__storeForVerify.getState().imagePath === p && window.__debug.imageState().status === 'ready',
      path,
      { timeout: 60_000 }
    );
  const openCell = async (path) => {
    await cell(path).scrollIntoViewIfNeeded();
    await cell(path).click();
    await waitOpen(path);
  };
  /** A plain click on the first photo, ⌘-clicks on the others: a real selection. */
  const select = async (first, ...others) => {
    await openCell(first);
    for (const p of others) {
      await cell(p).scrollIntoViewIfNeeded();
      await cell(p).click({ modifiers: ['Meta'] });
    }
  };
  const blur = () => S(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const waitClean = () => page.waitForFunction(() => window.__debug.graphDirty() === false, null, { timeout: 15_000 });
  const devId = () => S(() => window.__debug.graphState().nodes.find((n) => n.kind === 'Develop')?.id);
  const setEv = async (ev) => S(([n, v]) => window.__debug.updateNodeParam(n, 'basic.ev', v), [await devId(), ev]);
  const lookPath = () => S(() => window.__debug.projectState().currentLookPath);
  const lookEv = (path) => JSON.parse(readFileSync(path, 'utf8')).graph.nodes.find((n) => n.develop)?.develop?.basic?.ev;
  const setAutosave = (on) => S((v) => window.__debug.updateSettings({ autosaveSidecar: v }), on);
  const batch = () => S(() => window.__storeForVerify.getState().batchExport);
  const selection = () => S(() => [...window.__storeForVerify.getState().filmstripSelection].sort());
  /** What the shortcuts would change. */
  const photoState = () =>
    S(() => {
      const s = window.__storeForVerify.getState();
      return JSON.stringify({
        imagePath: s.imagePath,
        selection: s.filmstripSelection,
        entries: s.folderEntries.map((e) => [e.path, e.rating, e.flag]),
        rating: s.sidecarRating,
        flag: s.sidecarFlag,
        graph: s.graph,
        undo: s.undoStack.undo.length,
        dirty: s.graphDirty,
        crop: s.cropMode,
        maskOverlay: s.maskOverlay,
        brush: s.spotBrushRadius,
        compare: s.compareMode,
        before: s.showBefore,
        gray: s.grayscaleView,
        view: document.querySelector('.react-flow__viewport')?.style.transform,
      });
    });
  const waitResult = () => byId('batch-export-results').waitFor({ timeout: 90_000 });
  const counts = () =>
    byId('batch-export-counts')
      .locator('[data-status]')
      .evaluateAll((els) => els.map((el) => el.textContent));
  const resultText = async (path) => (await page.locator(`[data-testid="batch-export-results"] [data-path="${path}"]`).innerText()).replace(/\s+/g, ' ');
  const closeResult = async () => {
    await byId('export-close-button').click();
    await dialog.waitFor({ state: 'detached' });
  };
  // Native dialogs: counted, and answered with `pick` (null = cancelled).
  await app.evaluate(({ dialog: native }) => {
    globalThis.__native = { calls: 0, pick: null };
    const answer = async () => {
      globalThis.__native.calls++;
      const { pick } = globalThis.__native;
      return pick === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [pick], filePath: pick };
    };
    native.showOpenDialog = answer;
    native.showSaveDialog = answer;
  });
  const pickNext = (path) => app.evaluate((_e, p) => void (globalThis.__native.pick = p), path);
  const nativeCalls = () => app.evaluate(() => globalThis.__native.calls);
  /** Sets the destination to `path` through the dialog's own picker. */
  const chooseFolder = async (path) => {
    await pickNext(path);
    if ((await readSegment(byId('batch-export-destination'))) === 'own') await chooseSegment(byId('batch-export-destination'), 'chosen');
    if ((await byId('batch-export-folder').textContent()) !== path) await byId('batch-export-choose-folder').click();
    await page.waitForFunction((p) => document.querySelector('[data-testid="batch-export-folder"]')?.textContent === p, path);
  };

  console.log('verify-batchexport-ui (fixtures):');
  await setAutosave(true);
  await S((d) => void window.__openFolderByPath(d), photos);
  await page.waitForFunction(() => window.__debug.imageState()?.status === 'ready', null, { timeout: 60_000 });
  await openCell(EXT);
  await S(() => window.__storeForVerify.getState().addOpNode('external'));
  const extId = await S(() => window.__debug.graphState().nodes.find((n) => n.kind === 'external')?.id);
  await S(([id, cmd]) => window.__debug.setExternalCommand(id, cmd), [extId, 'cp {in} {out}']);
  await waitClean();
  await openCell(LONG);
  await S(() => {
    const s = window.__storeForVerify.getState();
    s.renameOutput(s.graph.nodes.find((n) => n.kind === 'output').id, 'web', null);
  });
  await waitClean();
  await openCell(BAD);
  await setEv(0.2);
  await waitClean();
  const badLook = await lookPath();
  await openCell(A);
  await setEv(0.4);
  await waitClean();
  const lookA = await lookPath();

  // ---------------------------------------------------------------------
  console.log('verify-batchexport-ui (1. the selection, and the keyboard behind a dialog):');
  await blur();
  await page.keyboard.press('Meta+e');
  await dialog.waitFor();
  check('one photo: the dialog is the single export', (await title()) === 'Export', await title());
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  await select(A, LONG, EXT);
  const tip = await byId('export-button').getAttribute('title');
  check('the Export button tells the count', /\b3\b/.test(tip ?? ''), tip);
  const selected = await selection();
  // A state in which every key below would act: unsaved edits (⌘S), a selected mask node (M, O and
  // Delete), and among the selected photos one flagged (U) and one not (P).
  await setAutosave(false);
  await S(() => window.__debug.addLocalAdjustment());
  await S((p) => {
    const s = window.__storeForVerify.getState();
    return s.setFlag(s.lookPathForPhoto(p), 'pick');
  }, LONG);
  const longLook = await S((p) => window.__storeForVerify.getState().lookPathForPhoto(p), LONG);
  const longFlag = () => JSON.parse(readFileSync(longLook, 'utf8')).flag ?? null;
  const maskId = await S(() => window.__debug.graphState().nodes.find((n) => n.kind === 'mask').id);
  await page.locator(`.react-flow__node[data-id="${maskId}"]`).click();
  await blur();
  check(
    'the state is one where ⌘S, O and U would act',
    (await S(() => window.__debug.graphDirty())) && (await S(() => window.__storeForVerify.getState().selectedNodeId)) === maskId && longFlag() === 'pick',
    longFlag()
  );
  await page.keyboard.press('Meta+e');
  await dialog.waitFor();
  check('3 photos: "Export 3 photos"', (await title()) === 'Export 3 photos', await title());
  check('the sentence about output settings is there', /win over/.test(await byId('export-defaults-label').textContent()), null);
  await shot('1-before');

  const before = await photoState();
  const KEYS = ['5', '0', 'p', 'x', 'u', 'c', 'y', 'm', 'g', 'o', 'f', '\\', 'Delete', 'Backspace', 'ArrowRight', 'ArrowLeft', 'Meta+Shift+r', 'Meta+z', 'Meta+s', 'Meta+o'];
  const pressAll = async (keys) => {
    for (const k of keys) await page.keyboard.press(k);
    await sleep(300);
  };
  await pressAll(KEYS);
  check('focus on <body>: no shortcut acts', (await photoState()) === before, null);
  await cell(LONG).focus();
  await pressAll(['Enter', ' ', '5', 'Delete', 'ArrowRight']);
  check('focus on a filmstrip cell behind: neither a shortcut nor its own Enter / Space', (await photoState()) === before, null);
  await page.keyboard.press('Tab');
  check('Tab goes into the dialog', await dialog.evaluate((el) => el.contains(document.activeElement)), null);
  await byId('export-close-button').focus();
  await pressAll(KEYS);
  check('focus on a button in the dialog: no shortcut acts', (await photoState()) === before, null);
  check('⌘O opened no native dialog', (await nativeCalls()) === 0, await nativeCalls());
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  check('Esc closed only the dialog: the selection is kept', JSON.stringify(await selection()) === JSON.stringify(selected), await selection());

  await byId('settings-button').click();
  await byId('settings-dialog').waitFor();
  await blur();
  await pressAll(KEYS);
  check('settings dialog: no shortcut acts', (await photoState()) === before, null);
  await page.keyboard.press('Escape');
  await byId('settings-dialog').waitFor({ state: 'detached' });
  check('settings dialog: Esc keeps the selection', JSON.stringify(await selection()) === JSON.stringify(selected), await selection());
  await page.keyboard.press('g');
  check('without a dialog the same keys act again', (await photoState()) !== before, null);
  await page.keyboard.press('g');
  await page.keyboard.press('o');
  check('…O', await S(() => window.__storeForVerify.getState().maskOverlay), null);
  await page.keyboard.press('o');
  await page.keyboard.press('u');
  // the flag of a photo that is not open is written to its file, some time after the key
  for (let i = 0; i < 600 && longFlag() !== null; i++) await sleep(50);
  check('…U', longFlag() === null, longFlag());
  await page.keyboard.press('Meta+s');
  await waitClean().catch(() => {});
  check('…⌘S', !(await S(() => window.__debug.graphDirty())), null);

  await S(() => window.__storeForVerify.getState().setSpotMode(true));
  const brush = () => S(() => window.__storeForVerify.getState().spotBrushRadius);
  const brush0 = await brush();
  await byId('settings-button').click();
  await byId('settings-dialog').waitFor();
  await blur();
  await pressAll(['[', ']', ']', 'Meta+]']);
  await byId('settings-dialog').locator('button').first().focus();
  await pressAll([']', 'Meta+]']);
  check('spot mode behind a dialog: [ and ], with ⌘ too, leave the brush size', (await brush()) === brush0, [brush0, await brush()]);
  await page.keyboard.press('Escape');
  await byId('settings-dialog').waitFor({ state: 'detached' });
  await blur();
  await page.keyboard.press(']');
  check('without a dialog ] changes it', (await brush()) > brush0, [brush0, await brush()]);

  const escape = (isComposing) => S((c) => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: c, bubbles: true, cancelable: true })), isComposing);
  const escapeState = () => S(() => [window.__storeForVerify.getState().spotMode, window.__storeForVerify.getState().filmstripSelection.length]);
  await escape(true);
  check('Esc that ends a composition keeps the mode and the selection', JSON.stringify(await escapeState()) === '[true,2]', await escapeState());
  await escape(false);
  check('any other Esc ends both', JSON.stringify(await escapeState()) === '[false,0]', await escapeState());
  await setAutosave(true);
  await select(A, LONG, EXT);

  // ---------------------------------------------------------------------
  console.log('verify-batchexport-ui (2. unwritable folders):');
  await byId('export-button').click();
  await dialog.waitFor();
  const readonly = folder('書き込めないフォルダ');
  chmodSync(readonly, 0o555);
  await pickNext(null);
  await chooseSegment(byId('batch-export-destination'), 'chosen');
  check('one folder, none chosen: Export is off', await byId('export-run-button').isDisabled(), null);
  await chooseFolder(readonly);
  await byId('export-maxdim').fill('777'); // only in batches that do not start: never kept
  await byId('export-run-button').click();
  await byId('batch-export-problem').waitFor();
  let problem = await byId('batch-export-problem').innerText();
  check('the chosen folder, its error and what to do', problem.includes(readonly) && /EACCES/.test(problem) && /Choose another destination/.test(problem), problem);
  check('it did not start', (await batch()) === null && readdirSync(readonly).length === 0, null);
  check(
    'the message is visible in full',
    await byId('batch-export-problem').evaluate((el) => {
      const box = el.getBoundingClientRect();
      const frame = el.closest('[role="dialog"]').getBoundingClientRect();
      return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1 && el.scrollWidth <= el.clientWidth + 1;
    }),
    null
  );
  await shot('2-unwritable');
  chmodSync(readonly, 0o755);
  chmodSync(photos, 0o555);
  await chooseSegment(byId('batch-export-destination'), 'own');
  check('changing a choice drops the message', (await byId('batch-export-problem').count()) === 0, null);
  await byId('export-run-button').click();
  await byId('batch-export-problem').waitFor();
  problem = await byId('batch-export-problem').innerText();
  chmodSync(photos, 0o755);
  check("each photo's folder: the photo folder is named", problem.includes(photos), problem);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  // ---------------------------------------------------------------------
  console.log('verify-batchexport-ui (3. one failure, one warning, TIFF):');
  await select(A, LONG, EXT, GONE);
  unlinkSync(GONE);
  await byId('export-button').click();
  await dialog.waitFor();
  const out = folder('書き出し先');
  const formatShown = () => readSegment(byId('batch-export-format'));
  const storedExport = () => S(() => window.__debug.settingsState().export);
  check(
    'a batch that did not start keeps nothing: the dialog shows the stored defaults',
    (await byId('export-maxdim').inputValue()) === '' && (await formatShown()) === 'jpeg' && (await storedExport()).maxDim === null,
    [await byId('export-maxdim').inputValue(), await formatShown(), await storedExport()]
  );
  await chooseFolder(out);
  await chooseSegment(byId('batch-export-format'), 'tiff');
  check(
    'TIFF: the quality is off and says so',
    (await byId('export-quality').locator('[aria-disabled="true"], [data-disabled]').count()) > 0 && /not used for TIFF/.test(await dialog.innerText()),
    null
  );
  await byId('export-maxdim').fill('500');
  const entriesBefore = await S(() => window.__storeForVerify.getState().folderEntries.length);
  await byId('export-run-button').click();
  await page.waitForFunction((p) => document.querySelector('[data-testid="batch-export-current"]')?.title === p, LONG, { timeout: 60_000 });
  check('running: "Exporting 4 photos"', (await title()) === 'Exporting 4 photos', await title());
  check('progress in photos', (await byId('batch-export-progress').textContent()) === '1 of 4 photos done', await byId('batch-export-progress').textContent());
  check("the current photo's name", LONG.endsWith(await byId('batch-export-current').textContent()), null);
  check('the dialog says when a cancel takes effect', /after the photo in progress/.test(await byId('batch-export-cancel-note').textContent()), null);
  await shot('3-running');
  await page.mouse.click(5, 300);
  await blur();
  const callsBefore = await nativeCalls();
  await pressAll(['Meta+o', 'Meta+e', 'Meta+s', 'Enter', 'ArrowRight']);
  await page.mouse.click(...(await byId('open-button').evaluate((el) => { const b = el.getBoundingClientRect(); return [b.x + 5, b.y + 5]; })));
  check('the backdrop does not close it', (await dialog.count()) === 1 && (await batch()).cancelRequested === false, await batch());
  check('no native dialog opens while it runs', (await nativeCalls()) === callsBefore, await nativeCalls());
  await waitResult();
  check('the counts', JSON.stringify(await counts()) === JSON.stringify(['2 exported', '1 exported with warnings', '1 failed']), await counts());
  const gone = await resultText(GONE);
  const ext = await resultText(EXT);
  check('the failed photo with its reason', /failed/.test(gone) && /ENOENT: no such file/.test(gone) && !/remote method/.test(gone), gone);
  check('the warning in full', /External node\(s\) skipped — external commands never run in a batch export/.test(ext), ext);
  check('failures come first', (await byId('batch-export-results').locator('li').first().getAttribute('data-path')) === GONE, null);
  check('nothing is cut off', await byId('batch-export-results').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), null);
  const tiffs = readdirSync(out);
  const meta = await sharp(join(out, 'A.tif')).metadata();
  check('three 16-bit TIFFs with the long edge of the dialog', tiffs.length === 3 && meta.depth === 'ushort' && Math.max(meta.width, meta.height) === 500, { tiffs, meta: [meta.depth, meta.width] });
  await shot('4-result');
  await page.keyboard.press('5');
  await closeResult();
  check('the photo, the selection and the list are back', (await S(() => window.__storeForVerify.getState().imagePath)) === A && (await selection()).length === 3 && (await S(() => window.__storeForVerify.getState().folderEntries.length)) === entriesBefore, null);
  check('the result is gone from the store', (await batch()) === null, null);
  await byId('export-button').click();
  await dialog.waitFor();
  check('the dialog is ready for the next export, with the last folder', (await title()) === 'Export 4 photos' && (await byId('batch-export-folder').textContent()) === out, await title());
  check(
    'it starts from the values of the batch, the format too',
    (await byId('export-maxdim').inputValue()) === '500' && (await formatShown()) === 'tiff' && (await storedExport()).maxDim === 500 && (await storedExport()).format === 'tiff',
    [await byId('export-maxdim').inputValue(), await formatShown(), await storedExport()]
  );
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  // ---------------------------------------------------------------------
  console.log('verify-batchexport-ui (4. by name; Esc cancels between photos):');
  await select(LONG, A);
  await byId('export-button').click();
  await dialog.waitFor();
  await chooseSegment(byId('batch-export-output'), 'name');
  const name = byId('batch-export-output-name');
  check("the name starts as the open photo's output", (await name.inputValue()) === 'web', await name.inputValue());
  await name.fill('');
  check('no name: Export is off', await byId('export-run-button').isDisabled(), null);
  await name.fill('web');
  await page.keyboard.press('Delete');
  await byId('export-run-button').click();
  await waitResult();
  check('a photo without that output fails', JSON.stringify(await counts()) === JSON.stringify(['1 exported', '1 failed']) && /No output named "web"/.test(await resultText(A)), await resultText(A));
  await closeResult();

  await select(A, LONG, EXT);
  await byId('export-button').click();
  await dialog.waitFor();
  await chooseSegment(byId('batch-export-output'), 'first');
  const outCancel = folder('cancel');
  await chooseFolder(outCancel);
  await byId('export-run-button').click();
  await page.waitForFunction((p) => document.querySelector('[data-testid="batch-export-current"]')?.title === p, A, { timeout: 60_000 });
  await page.keyboard.press('Escape');
  check('Esc asks for a cancel; the dialog stays and says so', (await dialog.count()) === 1 && (await batch())?.cancelRequested === true && /written in full/.test(await byId('batch-export-cancel-note').textContent()), await batch());
  await shot('5-cancelling');
  await waitResult();
  check('cancelled: the photo in progress was written, the others were not', (await title()) === 'Export cancelled' && JSON.stringify(await counts()) === JSON.stringify(['1 exported', '2 not exported']) && readdirSync(outCancel).length === 1, [await counts(), readdirSync(outCancel)]);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  check('Esc on the result closes it and keeps the selection', (await batch()) === null && (await selection()).length === 2, await selection());

  // ---------------------------------------------------------------------
  console.log('verify-batchexport-ui (5. unsaved edits):');
  await setAutosave(false);
  await setEv(0.9);
  const outSave = folder('save');
  await byId('export-button').click();
  await dialog.waitFor();
  await chooseFolder(outSave);
  await byId('export-run-button').click();
  await byId('batch-export-confirm-save').waitFor();
  check('autosave OFF: asks, naming the photo', /A\.JPG has unsaved edits/.test(await byId('batch-export-confirm-save').innerText()), await byId('batch-export-confirm-save').innerText());
  await shot('6-unsaved');
  await byId('batch-export-save-cancel').click();
  check('Cancel: nothing saved, nothing exported', (await S(() => window.__debug.graphDirty())) && lookEv(lookA) === 0.4 && readdirSync(outSave).length === 0 && (await title()) === 'Export 3 photos', lookEv(lookA));
  await byId('export-run-button').click();
  await byId('batch-export-save-run').click();
  await waitResult();
  check('Save and export: the edit is in the look file, all photos exported', lookEv(lookA) === 0.9 && readdirSync(outSave).length === 3, [lookEv(lookA), readdirSync(outSave)]);
  await closeResult();

  await setAutosave(true);
  await byId('export-button').click();
  await dialog.waitFor();
  await setEv(1.1);
  await byId('export-run-button').click();
  await waitResult();
  check('autosave ON: no question, the edit is saved first', lookEv(lookA) === 1.1 && readdirSync(outSave).length === 6, [lookEv(lookA), readdirSync(outSave)]);
  await closeResult();

  writeFileSync(badLook, '{ this is not a look file');
  await select(BAD, A);
  await setEv(0.3);
  await byId('export-button').click();
  await dialog.waitFor();
  await byId('export-run-button').click();
  await byId('batch-export-problem').waitFor();
  problem = await byId('batch-export-problem').innerText();
  check('edits that cannot be saved: the reason and what to do', /look file could not be read/.test(problem) && /open another photo first/.test(problem) && readdirSync(outSave).length === 6, problem);
  await shot('7-cannot-save');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  // ---------------------------------------------------------------------
  console.log('verify-batchexport-ui (6. a cancel before the run has begun):');
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('export:checkWritable');
    ipcMain.handle('export:checkWritable', async (_ev, dirs) => {
      await new Promise((r) => setTimeout(r, 1200));
      return dirs.map((dir) => ({ dir, error: null }));
    });
  });
  await select(ORIG, A);
  await byId('export-button').click();
  await dialog.waitFor();
  const outEarly = folder('early');
  await chooseFolder(outEarly);
  await byId('export-run-button').click();
  await byId('batch-export-starting').waitFor();
  await page.keyboard.press('Escape');
  await waitResult();
  check('nothing was exported', JSON.stringify(await counts()) === JSON.stringify(['2 not exported']) && readdirSync(outEarly).length === 0, await counts());
  await closeResult();

  // ---------------------------------------------------------------------
  console.log('verify-batchexport-ui (7. the original photo cannot be reopened):');
  await byId('export-button').click();
  await dialog.waitFor();
  await byId('export-run-button').click();
  await page.waitForFunction((p) => document.querySelector('[data-testid="batch-export-current"]')?.title === p, A, { timeout: 60_000 });
  unlinkSync(ORIG);
  await waitResult();
  const restore = await byId('batch-export-restore-error').innerText();
  check('the result says so, and what to do', /could not be opened again/.test(restore) && restore.includes(ORIG) && /click a photo/.test(restore), restore);
  await shot('8-restore-error');
  await closeResult();
  await openCell(A);
  await byId('export-button').click();
  await dialog.waitFor();
  check(
    'another photo opens as usual, and the dialog is the plain one for it',
    (await S(() => window.__storeForVerify.getState().imagePath)) === A && lookEv(await lookPath()) === (await S(() => window.__debug.graphState().nodes.find((n) => n.kind === 'Develop')?.develop?.basic?.ev)) && (await batch()) === null && (await title()) === 'Export',
    [await S(() => window.__storeForVerify.getState().imagePath), await title()]
  );
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  if (process.env.SILVERBOX_SHOT_DIR) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(420, 480));
    await cell(LONG).click({ modifiers: ['Meta'], force: true }).catch(() => {});
    await S((p) => window.__debug.setFilmstripSelection([p]), LONG);
    await S(() => window.__storeForVerify.getState().setExportDialogOpen(true));
    await dialog.waitFor();
    await shot('9-narrow');
  }
} finally {
  await app.close();
}
check('the scratch folder has no leftover temp file', !readdirSync(photos).some((n) => n.includes('.silverbox-tmp-')) && existsSync(A), null);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
