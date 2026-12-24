/**
 * Snapshots verify, store and format only (docs/spec/features-next-3.md W2a;
 * docs/sidecar-spec.md §3.4). The menu is verify-snapshots-ui.mjs's; here the
 * store actions are called through window.__storeForVerify. "Pixels" are PNG
 * exports of the open photo, compared byte for byte after decoding.
 *
 *  1. Save → edit (tone, crop, mask) → apply: the pixels are the saved ones;
 *     ⌘Z once brings back the edited pixels, ⇧⌘Z the applied ones.
 *  2. The 33rd snapshot is refused and the 32 stay; autosave writes the list
 *     and it is there after a reopen; an external edit of the file keeps it.
 *  3. Linked looks: publishing and re-materializing leave the followers'
 *     snapshots alone; applying one restores `link` with its old
 *     `materializedFrom`, the pixels are the saved ones, and the next open
 *     catches the follower up through the existing drift check. A snapshot
 *     of a forked state restores the fork, and a later publish respects it.
 *  4. The CLI renders a look with snapshots exactly like the same look
 *     without them, and gives both the same look hash.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { ensureTestProjectEnv, lookPathFor, readLook, readSharedLook, seedLibraryDir } from './lib/testProject.mjs';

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

const workDir = mkdtempSync(join(tmpdir(), 'silverbox-snapshots-'));
const photo = (name) => {
  const dst = join(workDir, name);
  linkSync(ARW_PATH, dst);
  return dst;
};
const A = photo('a.ARW');
const B = photo('b.ARW');

const ownUserData = !process.env.SILVERBOX_USER_DATA;
const userDataDir = process.env.SILVERBOX_USER_DATA ?? seedLibraryDir(mkdtempSync(join(tmpdir(), 'silverbox-snapshots-userdata-')));
const env = { ...process.env, SILVERBOX_USER_DATA: userDataDir };

const devNode = (doc) => doc.graph.nodes.find((n) => n.id === 'dev');
const diskNames = (path) => (readLook(path).snapshots ?? []).map((s) => s.name);
const same = (a, b) => a.length === b.length && a.equals(b);
const pixelsOf = (path) => sharp(path).raw().toBuffer();

const app = await electron.launch({ args: [projectRoot], env });
try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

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
  /** Call a store action by name; its (JSON) result comes back. */
  const act = (name, ...args) => page.evaluate(([n, a]) => window.__storeForVerify.getState()[n](...a), [name, args]);
  const setParam = (key, value) => page.evaluate(([k, v]) => window.__debug.updateNodeParam('dev', k, v), [key, value]);
  const setCrop = (crop) =>
    page.evaluate((c) => {
      const s = window.__storeForVerify.getState();
      s.setGeometry({ ...s.graph.nodes.find((n) => n.kind === 'input').geometry, crop: c }, null);
    }, crop);
  const graph = () => page.evaluate(() => window.__debug.graphState());
  const contrast = async () => devNode({ graph: await graph() }).develop.basic.contrast;
  const link = async () => devNode({ graph: await graph() }).link;
  const undoDepth = () => page.evaluate(() => window.__storeForVerify.getState().undoStack.undo.length);
  const settled = () => waitFor(() => page.evaluate(() => !window.__debug.graphDirty()));
  let shot = 0;
  const pixels = async () => {
    const out = join(workDir, `shot-${shot++}.png`);
    await page.evaluate((p) => window.__storeForVerify.getState().exportImage(p, { maxDim: 600 }), out);
    return pixelsOf(out);
  };

  await openPhoto(A);
  await page.evaluate(() => window.__debug.updateSettings({ autosaveSidecar: true }));

  // === 1. Save → edit → apply → undo ===
  console.log('verify-snapshots (save, edit, apply, undo):');
  await setParam('basic.ev', 0.7);
  await setParam('basic.contrast', 30);
  await setCrop({ x: 0.1, y: 0.1, w: 0.6, h: 0.6 });
  const savedPixels = await pixels();
  check('save succeeds', (await act('saveSnapshot', 'Warm crop')).ok === true, null);
  await setParam('basic.ev', -0.5);
  await setCrop({ x: 0, y: 0, w: 1, h: 1 });
  await act('addOpNode', 'mask');
  const editedPixels = await pixels();
  check('the edit changed the pixels', !same(savedPixels, editedPixels), null);
  const depth = await undoDepth();
  check('apply succeeds', (await act('applySnapshot', 0)).ok === true, null);
  check('apply adds one undo entry', (await undoDepth()) === depth + 1, { depth, now: await undoDepth() });
  check('applied pixels equal the pixels at save time', same(await pixels(), savedPixels), null);
  await act('undo');
  check('one undo brings back the pixels before the apply', same(await pixels(), editedPixels), null);
  await act('redo');
  check('redo brings back the applied pixels', same(await pixels(), savedPixels), null);
  check('rename succeeds', (await act('renameSnapshot', 0, 'Renamed')).ok === true, null);
  check('autosave writes the snapshot list', await waitFor(() => diskNames(A).join() === 'Renamed'), readLook(A).snapshots?.length);

  // === 2. Limit, persistence, external edits ===
  console.log('verify-snapshots (limit and persistence):');
  const results = await page.evaluate(() => {
    const s = window.__storeForVerify.getState();
    return Array.from({ length: 32 }, (_, i) => s.saveSnapshot(`n${i}`));
  });
  check('31 more fit, the 33rd is refused with a reason', results.slice(0, 31).every((r) => r.ok) && results[31].ok === false && results[31].reason.includes('32'), results.at(-1));
  check('all 32 are on disk, none dropped', await waitFor(() => diskNames(A).length === 32 && diskNames(A)[0] === 'Renamed'), diskNames(A));
  await settled();
  await openPhoto(B);
  await openPhoto(A);
  check('applying after a reopen gives the saved pixels', (await act('applySnapshot', 0)).ok && same(await pixels(), savedPixels), null);
  for (let i = 0; i < 31; i++) await act('deleteSnapshot', 1);
  check('delete leaves the other one', await waitFor(() => diskNames(A).join() === 'Renamed'), diskNames(A));
  await settled();
  const external = readLook(A);
  devNode(external).develop.basic.contrast = -12;
  const tmp = `${lookPathFor(A)}.ext-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(external, null, 2) + '\n');
  renameSync(tmp, lookPathFor(A));
  check('an external edit is hot-reloaded', await waitFor(async () => (await contrast()) === -12), await contrast());
  await act('saveGraph');
  check('and the next save still has the snapshot', diskNames(A).join() === 'Renamed', diskNames(A));

  // === 3. Linked looks ===
  console.log('verify-snapshots (linked looks):');
  await act('deleteSnapshot', 0);
  await setParam('basic.contrast', 20);
  await page.evaluate(() => window.__debug.createSharedLook('Snap Look', ['basic-tone']));
  const slug = await page.evaluate(() => window.__debug.sharedLooksState().find((l) => l.name === 'Snap Look')?.slug);
  await settled();
  await openPhoto(B);
  await page.evaluate(([p, s]) => window.__debug.linkPhotosToLook([p], s), [B, slug]);
  const followLink = await link();
  check('b follows the look', followLink?.look === slug && followLink.follows.includes('basic-tone'), followLink);
  await act('saveSnapshot', 'Following');
  const followPixels = await pixels();
  await setParam('basic.contrast', 55);
  check('editing b forks basic-tone', !(await link()).follows.includes('basic-tone'), await link());
  await act('saveSnapshot', 'Forked');
  await settled();
  const snapshotsBefore = JSON.stringify(readLook(B).snapshots);

  await openPhoto(A);
  await setParam('basic.contrast', 77);
  await page.evaluate(() => window.__debug.publishToSharedLook(['basic-tone']));
  await settled();
  const publishedFrom = (await link()).materializedFrom;
  check('the publish reached b', await waitFor(() => devNode(readLook(B)).link.materializedFrom === publishedFrom), devNode(readLook(B)).link);
  check("the publish left b's snapshots alone", JSON.stringify(readLook(B).snapshots) === snapshotsBefore, null);
  check('the shared look carries no snapshots', !JSON.stringify(readSharedLook(slug)).includes('"snapshots"'), null);

  await openPhoto(B);
  await act('applySnapshot', 0);
  check('applying restores link and materializedFrom as saved', JSON.stringify(await link()) === JSON.stringify(followLink), await link());
  check('and the pixels as saved, although the look moved on', same(await pixels(), followPixels), null);
  await settled();
  await openPhoto(A);
  await openPhoto(B);
  check(
    'the next open catches b up with the look (existing drift check)',
    await waitFor(async () => (await link()).materializedFrom === publishedFrom && (await contrast()) === 77),
    { link: await link(), contrast: await contrast() }
  );
  await settled();
  check("re-materializing left b's snapshots alone", JSON.stringify(readLook(B).snapshots) === snapshotsBefore, null);

  await act('applySnapshot', 1);
  check('applying the forked snapshot restores the fork', (await contrast()) === 55 && !(await link()).follows.includes('basic-tone'), await link());
  await settled();
  await openPhoto(A);
  await setParam('basic.contrast', 5);
  await page.evaluate(() => window.__debug.publishToSharedLook(['basic-tone']));
  await settled();
  const secondFrom = (await link()).materializedFrom;
  check('a later publish reaches b', await waitFor(() => devNode(readLook(B)).link.materializedFrom === secondFrom), devNode(readLook(B)).link);
  check('but does not overwrite the restored fork', devNode(readLook(B)).develop.basic.contrast === 55, devNode(readLook(B)).develop.basic);

  check('no page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
}

// === 4. CLI ===
console.log('verify-snapshots (CLI ignores snapshots):');
try {
  const withSnapshots = readLook(B);
  check('the fixture look has snapshots', withSnapshots.snapshots?.length === 2, withSnapshots.snapshots?.length);
  const { snapshots: _dropped, ...without } = withSnapshots;
  const looks = [
    ['with', withSnapshots],
    ['without', without],
  ].map(([name, doc]) => {
    const path = join(process.env.SILVERBOX_TEST_PROJECT, 'looks', `cli-${name}.json`);
    writeFileSync(path, JSON.stringify(doc, null, 2) + '\n');
    return path;
  });
  const withText = readFileSync(looks[0], 'utf8');
  const cli = (args) =>
    spawnSync(join(projectRoot, 'node_modules', '.bin', 'electron'), [projectRoot, '--render', ...args], { env, encoding: 'utf8', timeout: 120_000 });
  const lines = (r) => r.stdout.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l));
  // one directory each: the output is named after the photo, not the look
  const renders = looks.map((look, i) => {
    const outDir = join(workDir, `cli-${i}`);
    mkdirSync(outDir);
    return cli(['--json', '--max-dim', '600', '--out', outDir, look]);
  });
  check('the CLI renders both looks', renders.every((r) => r.status === 0), renders.map((r) => [r.status, r.stderr]));
  const outputs = renders.map((r) => lines(r)[0].output);
  const [p1, p2] = await Promise.all(outputs.map(pixelsOf));
  check('same pixels with and without snapshots', outputs[0] !== outputs[1] && same(p1, p2), outputs);
  const hashes = lines(cli(['--look-hash', '--json', ...looks])).map((l) => l.lookHash);
  check('same look hash with and without snapshots', hashes.length === 2 && !!hashes[0] && hashes[0] === hashes[1], hashes);
  check('the CLI leaves the look file as it was', readFileSync(looks[0], 'utf8') === withText, null);
} finally {
  rmSync(workDir, { recursive: true, force: true });
  if (ownUserData) rmSync(userDataDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
