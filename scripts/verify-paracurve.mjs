/**
 * Parametric tone curve verify (docs/spec/features-next-3.md W6). The curve's
 * own math (identity, monotone, reach of each slider) is unit-tested in
 * parametricCurve.test.ts; this drives the app:
 *
 *  1. All sliders 0 = the untouched render exactly, even with moved splits.
 *  2. Each Region row brightens / darkens in its slider's direction, GPU
 *     matches the CPU reference, one typed value = one undo entry.
 *  3. A split moves which tones a slider acts on, stops short of its
 *     neighbours, and moves its line in the plot.
 *  4. Composition with a point curve: GPU matches CPU, the plot shows the
 *     composed line and the point curve under it.
 *  5. LUT export: the .cube's grey axis is the curve.
 *  6. Sidecar: a `parametricCurve` key beside `develop`, same values and
 *     render after a reopen.
 *  7. Shared look: publish writes the key into the look file and materializes
 *     it into a follower; editing a Region slider forks 'curves'.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, lookPathFor, readLook, readSharedLook, rmLook } from './lib/testProject.mjs';
import { readNumber, setChecked, setNumber } from './lib/ui.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
ensureTestProjectEnv();
const GPU_CPU_TOLERANCE = 1 / 255;
const ARTIFACTS = join(projectRoot, 'test-artifacts');
const LUT_BASE = join(ARTIFACTS, 'paracurve-lut');
const LUT_SUFFIXES = ['.cube', '-unity.png', '-ue.png', '-webgl.txt'];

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

const meansMatch = (a, b, tol = GPU_CPU_TOLERANCE) =>
  a && b && Math.abs(a.r - b.r) < tol && Math.abs(a.g - b.g) < tol && Math.abs(a.b - b.b) < tol;
const same = (a, b) => a && b && a.r === b.r && a.g === b.g && a.b === b.b;

async function waitFor(fn, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/** The darks slider's curve at x (0..1), written out by hand (toneCurve.ts, strength 0.3, default splits: knots at 1/8, 3/8, 5/8). */
function darksCurve(x, amount) {
  const smooth = (t) => t * t * (3 - 2 * t);
  const shift = (amount / 100) * 0.3 * 0.25;
  if (x <= 0.125 || x >= 0.625) return x;
  return x + shift * (x <= 0.375 ? smooth((x - 0.125) / 0.25) : 1 - smooth((x - 0.375) / 0.25));
}

/** The N grey entries (r = g = b) of a .cube file. */
function cubeGreyAxis(text) {
  const lines = text.split('\n').map((l) => l.trim());
  const n = Number(lines.find((l) => l.startsWith('LUT_3D_SIZE')).split(/\s+/)[1]);
  const data = lines.filter((l) => /^[-\d.]/.test(l)).map((l) => l.split(/\s+/).map(Number));
  return Array.from({ length: n }, (_, i) => ({ x: i / (n - 1), rgb: data[i * (1 + n + n * n)] }));
}

const workDir = mkdtempSync(join(tmpdir(), 'silverbox-paracurve-'));
const PHOTO1 = join(workDir, 'a_photo1.ARW');
const PHOTO2 = join(workDir, 'b_photo2.ARW');
linkSync(ARW_PATH, PHOTO1);
linkSync(ARW_PATH, PHOTO2);
for (const p of [PHOTO1, PHOTO2]) rmLook(p);
mkdirSync(ARTIFACTS, { recursive: true });
for (const suffix of LUT_SUFFIXES) rmSync(LUT_BASE + suffix, { force: true });

const app = await electron.launch({ args: [projectRoot] });
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  const waitReady = (path) =>
    page.waitForFunction((p) => window.__debug?.folderState().currentPath === p && window.__debug.imageState().status === 'ready', path, {
      timeout: 120_000,
    });
  const gpuMean = () => page.evaluate(() => window.__debug.readbackMean());
  const cpuMean = () => page.evaluate(() => window.__debug.cpuReferenceMean());
  const historyPast = () => page.evaluate(() => window.__debug.historyState().past);
  const devNode = () => page.evaluate(() => window.__debug.graphState().nodes.find((n) => n.id === 'dev'));
  const parametric = async () => (await devNode()).develop.toneCurve.parametric;
  const setParam = (key, value) => page.evaluate(([k, v]) => window.__debug.updateNodeParam('dev', `toneCurve.parametric.${k}`, v), [key, value]);
  const region = (name) => page.locator(`[data-testid="curve-region-${name}"]`);
  const splitRow = (name) => page.locator(`[data-testid="curve-split-row-${name}"]`);

  await page.evaluate((d) => void window.__openFolderByPath(d), workDir);
  await waitReady(PHOTO1);
  await page.locator('.react-flow__node[data-id="dev"]').click();
  const neutral = await gpuMean();

  console.log('verify-paracurve (1. identity):');
  await setParam('shadowSplit', 15);
  await setParam('highlightSplit', 85);
  const splitsOnly = await gpuMean();
  check('moved splits with every slider at 0 render exactly like the untouched photo', same(splitsOnly, neutral), { neutral, splitsOnly });
  await setParam('shadowSplit', 25);
  await setParam('highlightSplit', 75);

  console.log('verify-paracurve (2. the Region rows):');
  for (const name of ['highlights', 'lights', 'darks', 'shadows']) {
    const before = await historyPast();
    await setNumber(region(name), 80);
    const up = await gpuMean();
    const upCpu = await cpuMean();
    check(`${name} +80 brightens`, up.g > neutral.g, { neutral, up });
    check(`${name} +80: GPU matches CPU reference (within 1/255)`, meansMatch(up, upCpu), { up, upCpu });
    check(`${name}: one typed value = one undo entry`, (await historyPast()) === before + 1, { before, after: await historyPast() });
    await page.evaluate(() => window.__debug.undo());
    check(`${name}: undo restores the untouched render exactly`, same(await gpuMean(), neutral), neutral);
    await setParam(name, -80);
    const down = await gpuMean();
    check(`${name} −80 darkens`, down.g < neutral.g, { neutral, down });
    await setParam(name, 0);
  }
  check('sliders back at 0 render exactly like the untouched photo', same(await gpuMean(), neutral), neutral);

  console.log('verify-paracurve (3. the splits):');
  await setNumber(region('shadows'), 100);
  const narrow = await gpuMean();
  const lineX = async () => Number(await page.locator('[data-testid="curve-split-shadowSplit"]').getAttribute('x1'));
  const lineBefore = await lineX();
  await setNumber(splitRow('shadowSplit'), 40);
  const wide = await gpuMean();
  const wideCpu = await cpuMean();
  check('a higher Shadow Split makes Shadows reach more of the photo', wide.g > narrow.g + 1e-3, { narrow, wide });
  check('moved split: GPU matches CPU reference (within 1/255)', meansMatch(wide, wideCpu), { wide, wideCpu });
  check('the split line in the plot moved to 40 %', Math.abs((await lineX()) - 0.4 * 255) < 1e-6 && lineBefore < 0.4 * 255, {
    lineBefore,
    after: await lineX(),
  });
  await setNumber(splitRow('shadowSplit'), 70);
  check('a split stops 10 short of its neighbour', (await parametric()).shadowSplit === 40, await parametric());
  await setNumber(splitRow('midtoneSplit'), 0);
  check('and so does the neighbour from above', (await parametric()).midtoneSplit === 50, await parametric());

  console.log('verify-paracurve (4. with a point curve):');
  await page.evaluate(() =>
    window.__debug.setToneCurvePoints('dev', 'rgb', [
      [0, 0],
      [96, 130],
      [255, 255],
    ])
  );
  const composed = await gpuMean();
  const composedCpu = await cpuMean();
  check('parametric + point curve: GPU matches CPU reference (within 1/255)', meansMatch(composed, composedCpu), { composed, composedCpu });
  check('setting points keeps the Region values', (await parametric()).shadows === 100, await parametric());
  const linePoints = (id) => page.locator(`[data-testid="${id}"]`).getAttribute('points');
  const [composedLine, pointsLine] = [await linePoints('curve-line'), await linePoints('curve-points-line')];
  check('the plot draws the composed line apart from the point curve', composedLine !== pointsLine, null);
  await page.locator('[data-testid="curve-editor"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(ARTIFACTS, 'paracurve.png') });
  await region('shadows').scrollIntoViewIfNeeded();
  await setNumber(region('shadows'), 0);
  check('with the sliders at 0 only one line is left', (await page.locator('[data-testid="curve-points-line"]').count()) === 0, null);
  check('and it is the point curve', (await linePoints('curve-line')) === pointsLine, null);
  await page.locator('[data-testid="curve-reset"]').click();

  console.log('verify-paracurve (5. LUT export):');
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'toneCurve.parametric.shadowSplit', 25));
  await setParam('darks', 60);
  await page.evaluate((p) => window.__debug.exportLutTo(p), LUT_BASE);
  await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 120_000 });
  const grey = existsSync(`${LUT_BASE}.cube`) ? cubeGreyAxis(readFileSync(`${LUT_BASE}.cube`, 'utf8')) : [];
  const worst = Math.max(...grey.flatMap(({ x, rgb }) => rgb.map((v) => Math.abs(v - darksCurve(x, 60)))));
  check('the .cube grey axis follows the curve (within 1e-3)', grey.length === 33 && worst < 1e-3, { entries: grey.length, worst });

  console.log('verify-paracurve (6. sidecar):');
  await setParam('midtoneSplit', 58);
  const saved = await parametric();
  const beforeSave = await gpuMean();
  await page.keyboard.press('Meta+s');
  await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
  const onDisk = readLook(PHOTO1).graph.nodes.find((n) => n.id === 'dev');
  check('the file has parametricCurve beside develop', JSON.stringify(onDisk.parametricCurve) === JSON.stringify(saved), onDisk.parametricCurve);
  check('and nothing new inside develop.toneCurve', Object.keys(onDisk.develop.toneCurve).join() === 'rgb,r,g,b', onDisk.develop.toneCurve);
  await page.evaluate((p) => void window.__openImageByPath(p, { keepFolderContext: true }), PHOTO2);
  await waitReady(PHOTO2);
  check('the other photo is untouched', same(await gpuMean(), neutral), neutral);
  await page.evaluate((p) => void window.__openImageByPath(p, { keepFolderContext: true }), PHOTO1);
  await waitReady(PHOTO1);
  check('reopen restores the values', JSON.stringify(await parametric()) === JSON.stringify(saved), await parametric());
  check('reopen restores the render exactly', same(await gpuMean(), beforeSave), { beforeSave, after: await gpuMean() });
  await page.locator('.react-flow__node[data-id="dev"]').click();
  check('the row shows the restored value', (await readNumber(region('darks'))) === 60, await readNumber(region('darks')));

  console.log('verify-paracurve (7. shared look):');
  const openMenu = async () => {
    if ((await page.locator('[data-testid="shared-look-menu"]').count()) === 0) {
      await page.locator('[data-testid="shared-look-button"]').click();
      await page.waitForSelector('[data-testid="shared-look-menu"]', { timeout: 5_000 });
    }
  };
  const confirmFamilies = async () => {
    await page.waitForSelector('[data-testid="family-scope-dialog"]', { timeout: 5_000 });
    for (const id of ['basic-tone', 'wb', 'curves', 'hsl', 'bw', 'grading', 'effects', 'detail']) {
      await setChecked(page.locator(`[data-testid="family-scope-checkbox-${id}"]`), id === 'curves');
    }
    await page.locator('[data-testid="family-scope-confirm"]').click();
    await page.waitForSelector('[data-testid="family-scope-dialog"]', { state: 'detached', timeout: 5_000 });
  };
  const looks = () => page.evaluate(() => window.__debug.sharedLooksState());
  const sharedDarks = (slug) => {
    const doc = readSharedLook(slug);
    return (doc.look ?? doc).graph.nodes.find((n) => n.type === 'Develop').parametricCurve?.darks;
  };
  const followerDarks = () => (existsSync(lookPathFor(PHOTO2)) ? readLook(PHOTO2).graph.nodes.find((n) => n.id === 'dev').parametricCurve?.darks : undefined);

  await openMenu();
  await page.locator('[data-testid="shared-look-create-name"]').fill('Region Look');
  await page.locator('[data-testid="shared-look-create"]').click();
  await confirmFamilies();
  await waitFor(async () => (await looks()).some((l) => l.name === 'Region Look'));
  const slug = (await looks()).find((l) => l.name === 'Region Look')?.slug;
  check('the shared look file carries parametricCurve', slug !== undefined && sharedDarks(slug) === 60, slug);

  await waitFor(async () => (await devNode()).link?.follows.includes('curves'));
  await page.evaluate((p) => window.__debug.setFilmstripSelection(p), [PHOTO2]);
  await openMenu();
  await page.locator('[data-testid="shared-look-row"]').filter({ hasText: 'Region Look' }).click();
  await page.locator('[data-testid="shared-look-link"]').click();
  check('linking a photo materializes it there', await waitFor(() => followerDarks() === 60), followerDarks());

  await setParam('darks', -35);
  check("editing a Region slider forks 'curves'", await waitFor(async () => !(await devNode()).link.follows.includes('curves')), (await devNode()).link);
  await openMenu();
  await page.locator('[data-testid="shared-look-publish"]').click();
  await confirmFamilies();
  check('publish writes the new value into the look file', await waitFor(() => sharedDarks(slug) === -35), sharedDarks(slug));
  check('and into the follower', await waitFor(() => followerDarks() === -35), followerDarks());

  await page.evaluate(() => window.__debug.selectNode('dev'));
  await page.locator('[data-testid="develop-reset-button"]').click();
  check('Reset Develop returns the Region values to their defaults', (await parametric()).darks === 0 && (await parametric()).midtoneSplit === 50, await parametric());
} finally {
  await app.close();
  for (const p of [PHOTO1, PHOTO2]) rmLook(p);
  rmSync(workDir, { recursive: true, force: true });
  for (const suffix of LUT_SUFFIXES) rmSync(LUT_BASE + suffix, { force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
