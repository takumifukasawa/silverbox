/**
 * Batch export of the filmstrip selection (docs/spec/features-next.md, A).
 * Drives the store actions directly (window.__storeForVerify) — the dialog
 * checks come with the dialog itself.
 *
 *  1. Precondition with autosave OFF and a dirty doc: `needs-save-confirmation`,
 *     a start without `saveFirst` does nothing; with it the edit is saved
 *     first, then the batch runs (A3).
 *  2. Each photo is exported with its OWN saved look (A2): three photos with
 *     different EVs land in that brightness order.
 *  3. Never overwrite (A5): two same-named photos from different folders, and
 *     a file that already exists in the destination, all get numbered names;
 *     the existing file's bytes are unchanged; no temp file is left.
 *  4. External node on a photo that is not open (A9): no spawn, the photo is
 *     a success with a warning.
 *  5. During the run (A11/A12): opening another photo, ←/→, undo, edits,
 *     selection changes, ⌘S and another export all do nothing; every file
 *     still belongs to its own photo.
 *  6. After the run (A10): open photo, filmstrip list and selection, selected
 *     node and active output are back; the undo stack did not grow.
 *  7. Autosave ON (A3): `will-autosave`, the start waits for the save; export
 *     next to each photo: an original JPEG keeps its bytes (A5); a missing
 *     photo fails alone and is reported (A8).
 *  8. Output choice (A4): by name (photos without it fail, no fallback) and
 *     "all outputs" (suffixed names).
 *  9. Cannot save (A3): an unreadable look file — `cannot-save` with a reason.
 * 10. Cancel (A7): the photo in progress is written in full, the rest skipped.
 * 11. Window close during a write (A13): the file being written is finished,
 *     no temp file is left, nothing after it is written.
 * Reproduction info (docs/spec/features-next-2.md H; in 2. and 8.): every
 * file carries the look hash of its OWN photo's look — recomputed here from
 * that photo's saved look file with node:crypto alone (docs/sidecar-spec.md
 * §11.1) — the external-node photo's hash is of the look before the batch's
 * bypass, and both outputs of a two-output photo (virtual copies) carry
 * that photo's one hash.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { ensureTestProjectEnv, seedLibraryDir } from './lib/testProject.mjs';

process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const JPG_PATH = process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG';
ensureTestProjectEnv();
if (!process.env.SILVERBOX_USER_DATA) {
  process.env.SILVERBOX_USER_DATA = mkdtempSync(join(tmpdir(), 'silverbox-batchexport-verify-'));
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

// Fixture photos: copies of the test JPEG (fast to decode) in a scratch tree.
const work = mkdtempSync(join(tmpdir(), 'silverbox-batchexport-'));
const dirA = join(work, 'a');
const dirB = join(work, 'b');
for (const d of [dirA, dirB]) mkdirSync(d, { recursive: true });
const photo = (dir, name) => {
  const p = join(dir, name);
  copyFileSync(JPG_PATH, p);
  return p;
};
const P1A = photo(dirA, 'P1.JPG');
const P1B = photo(dirB, 'P1.JPG');
const P2 = photo(dirA, 'P2.JPG');
const P3 = photo(dirA, 'P3.JPG');
const P4 = photo(dirA, 'P4.JPG'); // never part of a batch — the "other photo" opened mid-run
const P5 = photo(dirA, 'P5.JPG'); // deleted after it is on the playlist — a per-photo failure
const P6 = photo(dirA, 'P6.JPG'); // gets an unreadable look file

const FIXTURE = join(projectRoot, 'scripts', 'fixtures', 'external-transform.mjs');
const CMD_OK = `${process.execPath} ${FIXTURE} {in} {out} 0.1`;

const fileMean = async (path) => {
  const { data } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i];
  return sum / data.length / 255;
};
const decodes = async (path) => {
  try {
    const m = await sharp(path).metadata();
    await sharp(path).raw().toBuffer();
    return m.format === 'jpeg' && m.width > 0;
  } catch {
    return false;
  }
};
/** docs/sidecar-spec.md §11.1 for a look file the app saved: schemaVersion + graph, no indentation, SHA-256 hex. */
const recomputedLookHash = (lookPath) => {
  const doc = JSON.parse(readFileSync(lookPath, 'utf8'));
  return createHash('sha256').update(JSON.stringify({ schemaVersion: doc.schemaVersion, graph: doc.graph }), 'utf8').digest('hex');
};
/** The lookHash in a file's reproduction info (spec H), or null. */
const fileLookHash = async (path) => {
  const xmp = (await sharp(path).metadata()).xmp?.toString('utf8') ?? '';
  const m = /<silverbox:Reproduction>([^<]*)<\/silverbox:Reproduction>/.exec(xmp);
  return m ? JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')).lookHash : null;
};
const tempFilesIn = (dir) => readdirSync(dir).filter((n) => n.includes('.silverbox-tmp-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(extraEnv = {}) {
  const app = await electron.launch({ args: [projectRoot], env: { ...process.env, ...extraEnv } });
  const page = await app.firstWindow();
  await page.waitForSelector('.app-layout', { timeout: 30_000 });
  await page.waitForFunction(() => window.__debug?.settingsState() != null && window.__storeForVerify != null, null, { timeout: 30_000 });
  return { app, page };
}

const { app, page } = await launch();
try {
  const S = (fn, arg) => page.evaluate(fn, arg);
  const openAndWait = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(
      (p) => {
        const s = window.__debug?.imageState();
        return window.__storeForVerify?.getState().imagePath === p && (s?.status === 'ready' || s?.status === 'error');
      },
      path,
      { timeout: 120_000 }
    );
  };
  const devId = () => S(() => window.__debug.graphState().nodes.find((n) => n.kind === 'Develop')?.id);
  const setEv = async (ev) => {
    const id = await devId();
    await S(([n, v]) => window.__debug.updateNodeParam(n, 'basic.ev', v), [id, ev]);
  };
  const waitClean = () => page.waitForFunction(() => window.__debug.graphDirty() === false, null, { timeout: 15_000 });
  const lookEv = (lookPath) => {
    const doc = JSON.parse(readFileSync(lookPath, 'utf8'));
    return doc.graph.nodes.find((n) => n.develop)?.develop?.basic?.ev;
  };
  // Fire-and-forget start (the promise is parked on window), then wait for the summary.
  const startBatch = (opts) =>
    S((o) => {
      window.__batchResult = undefined;
      void window.__storeForVerify
        .getState()
        .startBatchExport(o)
        .then((r) => {
          window.__batchResult = r;
        });
    }, opts);
  const waitBatch = async () => {
    await page.waitForFunction(() => window.__batchResult !== undefined, null, { timeout: 300_000 });
    return S(() => window.__batchResult);
  };
  const lookPathOf = () => S(() => window.__debug.projectState().currentLookPath);

  console.log('verify-batchexport (fixtures):');
  await S(() => window.__debug.updateSettings({ autosaveSidecar: true }));
  const looks = {};
  for (const [p, ev] of [
    [P1B, -1],
    [P2, 0.5],
    [P3, 0],
    [P4, 0],
    [P6, 0],
  ]) {
    await openAndWait(p);
    if (ev !== 0) {
      await setEv(ev);
      await waitClean();
    }
    looks[p] = await lookPathOf();
  }
  // P2 gets a second output named "web" (output-choice checks).
  await openAndWait(P2);
  await S(() => window.__storeForVerify.getState().duplicateOutput());
  const webId = await S(() => window.__debug.graphState().nodes.filter((n) => n.kind === 'output').at(-1).id);
  await S((id) => window.__storeForVerify.getState().renameOutput(id, 'web', null), webId);
  await waitClean();
  // P3 gets an external node whose command is confirmed for this session —
  // the strongest case for "a batch never spawns it".
  await openAndWait(P3);
  await S(() => window.__storeForVerify.getState().addOpNode('external'));
  const extId = await S(() => window.__debug.graphState().nodes.find((n) => n.kind === 'external')?.id);
  await S(([id, cmd]) => window.__debug.setExternalCommand(id, cmd), [extId, CMD_OK]);
  await waitClean();
  await page.waitForFunction((id) => window.__debug.externalNodeState(id)?.needsConfirm != null, extId, { timeout: 15_000 }).catch(() => {});
  await S((id) => window.__debug.confirmExternalNode(id), extId);
  const spawnAfterConfirm = async () => S(() => window.__debug.externalToolSpawnCount());
  for (let i = 0; i < 100 && (await spawnAfterConfirm()) === 0; i++) await sleep(200);
  check('fixture: the external command ran once in the preview after confirming', (await spawnAfterConfirm()) > 0, await spawnAfterConfirm());
  await openAndWait(P5);
  await openAndWait(P1A);
  unlinkSync(P5);
  check('fixture: looks saved for the photos', [P1B, P2].every((p) => existsSync(looks[p])), looks);

  // ---------------------------------------------------------------------
  console.log('verify-batchexport (1. autosave OFF: save confirmation):');
  await S(() => window.__debug.updateSettings({ autosaveSidecar: false }));
  await S((paths) => window.__debug.setFilmstripSelection(paths), [P1B, P2, P3]);
  await setEv(1.2);
  check('the open photo is dirty', (await S(() => window.__debug.graphDirty())) === true, null);
  const pre1 = await S(() => window.__storeForVerify.getState().batchExportPrecondition());
  check('precondition: needs-save-confirmation', pre1.kind === 'needs-save-confirmation', pre1);
  const outDir = join(work, 'out');
  mkdirSync(outDir);
  writeFileSync(join(outDir, 'P2.jpg'), 'existing file — must survive');
  const noStart = await S((o) => window.__storeForVerify.getState().startBatchExport(o), { output: { kind: 'first' }, outDir });
  check('a start without saveFirst does not run', noStart.started === false && noStart.precondition.kind === 'needs-save-confirmation', noStart);
  check('and writes nothing', readdirSync(outDir).length === 1, readdirSync(outDir));

  // A10 baseline: selected node, active output, undo depth, list and selection.
  await S((id) => window.__storeForVerify.getState().selectNode(id), await devId());
  const outId = await S(() => window.__debug.graphState().nodes.find((n) => n.kind === 'output').id);
  await S((id) => window.__storeForVerify.getState().setActiveOutputId(id), outId);
  const before = await S(() => {
    const s = window.__storeForVerify.getState();
    return {
      imagePath: s.imagePath,
      selection: [...s.filmstripSelection].sort(),
      anchor: s.filmstripSelectionAnchor,
      entries: s.folderEntries.map((e) => e.path),
      selectedNodeId: s.selectedNodeId,
      activeOutputId: s.activeOutputId,
      undoDepth: window.__debug.undoStackState().undo.length,
    };
  });
  const spawnBefore = await S(() => window.__debug.externalToolSpawnCount());

  // Record every photo that becomes the open one during the run (A11/A12).
  await S(() => {
    window.__opened = [];
    let last = window.__storeForVerify.getState().imagePath;
    window.__unsubOpened = window.__storeForVerify.subscribe((s) => {
      if (s.imagePath !== last) {
        last = s.imagePath;
        window.__opened.push(last);
      }
    });
  });
  await startBatch({ output: { kind: 'first' }, outDir, saveFirst: true });

  // ---------------------------------------------------------------------
  console.log('verify-batchexport (5. during the run):');
  await page.waitForFunction(() => window.__storeForVerify.getState().batchExport?.running === true, null, { timeout: 30_000 });
  // Wait until a batch photo other than the original is open, then poke every frozen entry point.
  await page.waitForFunction(
    (p) => {
      const s = window.__storeForVerify.getState();
      return s.batchExport?.running && s.imagePath !== p;
    },
    P1A,
    { timeout: 60_000 }
  ).catch(() => {});
  const strayExport = join(work, 'stray.jpg');
  const probe = await S(
    async ([p4, stray]) => {
      const st = window.__storeForVerify;
      const g0 = st.getState().graph;
      const u0 = st.getState().undoStack;
      const sel0 = st.getState().filmstripSelection;
      void window.__openImageByPath(p4);
      st.getState().stepFilmstrip(1);
      st.getState().stepFilmstrip(-1);
      await st.getState().undo();
      await st.getState().redo();
      const dev = g0.nodes.find((n) => n.kind === 'Develop');
      if (dev) st.getState().updateNodeParam(dev.id, 'basic.ev', 3);
      st.getState().addOpNode('external');
      st.getState().setFilmstripSelection([]);
      await st.getState().saveGraph();
      await st.getState().exportImage(stray);
      const s = st.getState();
      return {
        graphSame: s.graph === g0,
        undoSame: s.undoStack === u0,
        selectionSame: s.filmstripSelection === sel0,
        running: s.batchExport?.running === true,
      };
    },
    [P4, strayExport]
  );
  check('mid-run: the batch was still running when probed', probe.running, probe);
  check('mid-run: graph edits are dropped', probe.graphSame, probe);
  check('mid-run: undo/redo/edits leave the undo stack alone', probe.undoSame, probe);
  check('mid-run: selection changes are ignored', probe.selectionSame, probe);
  const r1 = await waitBatch();
  const opened = await S(() => {
    window.__unsubOpened();
    return window.__opened;
  });
  check('mid-run: the other photo was never opened', !opened.includes(P4), opened);
  check('mid-run: another export wrote nothing', !existsSync(strayExport), strayExport);
  check('the batch opened exactly its photos, then the original', JSON.stringify(opened) === JSON.stringify([P1B, P2, P3, P1A]), opened);

  console.log('verify-batchexport (1b. save-then-start):');
  check('started with saveFirst', r1.started === true, r1);
  check('the edit was saved before the run', lookEv(looks[P1A] ?? (await lookPathOf())) === 1.2, null);
  check('the doc is clean afterwards', (await S(() => window.__debug.graphDirty())) === false, null);

  console.log('verify-batchexport (2./3./4. files):');
  const sum1 = r1.summary;
  check('4 photos: 3 ok + 1 warning, none failed', sum1.total === 4 && sum1.succeeded === 3 && sum1.warned === 1 && sum1.failed === 0, sum1);
  const byInput = Object.fromEntries(sum1.results.map((r) => [r.input, r]));
  check('first photo → P1.jpg', byInput[P1A]?.outputs[0] === join(outDir, 'P1.jpg'), byInput[P1A]);
  check('same-named photo from another folder → P1-2.jpg', byInput[P1B]?.outputs[0] === join(outDir, 'P1-2.jpg'), byInput[P1B]);
  check('existing P2.jpg kept → P2-2.jpg', byInput[P2]?.outputs[0] === join(outDir, 'P2-2.jpg'), byInput[P2]);
  check('the existing file is byte-identical', readFileSync(join(outDir, 'P2.jpg'), 'utf8') === 'existing file — must survive', null);
  check('no temp file is left', tempFilesIn(outDir).length === 0, readdirSync(outDir));
  const files = [P1A, P1B, P2, P3].map((p) => byInput[p]?.outputs[0]);
  check('every written file decodes as a JPEG', (await Promise.all(files.map((f) => (f ? decodes(f) : false)))).every(Boolean), files);
  const [m1a, m1b, m2] = await Promise.all([files[0], files[1], files[2]].map(fileMean));
  check('each photo uses its own look: EV 1.2 > EV 0.5 > EV -1', m1a > m2 + 0.02 && m2 > m1b + 0.02, { m1a, m2, m1b });
  check('external node photo: success with a warning', byInput[P3]?.status === 'warning' && /external/.test(byInput[P3]?.warnings[0] ?? ''), byInput[P3]);
  check('external node photo: its file was written', !!byInput[P3]?.outputs[0] && existsSync(byInput[P3].outputs[0]), byInput[P3]);
  {
    looks[P1A] = looks[P1A] ?? (await lookPathOf());
    const fileHashes = await Promise.all(files.map((f) => (f ? fileLookHash(f) : null)));
    const expected = [P1A, P1B, P2, P3].map((p) => recomputedLookHash(looks[p]));
    check("every file carries its own photo's look hash (node:crypto recomputation from its look file)", JSON.stringify(fileHashes) === JSON.stringify(expected), {
      fileHashes,
      expected,
    });
    check('photos with different looks carry different hashes', new Set(fileHashes).size === 4, fileHashes);
  }
  check('the external command never ran during the batch', (await S(() => window.__debug.externalToolSpawnCount())) === spawnBefore, {
    spawnBefore,
    after: await S(() => window.__debug.externalToolSpawnCount()),
  });

  console.log('verify-batchexport (6. restore):');
  const after = await S(() => {
    const s = window.__storeForVerify.getState();
    return {
      imagePath: s.imagePath,
      status: s.imageStatus,
      selection: [...s.filmstripSelection].sort(),
      anchor: s.filmstripSelectionAnchor,
      entries: s.folderEntries.map((e) => e.path),
      selectedNodeId: s.selectedNodeId,
      activeOutputId: s.activeOutputId,
      undoDepth: window.__debug.undoStackState().undo.length,
      running: s.batchExport?.running,
    };
  });
  check('the original photo is open again', after.imagePath === before.imagePath && after.status === 'ready', after);
  check('filmstrip selection and anchor restored', JSON.stringify([after.selection, after.anchor]) === JSON.stringify([before.selection, before.anchor]), {
    before,
    after,
  });
  check('filmstrip list restored', JSON.stringify(after.entries) === JSON.stringify(before.entries), { before: before.entries, after: after.entries });
  check('selected node and active output restored', after.selectedNodeId === before.selectedNodeId && after.activeOutputId === before.activeOutputId, {
    before,
    after,
  });
  check('the undo stack did not grow', after.undoDepth === before.undoDepth, { before: before.undoDepth, after: after.undoDepth });
  check('the lock is released', after.running === false, after);
  await S(() => window.__storeForVerify.getState().clearBatchExport());

  // ---------------------------------------------------------------------
  console.log('verify-batchexport (7. autosave ON, next to each photo, a missing photo):');
  await S(() => window.__debug.updateSettings({ autosaveSidecar: true }));
  await S((paths) => window.__debug.setFilmstripSelection(paths), [P1B, P5]);
  const originalBytes = readFileSync(P1A);
  const pre2 = await S(
    ([id]) => {
      window.__debug.updateNodeParam(id, 'basic.ev', 1.3);
      return window.__storeForVerify.getState().batchExportPrecondition();
    },
    [await devId()]
  );
  check('precondition: will-autosave', pre2.kind === 'will-autosave', pre2);
  await startBatch({ output: { kind: 'first' }, outDir: null });
  const r2 = await waitBatch();
  check('started without asking', r2.started === true, r2);
  check('the start waited for the save (look on disk has the edit)', lookEv(await lookPathOf()) === 1.3, null);
  const s2 = r2.summary;
  check('2 ok + 1 failed', s2?.succeeded === 2 && s2?.failed === 1, s2);
  const miss = s2?.results.find((r) => r.input === P5);
  check('the missing photo failed with a reason and wrote nothing', miss?.status === 'failed' && !!miss.error && miss.outputs.length === 0, miss);
  const nextTo = s2?.results.find((r) => r.input === P1A)?.outputs[0];
  check('written next to the photo', !!nextTo && nextTo.startsWith(dirA + '/'), nextTo);
  check('the camera original JPEG is not overwritten', !!nextTo && nextTo.toLowerCase() !== P1A.toLowerCase() && readFileSync(P1A).equals(originalBytes), nextTo);
  check('P1.jpg from the earlier folder copy stays in its own folder', s2?.results.find((r) => r.input === P1B)?.outputs[0]?.startsWith(dirB + '/'), s2?.results);
  await S(() => window.__storeForVerify.getState().clearBatchExport());

  // ---------------------------------------------------------------------
  console.log('verify-batchexport (8. output choice):');
  const outDir2 = join(work, 'out2');
  mkdirSync(outDir2);
  await S((paths) => window.__debug.setFilmstripSelection(paths), [P2]);
  await startBatch({ output: { kind: 'name', name: 'web' }, outDir: outDir2 });
  const r3 = (await waitBatch()).summary;
  const r3p2 = r3.results.find((r) => r.input === P2);
  const r3p1 = r3.results.find((r) => r.input === P1A);
  check('by name: the photo with that output writes it', r3p2?.status === 'ok' && r3p2.outputs[0] === join(outDir2, 'P2.jpg'), r3p2);
  check('by name: a photo without it fails, no fallback', r3p1?.status === 'failed' && /web/.test(r3p1.error ?? '') && r3p1.outputs.length === 0, r3p1);
  await S(() => window.__storeForVerify.getState().clearBatchExport());
  await startBatch({ output: { kind: 'all' }, outDir: outDir2 });
  const r4 = (await waitBatch()).summary;
  const r4p2 = r4.results.find((r) => r.input === P2);
  check(
    'all outputs: one file per output, suffixed with its name',
    JSON.stringify(r4p2?.outputs) === JSON.stringify([join(outDir2, 'P2-main.jpg'), join(outDir2, 'P2-web.jpg')]),
    r4p2
  );
  {
    const [hMain, hWeb] = await Promise.all((r4p2?.outputs ?? []).map(fileLookHash));
    check("all outputs: both files carry the photo's look hash", !!hMain && hMain === hWeb && hMain === recomputedLookHash(looks[P2]), {
      hMain,
      hWeb,
      expected: recomputedLookHash(looks[P2]),
    });
  }
  check('all outputs: a one-output photo keeps the plain name', r4.results.find((r) => r.input === P1A)?.outputs[0] === join(outDir2, 'P1.jpg'), r4.results);
  await S(() => window.__storeForVerify.getState().clearBatchExport());

  // ---------------------------------------------------------------------
  console.log('verify-batchexport (9. cannot save):');
  writeFileSync(looks[P6], '{ this is not a look file');
  await openAndWait(P6);
  await openAndWait(P6);
  check('fixture: the look file is unreadable', (await S(() => window.__storeForVerify.getState().sidecarUnreadable)) === true, null);
  await S((paths) => window.__debug.setFilmstripSelection(paths), [P1A]);
  await setEv(0.3);
  const pre3 = await S(() => window.__storeForVerify.getState().batchExportPrecondition());
  check('precondition: cannot-save with a reason', pre3.kind === 'cannot-save' && pre3.reason.length > 0, pre3);
  const r5 = await S(() => window.__storeForVerify.getState().startBatchExport({ output: { kind: 'first' }, outDir: null, saveFirst: true }));
  check('a start does not run, even with saveFirst', r5.started === false && r5.precondition.kind === 'cannot-save', r5);
  check('and the look file is left as it was', readFileSync(looks[P6], 'utf8') === '{ this is not a look file', null);

  // ---------------------------------------------------------------------
  console.log('verify-batchexport (10. cancel):');
  await openAndWait(P1A);
  await S((paths) => window.__debug.setFilmstripSelection(paths), [P1B, P2, P3]);
  const outDir3 = join(work, 'out3');
  mkdirSync(outDir3);
  await startBatch({ output: { kind: 'first' }, outDir: outDir3 });
  await page.waitForFunction(() => window.__storeForVerify.getState().batchExport?.currentPath != null, null, { timeout: 30_000 });
  await S(() => window.__storeForVerify.getState().cancelBatchExport());
  const r6 = (await waitBatch()).summary;
  check('cancelled, the first photo finished, the rest skipped', r6.cancelled && r6.succeeded === 1 && r6.skipped === 3, r6);
  const written = readdirSync(outDir3);
  check('exactly one file, complete', written.length === 1 && (await decodes(join(outDir3, written[0]))), written);
  check('the original photo is back after a cancel', (await S(() => window.__storeForVerify.getState().imagePath)) === P1A, null);
  await S(() => window.__storeForVerify.getState().clearBatchExport());
} finally {
  await app.close();
}

// -----------------------------------------------------------------------
console.log('verify-batchexport (11. window close during a write):');
{
  // A test-mode delay holds each batch write between encode and the final
  // rename, so the close reliably lands while a file is in flight.
  const { app: app2, page: page2 } = await launch({ SILVERBOX_TEST_BATCH_WRITE_DELAY_MS: '3000' });
  const outDir4 = join(work, 'out4');
  mkdirSync(outDir4);
  let closed = false;
  try {
    const openAndWait = async (path) => {
      await page2.evaluate((p) => {
        void window.__openImageByPath(p);
      }, path);
      await page2.waitForFunction(
        (p) => window.__storeForVerify?.getState().imagePath === p && window.__debug?.imageState().status === 'ready',
        path,
        { timeout: 120_000 }
      );
    };
    await openAndWait(P2);
    await openAndWait(P1A);
    await page2.evaluate((paths) => window.__debug.setFilmstripSelection(paths), [P2]);
    page2.on('close', () => {
      closed = true;
    });
    await page2.evaluate((o) => {
      void window.__storeForVerify.getState().startBatchExport(o);
    }, { output: { kind: 'first' }, outDir: outDir4 });
    for (let i = 0; i < 600 && tempFilesIn(outDir4).length === 0; i++) await sleep(100);
    check('a batch write is in flight', tempFilesIn(outDir4).length === 1, readdirSync(outDir4));
    await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    await sleep(500);
    check('the window waits for the write', !closed, closed);
    for (let i = 0; i < 100 && !closed; i++) await sleep(100);
    check('then closes', closed, closed);
    const left = readdirSync(outDir4);
    check('the file being written was finished, nothing after it', left.length === 1 && left[0] === 'P1.jpg' && (await decodes(join(outDir4, 'P1.jpg'))), left);
    check('no temp file is left', tempFilesIn(outDir4).length === 0, left);
  } finally {
    await app2.close().catch(() => {});
  }
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
