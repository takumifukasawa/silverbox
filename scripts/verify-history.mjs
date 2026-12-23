/**
 * History panel verify (docs/spec/features-next-3.md W3). "Pixels" are PNG
 * exports of the open photo, compared byte for byte after decoding.
 *
 *  1. The Inspector's History section starts closed; open, its rows are the
 *     undo stack (newest on top, coalesced runs as one row).
 *  2. Clicking a row gives the pixels, graph and stack that the same number
 *     of ⌘Z gives; the undone rows stay and clicking one returns there.
 *  3. A multi-step jump posts as many preview renders as a one-step jump and
 *     writes the look file once. The bottom row is the unedited state.
 *  4. A jump across photos opens the entry's photo, saves the other one's
 *     reverted state, and can return.
 */
import { execFileSync } from 'node:child_process';
import { linkSync, mkdtempSync, readFileSync, rmSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { ensureTestProjectEnv, lookPathFor, readLook, seedLibraryDir } from './lib/testProject.mjs';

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

const workDir = mkdtempSync(join(tmpdir(), 'silverbox-history-'));
const photo = (name) => {
  const dst = join(workDir, name);
  linkSync(ARW_PATH, dst);
  return dst;
};
const A = photo('history-a.ARW');
const B = photo('history-b.ARW');

const ownUserData = !process.env.SILVERBOX_USER_DATA;
const userDataDir = process.env.SILVERBOX_USER_DATA ?? seedLibraryDir(mkdtempSync(join(tmpdir(), 'silverbox-history-userdata-')));
const env = { ...process.env, SILVERBOX_USER_DATA: userDataDir };

const same = (a, b) => a.length === b.length && a.equals(b);
const devNode = (doc) => doc.graph.nodes.find((n) => n.id === 'dev');

/** Distinct contents the look file of `imagePath` takes while `run` and the autosave debounce go by. */
async function lookWrites(imagePath, run) {
  const path = lookPathFor(imagePath);
  const read = () => readFileSync(path, 'utf8');
  const seen = [read()];
  const watcher = watch(dirname(path), () => {
    try {
      const text = read();
      if (text !== seen.at(-1)) seen.push(text);
    } catch {
      // mid-rename
    }
  });
  try {
    await run();
    await new Promise((r) => setTimeout(r, 2_500));
  } finally {
    watcher.close();
  }
  return seen.length - 1;
}

const app = await electron.launch({ args: [projectRoot], env });
try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  const state = (fn) => page.evaluate(fn);
  const openPhoto = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p, { keepFolderContext: true });
    }, path);
    await page.waitForFunction(
      (p) => {
        const s = window.__storeForVerify?.getState();
        return s?.imagePath === p && s.imageStatus === 'ready';
      },
      path,
      { timeout: 120_000 }
    );
  };
  const setParam = (key, value) => page.evaluate(([k, v]) => window.__debug.updateNodeParam('dev', k, v), [key, value]);
  const setCrop = (crop) =>
    page.evaluate((c) => {
      const s = window.__storeForVerify.getState();
      s.setGeometry({ ...s.graph.nodes.find((n) => n.kind === 'input').geometry, crop: c }, null);
    }, crop);
  const graph = () => state(() => JSON.stringify(window.__debug.graphState()));
  const stack = () =>
    state(() => {
      const { undo, redo } = window.__storeForVerify.getState().undoStack;
      const row = (e) => ({ seq: e.seq, label: e.label });
      return { undo: undo.map(row), redo: redo.map(row) };
    });
  const stackShape = async () => {
    const s = await stack();
    return JSON.stringify([s.undo.map((e) => e.seq), s.redo.map((e) => e.seq)]);
  };
  const settled = () => page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 15_000 });
  let shot = 0;
  const pixels = async () => {
    const out = join(workDir, `shot-${shot++}.png`);
    await page.evaluate((p) => window.__storeForVerify.getState().exportImage(p, { maxDim: 600 }), out);
    return sharp(out).raw().toBuffer();
  };
  const rows = page.locator('[data-testid="history-item"]');
  const startRow = page.locator('[data-testid="history-start"]');
  const header = page.locator('.inspector-section-header', { hasText: 'History' });
  const rowLabels = () => rows.locator('.history-label').allTextContents();
  const currentLabel = () => page.locator('[data-testid="history-list"] [aria-current] .history-label').textContent();
  const jumpDone = (path) =>
    page.waitForFunction(
      (p) => {
        const s = window.__storeForVerify.getState();
        return !s.historyJumping && s.imagePath === p && s.imageStatus === 'ready';
      },
      path,
      { timeout: 120_000 }
    );
  /** Click the row of the entry `timeline` places from the oldest (undo side, then redo side). */
  const clickEntry = async (timeline, openAfter = A) => {
    const row = rows.nth((await rows.count()) - 1 - timeline);
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await jumpDone(openAfter);
  };
  const press = async (key, times) => {
    for (let i = 0; i < times; i++) {
      const before = await stackShape();
      await page.keyboard.press(key);
      await page.waitForFunction(
        (b) => {
          const { undo, redo } = window.__storeForVerify.getState().undoStack;
          return JSON.stringify([undo.map((e) => e.seq), redo.map((e) => e.seq)]) !== b;
        },
        before,
        { timeout: 120_000 }
      );
    }
  };
  /** Preview renders posted to the render worker while `run` goes by. */
  const renders = async (run) => {
    await page.waitForTimeout(1_000);
    await state(() => {
      window.__renderPosts = 0;
    });
    await run();
    await page.waitForTimeout(1_000);
    return state(() => window.__renderPosts);
  };

  await openPhoto(A);
  await page.evaluate(() => window.__debug.updateSettings({ autosaveSidecar: true }));
  await state(() => {
    const post = Worker.prototype.postMessage;
    window.__renderPosts = 0;
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.type === 'render') window.__renderPosts++;
      return post.call(this, message, ...rest);
    };
  });
  const uneditedPixels = await pixels();
  const base = (await stack()).undo.length;

  // === 1. The list is the stack ===
  console.log('verify-history (the list):');
  await setParam('basic.ev', 0.7);
  await setParam('basic.contrast', 15);
  await setParam('basic.contrast', 30);
  await setCrop({ x: 0.1, y: 0.1, w: 0.6, h: 0.6 });
  await page.evaluate(() => window.__storeForVerify.getState().saveSnapshot('Warm'));
  await setParam('basic.ev', -0.5);
  await page.evaluate(() => window.__storeForVerify.getState().applySnapshot(0));
  check('History starts closed', (await header.getAttribute('aria-expanded')) === 'false' && (await rows.count()) === 0, await rows.count());
  await header.scrollIntoViewIfNeeded();
  await header.click();
  const full = await stack();
  check('five edits make five entries (the contrast run is one)', full.undo.length - base === 5, full.undo);
  check('one row per entry', (await rows.count()) === full.undo.length, await rows.count());
  check(
    'rows are the stack, newest on top',
    JSON.stringify(await rowLabels()) === JSON.stringify(full.undo.map((e) => e.label).reverse()),
    await rowLabels()
  );
  check('the snapshot apply has its own row', (await rowLabels())[0] === 'Apply snapshot "Warm"', await rowLabels());
  check('the newest row is current', (await currentLabel()) === full.undo.at(-1).label, await currentLabel());

  // === 2. A click equals the same number of undos ===
  console.log('verify-history (jump vs undo):');
  const newestPixels = await pixels();
  const newestGraph = await graph();
  await press('Meta+z', 3);
  const byUndo = { pixels: await pixels(), graph: await graph(), stack: await stackShape(), mean: await state(() => window.__debug.readbackMean()) };
  check('the three undos changed the pixels', !same(byUndo.pixels, newestPixels), null);
  check('⌘Z moves the current row and keeps all rows', (await rows.count()) === full.undo.length && (await currentLabel()) === full.undo.at(-4).label, await currentLabel());
  await press('Meta+Shift+z', 3);
  await settled();
  await clickEntry(full.undo.length - 4);
  check('click: same graph as three undos', (await graph()) === byUndo.graph, null);
  check('click: same stack as three undos', (await stackShape()) === byUndo.stack, await stack());
  check('click: same pixels as three undos', same(await pixels(), byUndo.pixels), null);
  await page.waitForTimeout(500);
  const mean = await state(() => window.__debug.readbackMean());
  check('click: same preview as three undos', JSON.stringify(mean) === JSON.stringify(byUndo.mean), { mean, undo: byUndo.mean });
  check('the undone rows are marked', (await page.locator('[data-testid="history-item"][data-state="undone"]').count()) === 3, null);
  await clickEntry(full.undo.length - 1);
  check('clicking an undone row returns: graph', (await graph()) === newestGraph, null);
  check('clicking an undone row returns: pixels', same(await pixels(), newestPixels), null);
  check('nothing left on the redo side', (await stack()).redo.length === 0, await stack());

  // === 3. One render, one save ===
  console.log('verify-history (one render, one autosave):');
  await settled();
  const n = full.undo.length;
  const oneStep = await renders(() => clickEntry(n - 2));
  await clickEntry(n - 1);
  await settled();
  let fourSteps = 0;
  const writes = await lookWrites(A, async () => {
    fourSteps = await renders(() => clickEntry(n - 5));
  });
  console.log(`  (preview renders: ${oneStep} for one step, ${fourSteps} for four; look writes: ${writes})`);
  check('a one-step jump renders', oneStep >= 1, oneStep);
  check('a four-step jump renders no more often than a one-step jump', fourSteps === oneStep, { oneStep, fourSteps });
  check('a four-step jump writes the look file once', writes === 1, writes);
  check('the written look is the final state', devNode(readLook(A)).develop.basic.contrast === 0 && devNode(readLook(A)).develop.basic.ev === 0.7, devNode(readLook(A)).develop.basic);
  await startRow.scrollIntoViewIfNeeded();
  await startRow.click();
  await jumpDone(A);
  check('the bottom row is the unedited state', same(await pixels(), uneditedPixels), await stack());
  await clickEntry(n - 1);
  check('and the newest row brings everything back', same(await pixels(), newestPixels), null);

  // === 4. Across photos ===
  console.log('verify-history (across photos):');
  await settled();
  // the position the cross-photo jump below lands on, reached by ⌘Z first
  await press('Meta+z', 3);
  const crossPixels = await pixels();
  await press('Meta+Shift+z', 3);
  await settled();
  await openPhoto(B);
  await setParam('basic.ev', 1.2);
  const bPixels = await pixels();
  await settled();
  const withB = await stack();
  check('the timeline stays one list', (await rows.count()) === withB.undo.length && withB.undo.length === n + 1, withB.undo);
  check("the other photo's rows name it", (await rows.last().locator('.history-subject').textContent()) === 'history-a.ARW', null);
  await clickEntry(n - 4, A);
  check('a jump to an entry of another photo opens it', (await graph()) !== newestGraph, null);
  check('and lands on the same pixels as the undos would', same(await pixels(), crossPixels), null);
  await settled();
  check("the passed photo's revert is on disk", devNode(readLook(B)).develop.basic.ev === 0, devNode(readLook(B)).develop.basic);
  await clickEntry(n, B);
  check('and the jump back returns to the edited photo', same(await pixels(), bPixels), null);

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
