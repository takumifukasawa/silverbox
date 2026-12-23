/**
 * Reroute node verify (docs/spec/features-next.md D5/D6), store and engine
 * side — the node-editor visuals are a later task, so reroutes are inserted
 * through the store action (window.__storeForVerify) the UI will call.
 *
 * Fixture: the test JPG (a CPU reference exists for every step), the main
 * Develop at +0.4 EV and a local adjustment (Develop + mask + masked blend).
 *
 *  1. Baseline: GPU readback mean, CPU reference mean, the export render's
 *     pixels (developedForFit), every node thumbnail, the .cube LUT export,
 *     and the GPU mean with the mask bypassed.
 *  2. Four reroutes in one-undo-entry steps: two chained on the mask edge,
 *     one on the masked blend's 'b' edge, one on the output edge, which also
 *     fans out to a second output. Every baseline number above is EXACTLY
 *     equal afterwards; reroutes get no thumbnail of their own, cannot be
 *     inspected or bypassed, and bypassing the mask through the reroute
 *     chain still drops the mask.
 *  3. Persistence: the saved look keeps schemaVersion 4 and writes the
 *     reroutes as type "reroute"; an external rewrite moving one reroute
 *     hot-reloads and still renders identically.
 *  4. Deleting the reroutes (one undo entry) rewires mask and image edges
 *     straight through and renders identically; undo restores them.
 *  5. "Duplicate output" clones the reroutes and the copy renders
 *     identically.
 *  6. A preset saved from a photo with a reroute on dev → out, applied to a
 *     selection whose photos have a spots node right before the output
 *     (the reroute's place does not exist there): every look file written
 *     opens again, keeps its spots wiring and carries the preset's values,
 *     and the notice reports no error (graph review, 2026-12-23).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, linkSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, lookPathFor } from './lib/testProject.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const JPG_PATH = process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG';
ensureTestProjectEnv();
const SIDECAR = lookPathFor(JPG_PATH);
const FIT_MAX_DIM = 512;

if (process.env.SILVERBOX_SKIP_BUILD !== '1') {
  console.log('building…');
  execFileSync('npx', ['electron-vite', 'build'], { cwd: projectRoot, stdio: 'inherit' });
}

// No watcher exists yet (the app hasn't launched) — safe to delete outright.
if (existsSync(SIDECAR)) unlinkSync(SIDECAR);
const lutDir = mkdtempSync(join(tmpdir(), 'silverbox-reroute-lut-'));
// Section 6's photos: hardlinks of the test JPG under their own names.
const applyDir = mkdtempSync(join(tmpdir(), 'silverbox-reroute-apply-'));
const [PHOTO_SRC, PHOTO_A, PHOTO_B] = ['reroute_src.JPG', 'reroute_a.JPG', 'reroute_b.JPG'].map((name) => {
  const p = join(applyDir, name);
  linkSync(JPG_PATH, p);
  return p;
});

let failures = 0;
const check = (name, cond, actual) => {
  if (cond) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}  (actual: ${JSON.stringify(actual)})`);
  }
};

const meansEqual = (a, b) => !!a && !!b && a.r === b.r && a.g === b.g && a.b === b.b;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const wiring = (g) => g.edges.map((e) => `${e.source}->${e.target}${e.targetHandle ? ':' + e.targetHandle : ''}`).sort();

/** Atomic external rewrite (temp file + rename in the watched directory) — same shape as verify-hotreload's. */
function atomicWrite(content) {
  const tmp = `${SIDECAR}.ext-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, SIDECAR);
}

const app = await electron.launch({ args: [projectRoot] });
const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  // fire-and-forget so no evaluate stays in flight across the decode (see ms2)
  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, JPG_PATH);
  await page.waitForFunction(() => window.__debug?.imageState().status === 'ready' && window.__storeForVerify != null, null, {
    timeout: 120_000,
  });

  const graphState = () => page.evaluate(() => window.__debug.graphState());
  const undoLabels = () => page.evaluate(() => window.__storeForVerify.getState().undoStack.undo.map((e) => e.label));
  const insertReroute = (edgeId) =>
    page.evaluate((id) => window.__storeForVerify.getState().insertReroute(id, { x: 0, y: 0 }), edgeId);
  const edgeInto = async (target, handle) =>
    (await graphState()).edges.find((e) => e.target === target && (e.targetHandle ?? null) === (handle ?? null));

  /** GPU mean once two consecutive readbacks agree (the plan reaches the worker asynchronously). */
  const gpuMean = async () => {
    await page.waitForTimeout(200);
    let prev = await page.evaluate(() => window.__debug.readbackMean());
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(150);
      const cur = await page.evaluate(() => window.__debug.readbackMean());
      if (meansEqual(prev, cur)) return cur;
      prev = cur;
    }
    return prev;
  };
  /** Node thumbnails once the map has stopped changing for ~1 s, hashed by decoded pixels (blob: URLs change on every refresh). */
  const thumbHashes = async (requiredIds) => {
    await page
      .waitForFunction((ids) => ids.every((id) => !!window.__debug.nodeThumbsState()[id]), requiredIds, { timeout: 15_000 })
      .catch(() => {});
    let prev = null;
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(500);
      const cur = JSON.stringify(await page.evaluate(() => window.__debug.nodeThumbsState()));
      if (cur === prev) break;
      prev = cur;
    }
    // A refresh landing mid-read revokes the URLs being fetched; read again.
    for (let attempt = 0; attempt < 5; attempt++) {
      const hashes = await page.evaluate(async () => {
        const out = {};
        try {
          for (const [id, url] of Object.entries(window.__debug.nodeThumbsState())) {
            // Decoded through <img> (the page's CSP allows blob: images, not fetch).
            const img = new Image();
            img.src = url;
            await img.decode();
            const canvas = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            const digest = await crypto.subtle.digest('SHA-256', px);
            out[id] = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
          }
        } catch {
          return null;
        }
        return out;
      });
      if (hashes) return hashes;
      await page.waitForTimeout(500);
    }
    return {};
  };
  const snapshot = async (thumbIds) => {
    const gpu = await gpuMean();
    const cpu = await page.evaluate(() => window.__debug.cpuReferenceMean());
    const fit = await page.evaluate((md) => window.__debug.developedForFit(md), FIT_MAX_DIM);
    return { gpu, cpu, fit: fit ? sha(JSON.stringify(fit)) : null, thumbs: await thumbHashes(thumbIds) };
  };
  let lutRun = 0;
  const exportLut = async () => {
    const basePath = join(lutDir, `lut-${++lutRun}`);
    await page.evaluate((p) => window.__debug.exportLutTo(p), basePath);
    await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 120_000 });
    const cube = `${basePath}.cube`;
    return existsSync(cube) ? readFileSync(cube, 'utf8').replace(/^(#|TITLE).*\n/gm, '') : null;
  };
  const save = async () => {
    await page.keyboard.press('Meta+s');
    await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
  };
  const toggleBypass = (id) => page.evaluate((nodeId) => window.__storeForVerify.getState().toggleNodeDisabled(nodeId), id);

  // === 1. Baseline ===
  console.log('verify-reroute (baseline without reroutes):');
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.4));
  await page.evaluate(() => window.__debug.addLocalAdjustment());
  const g0 = await graphState();
  const maskEdge = g0.edges.find((e) => e.targetHandle === 'mask');
  const blendId = maskEdge?.target;
  const maskId = maskEdge?.source;
  const localDevId = g0.edges.find((e) => e.target === blendId && e.targetHandle === 'b')?.source;
  check('local adjustment wired (mask → blend.mask, dev → blend.b)', !!maskId && !!localDevId, wiring(g0));
  await page.evaluate((id) => window.__debug.updateNodeParam(id, 'basic.ev', 1.2), localDevId);
  await page.evaluate((id) => window.__debug.updateNodeParam(id, 'basic.saturation', -60), localDevId);
  const thumbIds = ['in', 'dev', maskId, localDevId, blendId, 'out'];
  const base = await snapshot(thumbIds);
  const baseLut = await exportLut();
  check('CPU reference exists for the fixture', base.cpu !== null, base.cpu);
  check('export-path pixels read back', base.fit !== null, base.fit);
  check('every node has a thumbnail', thumbIds.every((id) => !!base.thumbs[id]), Object.keys(base.thumbs));
  check('LUT exported', typeof baseLut === 'string' && baseLut.length > 1000, baseLut?.length);
  await toggleBypass(maskId);
  const baseBypassed = await gpuMean();
  await toggleBypass(maskId);
  check('bypassing the mask changes the render (the fixture can tell)', !meansEqual(baseBypassed, base.gpu), { baseBypassed, base: base.gpu });
  check('re-enabling the mask restores the render', meansEqual(await gpuMean(), base.gpu), base.gpu);

  // === 2. Insert reroutes ===
  console.log('verify-reroute (reroutes on mask, image and output edges render identically):');
  const labelsBefore = (await undoLabels()).length;
  // r2 lands between the mask and r1: mask → r2 → r1 → blend.mask.
  const r1 = await insertReroute(maskEdge.id);
  const r2 = await insertReroute((await edgeInto(r1)).id);
  const r3 = await insertReroute((await edgeInto(blendId, 'b')).id);
  const r4 = await insertReroute((await edgeInto('out')).id);
  const reroutes = [r1, r2, r3, r4];
  check('four reroutes inserted', reroutes.every((id) => typeof id === 'string' && id.startsWith('reroute-')), reroutes);
  const labels = await undoLabels();
  check('one "Add reroute" undo entry each', labels.length === labelsBefore + 4 && labels.slice(-4).every((l) => l === 'Add reroute'), labels.slice(-5));
  const g1 = await graphState();
  check(
    'mask runs mask → r2 → r1 → blend.mask; dev → r3 → blend.b; blend → r4 → out',
    [`${maskId}->${r2}`, `${r2}->${r1}`, `${r1}->${blendId}:mask`, `${localDevId}->${r3}`, `${r3}->${blendId}:b`, `${blendId}->${r4}`, `${r4}->out`].every((w) =>
      wiring(g1).includes(w)
    ),
    wiring(g1)
  );
  // Fan-out: r4 also feeds a second output.
  await page.evaluate(() => window.__storeForVerify.getState().addOpNode('output'));
  const out2 = await page.evaluate(() => window.__storeForVerify.getState().selectedNodeId);
  await page.evaluate(([s, t]) => window.__debug.connectEdge(s, t), [r4, out2]);
  check('r4 fans out to two outputs', (await graphState()).edges.filter((e) => e.source === r4).length === 2, wiring(await graphState()));

  const after = await snapshot(thumbIds);
  check('GPU readback mean is identical', meansEqual(after.gpu, base.gpu), { after: after.gpu, base: base.gpu });
  check('CPU reference mean is identical', meansEqual(after.cpu, base.cpu), { after: after.cpu, base: base.cpu });
  check('export-path pixels are identical', after.fit === base.fit, { after: after.fit, base: base.fit });
  const thumbDiffs = Object.keys(base.thumbs).filter((id) => after.thumbs[id] !== base.thumbs[id]);
  check('every node thumbnail is byte-identical', thumbDiffs.length === 0, thumbDiffs);
  check('reroutes have no thumbnail', reroutes.every((id) => !(id in after.thumbs)), Object.keys(after.thumbs));
  check('the LUT export is identical', (await exportLut()) === baseLut, null);
  await page.evaluate((id) => window.__storeForVerify.getState().setActiveOutputId(id), out2);
  check('the second output (fed by the same reroute) renders identically', meansEqual(await gpuMean(), base.gpu), null);
  await page.evaluate(() => window.__storeForVerify.getState().setActiveOutputId(null));

  await page.evaluate((id) => window.__storeForVerify.getState().setInspectNode(id), r1);
  check('a reroute cannot be inspected', (await page.evaluate(() => window.__debug.inspectState())) === null, await page.evaluate(() => window.__debug.inspectState()));
  const pastBefore = (await undoLabels()).length;
  await toggleBypass(r1);
  check('a reroute cannot be bypassed', (await undoLabels()).length === pastBefore && !(await graphState()).nodes.find((n) => n.id === r1).disabled, null);
  await toggleBypass(maskId);
  check('bypassing the mask through the reroute chain drops the mask, as without reroutes', meansEqual(await gpuMean(), baseBypassed), null);
  await toggleBypass(maskId);
  check('re-enabling it restores the render', meansEqual(await gpuMean(), base.gpu), null);

  // === 3. Persistence ===
  console.log('verify-reroute (save and hot-reload):');
  await save();
  const disk = JSON.parse(readFileSync(SIDECAR, 'utf8'));
  check('saved look stays schemaVersion 4', disk.schemaVersion === 4, disk.schemaVersion);
  const diskReroutes = disk.graph.nodes.filter((n) => n.type === 'reroute');
  check(
    'saved look writes each reroute as { id, type: "reroute", position }',
    diskReroutes.length === 4 && diskReroutes.every((n) => Object.keys(n).sort().join() === 'id,position,type'),
    diskReroutes
  );
  check('saved mask edge leaves r1 on port "mask"', disk.graph.edges.some((e) => e.from === r1 && e.to === blendId && e.port === 'mask'), disk.graph.edges);
  disk.graph.nodes.find((n) => n.id === r2).position = { x: 1234, y: 567 };
  atomicWrite(JSON.stringify(disk, null, 2) + '\n');
  await page.waitForFunction(
    (id) => window.__debug.graphState().nodes.find((n) => n.id === id)?.position.x === 1234,
    r2,
    { timeout: 15_000 }
  );
  check('hot-reloaded look with reroutes renders identically', meansEqual(await gpuMean(), base.gpu), null);

  // === 4. Delete and undo ===
  console.log('verify-reroute (delete reroutes, undo):');
  const report = await page.evaluate((ids) => window.__storeForVerify.getState().removeNodesAndEdges(ids, []), reroutes);
  check('all four reroutes deleted', report?.removedNodeIds.length === 4, report);
  const g2 = await graphState();
  check(
    'edges rewired straight through, mask port kept',
    [`${maskId}->${blendId}:mask`, `${localDevId}->${blendId}:b`, `${blendId}->out`, `${blendId}->${out2}`].every((w) => wiring(g2).includes(w)),
    wiring(g2)
  );
  check('one undo entry for the deletion', (await undoLabels()).at(-1) === 'Remove 4 nodes', (await undoLabels()).at(-1));
  check('renders identically after deleting the reroutes', meansEqual(await gpuMean(), base.gpu), null);
  await page.evaluate(() => window.__storeForVerify.getState().undo());
  const g2undo = await graphState();
  check('undo restores the reroutes', reroutes.every((id) => g2undo.nodes.some((n) => n.id === id && n.kind === 'reroute')), g2undo.nodes.map((n) => n.id));
  check('and still renders identically', meansEqual(await gpuMean(), base.gpu), null);

  // === 5. Duplicate output ===
  console.log('verify-reroute (duplicate output):');
  await page.evaluate(() => window.__storeForVerify.getState().duplicateOutput());
  const g3 = await graphState();
  check('the copy clones the reroutes of the active chain', g3.nodes.filter((n) => n.kind === 'reroute').length === 8, g3.nodes.map((n) => n.id));
  const activeCopy = await page.evaluate(() => window.__storeForVerify.getState().activeOutputId);
  check('the copy is the active output', typeof activeCopy === 'string' && activeCopy !== 'out', activeCopy);
  check('the copy renders identically', meansEqual(await gpuMean(), base.gpu), null);

  // === 6. Applying a preset with a reroute to photos with spots before the output ===
  console.log('verify-reroute (apply a preset with a reroute to a selection with spots before the output):');
  const store = (fn, arg) => page.evaluate(({ f, a }) => window.__storeForVerify.getState()[f](...a), { f: fn, a: arg });
  const openPhoto = async (p) => {
    await page.evaluate((x) => {
      void window.__openImageByPath(x);
    }, p);
    await page.waitForFunction(
      (x) => {
        const st = window.__storeForVerify?.getState();
        return st?.imagePath === x && (st.imageStatus === 'ready' || st.imageStatus === 'error');
      },
      p,
      { timeout: 120_000 }
    );
  };
  const outInputs = (g) => g.edges.filter((e) => e.target === 'out').map((e) => e.source);
  const diskOutInputs = (doc) => doc.graph.edges.filter((e) => e.to === 'out').map((e) => e.from);
  const SPOT = { dx: 0.3, dy: 0.3, sx: 0.6, sy: 0.3, radius: 0.05, feather: 0.5 };
  for (const photo of [PHOTO_A, PHOTO_B]) {
    await openPhoto(photo);
    const spotsId = await store('addNodeFromPort', ['spots', { nodeId: 'out', side: 'target' }, { x: 0, y: 0 }]);
    await store('setSpots', [spotsId, [SPOT], null]);
    await store('saveGraph', []);
    check(`${photo.split('/').pop()}: spots node right before the output`, outInputs(await graphState()).join() === spotsId, wiring(await graphState()));
  }
  await openPhoto(PHOTO_SRC);
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.25));
  const rSrc = await insertReroute((await edgeInto('out')).id);
  check('preset source: a reroute on dev → out', outInputs(await graphState()).join() === rSrc, wiring(await graphState()));
  const families = ['basic-tone', 'wb', 'curves', 'hsl', 'bw', 'grading', 'effects', 'detail', 'spots', 'masks', 'custom-nodes'];
  await store('savePreset', ['Reroute look', families]);
  const slug = (await page.evaluate(() => window.__storeForVerify.getState().presets)).find((p) => p.name === 'Reroute look')?.slug;
  check('preset saved', typeof slug === 'string', slug);
  const presetText = await page.evaluate((sl) => window.silverbox.presetRead(sl), slug);
  check('the saved preset carries the reroute', /"type": "reroute"/.test(presetText ?? ''), presetText?.length);

  await openPhoto(PHOTO_A);
  await page.evaluate((p) => window.__debug.setFilmstripSelection(p), [PHOTO_A, PHOTO_B]);
  await store('applyPresetToSelection', [slug]);
  const notice = await page.evaluate(() => window.__debug.projectNoticeState());
  check('applied to both photos without an error', notice?.kind === 'success' && /to 2 photos/.test(notice.message), notice);
  for (const photo of [PHOTO_B, PHOTO_A]) {
    const name = photo.split('/').pop();
    const disk = JSON.parse(readFileSync(lookPathFor(photo), 'utf8'));
    check(`${name}: the look file feeds the output exactly once, from the spots node`, diskOutInputs(disk).length === 1 && disk.graph.nodes.find((n) => n.id === diskOutInputs(disk)[0])?.type === 'spots', disk.graph.edges);
    await openPhoto(photo);
    const st = await page.evaluate(() => ({ status: window.__storeForVerify.getState().imageStatus, sidecar: window.__debug.sidecarState() }));
    check(`${name}: reopens, its look file readable`, st.status === 'ready' && !st.sidecar.unreadable, st);
    const g = await graphState();
    check(`${name}: carries the preset's exposure`, g.nodes.find((n) => n.id === 'dev')?.develop?.basic.ev === 0.25, g.nodes.find((n) => n.id === 'dev')?.develop?.basic);
    check(`${name}: spots kept before the output`, g.nodes.find((n) => n.id === outInputs(g)[0])?.kind === 'spots', wiring(g));
  }

  check('no page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
  rmSync(lutDir, { recursive: true, force: true });
  rmSync(applyDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\nverify-reroute: ${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('\nverify-reroute: all checks passed');
