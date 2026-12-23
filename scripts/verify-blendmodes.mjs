/**
 * Blend modes verify (docs/spec/features-next-2.md §E). The Inspector has no
 * mode picker yet, so modes are set the way an external editor would: by
 * rewriting the look file and letting the hot-reload path apply it.
 *
 *  1. A branched blend (a = desaturated Develop, b = the raw input) at
 *     amount 0.6: the normal render matches the CPU reference, and the saved
 *     look carries no `blendMode`.
 *  2. Every non-normal mode: GPU readback mean within 1/255 of the CPU
 *     reference, and visibly different from normal.
 *  3. An explicit "normal" and an unknown mode string both render exactly
 *     like the field-less doc; the unknown string survives an in-app save.
 *  4. Amount 0 renders `a` for a non-normal mode.
 *  5. A masked blend (local adjustment) with a mode: GPU within 1/255 of the
 *     CPU reference.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, lookPathFor } from './lib/testProject.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
ensureTestProjectEnv();
const SIDECAR = lookPathFor(ARW_PATH);
const GPU_CPU_TOLERANCE = 1 / 255;
const MODES = ['multiply', 'screen', 'overlay', 'soft-light', 'hard-light', 'darken', 'lighten', 'color', 'luminosity'];

if (process.env.SILVERBOX_SKIP_BUILD !== '1') {
  console.log('building…');
  execFileSync('npx', ['electron-vite', 'build'], { cwd: projectRoot, stdio: 'inherit' });
}

// No watcher exists yet (the app hasn't launched) — safe to delete outright.
if (existsSync(SIDECAR)) unlinkSync(SIDECAR);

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
const meansEqual = (a, b) => a && b && a.r === b.r && a.g === b.g && a.b === b.b;
const meanDist = (a, b) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));

/** Atomic external rewrite (temp file + rename in the watched directory) — same shape as verify-hotreload's. */
function atomicWrite(content) {
  const tmp = `${SIDECAR}.ext-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, SIDECAR);
}

/** Rewrite one node of the on-disk look; `edit` mutates the serialized node. */
function externalEditNode(nodeId, edit) {
  const doc = JSON.parse(readFileSync(SIDECAR, 'utf8'));
  const node = doc.graph.nodes.find((n) => n.id === nodeId);
  edit(node);
  atomicWrite(JSON.stringify(doc, null, 2) + '\n');
}

const diskNode = (nodeId) => JSON.parse(readFileSync(SIDECAR, 'utf8')).graph.nodes.find((n) => n.id === nodeId);

const app = await electron.launch({ args: [projectRoot] });
try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  // fire-and-forget so no evaluate stays in flight across the decode (see ms2)
  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, ARW_PATH);
  await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });

  const cpuMean = () => page.evaluate(() => window.__debug.cpuReferenceMean());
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
  const save = async () => {
    await page.keyboard.press('Meta+s');
    await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
  };
  /** Wait until the in-app graph shows `mode` (undefined = absent) and `amount` on `nodeId`. */
  const waitForBlend = (nodeId, mode, amount) =>
    page.waitForFunction(
      ([id, m, a]) => {
        const n = window.__debug.graphState().nodes.find((x) => x.id === id);
        return n && (n.blendMode ?? null) === m && n.params?.amount === a;
      },
      [nodeId, mode ?? null, amount],
      { timeout: 10_000 }
    );
  const setMode = async (nodeId, mode, amount) => {
    externalEditNode(nodeId, (n) => {
      if (mode === undefined) delete n.blendMode;
      else n.blendMode = mode;
      n.params = { ...(n.params ?? {}), amount };
    });
    // 'normal' is folded to absent by the parser
    await waitForBlend(nodeId, mode === 'normal' ? undefined : mode, amount);
  };

  // === 1. Branched normal blend ===
  console.log('verify-blendmodes (normal blend baseline):');
  await page.locator('[data-testid="add-node-button"]').click();
  await page.locator('[data-testid="add-node-blend"]').click();
  await page.evaluate(() => window.__debug.connectEdge('in', 'blend-1', 'b'));
  // Full desaturation only (no exposure change): per channel, a = gray sits
  // above b on some channels and below on others, so darken AND lighten both
  // differ from normal (with a brighter a everywhere, darken would equal it).
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.saturation', -100));
  await page.evaluate(() => window.__debug.updateNodeParam('blend-1', 'amount', 0.6));
  const edges = await page.evaluate(() =>
    window.__debug.graphState().edges.map((e) => `${e.source}->${e.target}${e.targetHandle ? ':' + e.targetHandle : ''}`)
  );
  check('blend-1 wired a = dev, b = in', edges.includes('dev->blend-1:a') && edges.includes('in->blend-1:b'), edges);
  const normalGpu = await gpuMean();
  const normalCpu = await cpuMean();
  check('normal: GPU matches CPU reference (within 1/255)', meansMatch(normalGpu, normalCpu), { normalGpu, normalCpu });
  await save();
  check('saved look has no blendMode for normal', diskNode('blend-1') && !('blendMode' in diskNode('blend-1')), diskNode('blend-1'));

  // === 2. Every non-normal mode ===
  console.log('verify-blendmodes (each mode: GPU vs CPU, differs from normal):');
  const modeGpu = {};
  for (const mode of MODES) {
    await setMode('blend-1', mode, 0.6);
    const gpu = await gpuMean();
    const cpu = await cpuMean();
    modeGpu[mode] = gpu;
    check(`${mode}: GPU matches CPU reference (within 1/255)`, meansMatch(gpu, cpu), { gpu, cpu });
    check(`${mode}: differs from normal`, meanDist(gpu, normalGpu) > 0.002, { gpu, normalGpu });
  }
  check(
    'multiply is darker than screen',
    modeGpu.multiply.g < modeGpu.screen.g && modeGpu.darken.g <= modeGpu.lighten.g,
    { multiply: modeGpu.multiply, screen: modeGpu.screen }
  );

  // === 3. Explicit normal / unknown string ===
  console.log('verify-blendmodes (explicit normal and unknown mode render as normal):');
  await setMode('blend-1', 'normal', 0.6);
  const explicitNormal = await gpuMean();
  check('"normal" renders exactly like the field-less doc', meansEqual(explicitNormal, normalGpu), { explicitNormal, normalGpu });
  await setMode('blend-1', 'vivid-light', 0.6);
  const unknownGpu = await gpuMean();
  check('unknown mode renders exactly like normal', meansEqual(unknownGpu, normalGpu), { unknownGpu, normalGpu });
  await page.evaluate(() => window.__debug.updateNodeParam('blend-1', 'amount', 0.55));
  await save();
  check('unknown mode string survives an in-app save', diskNode('blend-1')?.blendMode === 'vivid-light', diskNode('blend-1'));

  // === 3b. The Inspector's Mode row ===
  console.log('verify-blendmodes (Inspector Mode row):');
  await page.evaluate(() => window.__debug.selectNode('blend-1'));
  const modeSelect = page.locator('select[data-testid="blend-mode"], [data-testid="blend-mode"] select').first();
  check('the row shows a mode this version does not know', (await modeSelect.inputValue()) === 'vivid-light', await modeSelect.inputValue());
  await page.evaluate(() => window.__debug.updateNodeParam('blend-1', 'amount', 0.6));
  const undoDepth = () => page.evaluate(() => window.__debug.undoStackState().undo.length);
  const depthBefore = await undoDepth();
  await modeSelect.selectOption('multiply');
  await waitForBlend('blend-1', 'multiply', 0.6);
  check('choosing Multiply renders like the multiply document', meansEqual(await gpuMean(), modeGpu.multiply), modeGpu.multiply);
  check('the choice is one undo entry', (await undoDepth()) === depthBefore + 1, { depthBefore, after: await undoDepth() });
  await modeSelect.evaluate((el) => el.blur());
  await page.keyboard.press('Meta+z');
  await waitForBlend('blend-1', 'vivid-light', 0.6);
  check('undo brings the former mode back, row included', (await modeSelect.inputValue()) === 'vivid-light', await modeSelect.inputValue());
  await modeSelect.selectOption('normal');
  await waitForBlend('blend-1', undefined, 0.6);
  await save();
  check('choosing Normal leaves no blendMode in the saved look', !('blendMode' in diskNode('blend-1')), diskNode('blend-1'));

  // === 4. Amount 0 ===
  console.log('verify-blendmodes (amount 0 is a):');
  await setMode('blend-1', undefined, 0);
  const zeroNormal = await gpuMean();
  await setMode('blend-1', 'multiply', 0);
  const zeroMultiply = await gpuMean();
  check('multiply at amount 0 renders exactly like normal at amount 0', meansEqual(zeroMultiply, zeroNormal), {
    zeroMultiply,
    zeroNormal,
  });

  // === 5. Masked blend ===
  console.log('verify-blendmodes (masked blend with a mode):');
  await setMode('blend-1', undefined, 0.6);
  await page.evaluate(() => window.__debug.addLocalAdjustment());
  const maskedBlendId = await page.evaluate(
    () => window.__debug.graphState().edges.find((e) => e.targetHandle === 'mask')?.target ?? null
  );
  check('local adjustment adds a masked blend', typeof maskedBlendId === 'string', maskedBlendId);
  await save();
  const maskedNormal = await gpuMean();
  const maskedAmount = diskNode(maskedBlendId)?.params?.amount ?? 1;
  await setMode(maskedBlendId, 'overlay', maskedAmount);
  const maskedGpu = await gpuMean();
  const maskedCpu = await cpuMean();
  check('masked overlay: GPU matches CPU reference (within 1/255)', meansMatch(maskedGpu, maskedCpu), {
    maskedGpu,
    maskedCpu,
  });
  check('masked overlay differs from the masked normal blend', meanDist(maskedGpu, maskedNormal) > 0.001, {
    maskedGpu,
    maskedNormal,
  });

  check('no page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
  if (existsSync(SIDECAR)) unlinkSync(SIDECAR);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
