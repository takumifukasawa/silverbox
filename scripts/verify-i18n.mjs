/**
 * UI language verify (docs/spec/i18n.md):
 *  1. Settings › Language switches the whole UI at once, both ways, without a relaunch (L2), and
 *     changes no photo, selection, undo history or unsaved edit, nor a byte of the sidecar and the
 *     project (L4). A save made in Japanese writes what a save made in English writes.
 *  2. Every screen of scripts/lib/i18nScreens/: no Japanese in English, no English left in
 *     Japanese, and the labels it names (L3). To cover a new screen, add it there.
 *     Three of them also stay open while the language changes, and must then read like the same
 *     screen opened in Japanese (L2): a text fixed when its component mounts would stay English.
 *  3. The choice is in settings.json and survives a relaunch (L1); `system` is English here (L6).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { SCREENS } from './lib/i18nScreens/index.mjs';
import { ensureTestProjectEnv, lookPathFor, manifestPath, seedLibraryDir } from './lib/testProject.mjs';
import { chooseSegment, readSegment } from './lib/ui.mjs';

process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const JPG_PATH = process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG';
const projectDir = ensureTestProjectEnv();

// Own userData + library unless the pooled runner already assigned one: this script writes
// settings and presets.
const userDataDir = process.env.SILVERBOX_USER_DATA ?? mkdtempSync(join(tmpdir(), 'silverbox-i18n-verify-'));
if (!process.env.SILVERBOX_USER_DATA) {
  process.env.SILVERBOX_USER_DATA = userDataDir;
  seedLibraryDir(userDataDir);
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

const photoDir = mkdtempSync(join(tmpdir(), 'silverbox-i18n-photos-'));
const PHOTO_A = join(photoDir, 'a.JPG');
const PHOTO_B = join(photoDir, 'b.JPG');
for (const p of [PHOTO_A, PHOTO_B]) copyFileSync(JPG_PATH, p);
mkdirSync(join(projectDir, 'shared-looks'), { recursive: true });

const JAPANESE = /[\u3000-\u30ff\u3400-\u9fff\uff01-\uff9f]/;

/** Every file of the project with its content, to compare before and after. */
function projectFiles(dir = projectDir) {
  return readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? projectFiles(path) : [[path, readFileSync(path, 'utf8')]];
  });
}

async function launch() {
  const app = await electron.launch({ args: [projectRoot] });
  const page = await app.firstWindow();
  await page.waitForSelector('.app-layout', { timeout: 15_000 });
  await page.waitForFunction(() => !!window.__debug?.settingsState()?.libraryDir, null, { timeout: 15_000 });
  return { app, page, byId: (id) => page.locator(`[data-testid="${id}"]`) };
}

/** What the user sees or hears of a screen: visible texts, titles, accessible names, placeholders. */
const readTexts = (page, root) =>
  page.evaluate((selector) => {
    const out = new Set();
    const add = (s) => s && s.trim() && out.add(s.trim().replace(/\s+/g, ' '));
    for (const el of document.querySelectorAll(selector)) {
      for (const node of [el, ...el.querySelectorAll('*')]) {
        if (!node.checkVisibility() && node.tagName !== 'OPTION') continue;
        for (const name of ['title', 'aria-label', 'placeholder', 'alt', 'aria-valuetext']) add(node.getAttribute(name));
        for (const child of node.childNodes) if (child.nodeType === Node.TEXT_NODE) add(child.data);
      }
    }
    return [...out];
  }, root);

let { app, page, byId } = await launch();
try {
  const openAndWait = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });
  };
  const setLanguage = async (language) => {
    await page.evaluate((l) => window.__debug.updateSettings({ language: l }), language);
    await page.waitForFunction((l) => document.documentElement.lang === l, language, { timeout: 5_000 });
  };
  const documentState = () =>
    page.evaluate(() => {
      const s = window.__storeForVerify.getState();
      const { undo, redo } = s.undoStack;
      return JSON.stringify({
        image: s.imagePath,
        size: [s.image?.width, s.image?.height, s.image?.decodeMs],
        graph: s.graph,
        dirty: s.graphDirty,
        node: s.selectedNodeId,
        photos: s.filmstripSelection,
        undo: undo.map((e) => [e.seq, e.label]),
        redo: redo.map((e) => [e.seq, e.label]),
      });
    });
  /** The sidecar without the time it was saved at. */
  const savedLook = async () => {
    await page.evaluate(() => window.__storeForVerify.getState().saveGraph());
    return readFileSync(lookPathFor(PHOTO_A), 'utf8').replace(/"updatedAt": "[^"]*"/, '"updatedAt": ""');
  };

  console.log('verify-i18n (1. switching):');
  await page.evaluate(() => window.__debug.updateSettings({ autosaveSidecar: false }));
  await openAndWait(PHOTO_B);
  await openAndWait(PHOTO_A);
  await page.evaluate(() => {
    const devId = window.__debug.graphState().nodes.find((n) => n.develop).id;
    window.__debug.updateNodeParam(devId, 'basic.ev', 0.4);
  });
  const savedInEnglish = await savedLook();
  // an unsaved edit on top, one undone edit, and a selection of node and photos
  await page.evaluate((b) => {
    const devId = window.__debug.graphState().nodes.find((n) => n.develop).id;
    window.__debug.updateNodeParam(devId, 'basic.contrast', 20);
    window.__debug.updateNodeParam(devId, 'basic.shadows', 30);
    window.__debug.undo();
    window.__debug.selectNode(devId);
    window.__debug.setFilmstripSelection([b]);
  }, PHOTO_B);
  await page.waitForFunction(() => window.__storeForVerify.getState().undoStack.redo.length === 1, null, { timeout: 5_000 });
  // the manifest is written a moment after an open: wait for it, or it lands inside the comparison
  const manifestIsWritten = () => existsSync(manifestPath()) && readFileSync(manifestPath(), 'utf8').includes('a.JPG');
  for (let i = 0; i < 100 && !manifestIsWritten(); i++) await page.waitForTimeout(50);
  const before = { state: await documentState(), files: projectFiles() };
  check('there is an unsaved edit, an undo and a redo to keep', /"dirty":true/.test(before.state) && /"redo":\[\[/.test(before.state), before.state.slice(-300));

  await byId('settings-button').click();
  check('the setting starts at System, and System is English in test mode', (await readSegment(byId('settings-language'))) === 'system' && (await byId('save-button').innerText()) === 'Save', null);
  for (const [language, title, save] of [
    ['ja', '設定', '保存'],
    ['en', 'Settings', 'Save'],
    ['ja', '設定', '保存'],
    ['system', 'Settings', 'Save'],
  ]) {
    await chooseSegment(byId('settings-language'), language);
    await page.waitForFunction((t) => document.querySelector('[data-testid="settings-dialog"] h3')?.textContent === t, title, { timeout: 5_000 }).catch(() => {});
    const shown = [await page.locator('[data-testid="settings-dialog"] h3').textContent(), await byId('save-button').innerText()];
    check(`${language}: the dialog and the toolbar behind it change at once`, shown[0] === title && shown[1] === save, shown);
  }
  await chooseSegment(byId('settings-language'), 'ja');
  await page.waitForFunction(() => document.documentElement.lang === 'ja', null, { timeout: 5_000 });
  await byId('settings-close-button').click();
  check('photo, graph, selection, undo, redo and the unsaved edit are the same', (await documentState()) === before.state, null);
  const files = projectFiles();
  check(
    'no file of the project changed by a byte',
    JSON.stringify(files) === JSON.stringify(before.files),
    files.filter(([path, text]) => before.files.find(([p]) => p === path)?.[1] !== text)
  );
  await page.evaluate(() => window.__debug.undo());
  check('a save in Japanese writes what a save in English wrote', (await savedLook()) === savedInEnglish, null);

  console.log('verify-i18n (2. screens):');
  await setLanguage('en');
  await page.evaluate(async (b) => {
    const store = window.__storeForVerify;
    await window.__debug.savePreset('Sunset', ['wb']);
    store.getState().duplicateOutput();
    await window.__debug.createSharedLook('Coast', ['wb', 'basic-tone']);
    store.setState({ filmstripSelection: [b] });
    store.getState().setCompareMode(true);
  }, PHOTO_B);
  const context = { page, byId, setState: (partial) => page.evaluate((p) => window.__storeForVerify.setState(p), partial) };
  const read = async (screen) => {
    await page.locator(screen.root).first().waitFor({ state: 'attached', timeout: 5_000 });
    return readTexts(page, screen.root);
  };
  for (const name of ['inspector: develop', 'node editor: every kind of node', 'export: one photo']) {
    const screen = SCREENS.find((s) => s.name === name);
    await setLanguage('en');
    await screen.open(context);
    const english = await read(screen);
    await setLanguage('ja');
    await page.waitForTimeout(100); // the render after the change
    const switched = await read(screen);
    await screen.close(context);
    await screen.open(context);
    const opened = await read(screen);
    await screen.close(context);
    const missing = screen.ja.filter((s) => !switched.includes(s));
    check(`${name}: was in English (${english.length} texts), and is in Japanese without opening it again`, !english.some((s) => JAPANESE.test(s)) && missing.length === 0, missing);
    const different = { onlySwitched: switched.filter((s) => !opened.includes(s)), onlyOpened: opened.filter((s) => !switched.includes(s)) };
    check(`${name}: reads like the one opened in Japanese`, different.onlySwitched.length + different.onlyOpened.length === 0, different);
  }
  const texts = { en: {}, ja: {} };
  for (const language of ['en', 'ja']) {
    await setLanguage(language);
    for (const screen of SCREENS) {
      await screen.open?.(context);
      texts[language][screen.name] = await read(screen);
      await screen.close?.(context);
    }
  }
  for (const { name, ja, same = [] } of SCREENS) {
    const [english, japanese] = [texts.en[name], texts.ja[name]];
    const isSame = (s) => same.some((re) => re.test(s));
    const strays = english.filter((s) => JAPANESE.test(s) && !isSame(s));
    check(`${name}: no Japanese in English (${english.length} texts)`, english.length > 0 && strays.length === 0, strays);
    // the English text itself, or a sentence of English around a translated name
    const left = japanese.filter((s) => ((/[A-Za-z]{2}/.test(s) && english.includes(s)) || /([A-Za-z]{2,},? ){3}/.test(s)) && !isSame(s));
    check(`${name}: nothing left in English in Japanese`, left.length === 0, left);
    const missing = ja.filter((s) => !japanese.includes(s));
    check(`${name}: ${ja.join(' / ')}`, missing.length === 0, { missing, japanese });
  }

  console.log('verify-i18n (3. relaunch):');
  const settingsFile = () => JSON.parse(readFileSync(join(userDataDir, 'settings.json'), 'utf8'));
  check("settings.json holds 'ja'", settingsFile().language === 'ja', settingsFile().language);
  await app.close();
  ({ app, page, byId } = await launch());
  await page.waitForFunction(() => document.documentElement.lang === 'ja', null, { timeout: 5_000 }).catch(() => {});
  check('the next launch is in Japanese', (await byId('save-button').innerText()) === '保存', await byId('save-button').innerText());
  await page.evaluate(() => window.__debug.updateSettings({ language: 'tlh' }));
  check("an unknown language is saved as 'system' and shows English", settingsFile().language === 'system' && (await byId('save-button').innerText()) === 'Save', settingsFile().language);
} finally {
  await app.close();
  rmSync(photoDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
