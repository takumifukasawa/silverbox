/**
 * Milestone 4 verify: the GraphDoc op chain runs on the GPU and matches the
 * CPU reference implementations from the op registry. Opens the real ARW,
 * then: neutral graph = identity, exposure +1 EV and saturation 0 each match
 * cpuReferenceMean() (which executes the same chain on the CPU), and the
 * node editor + inspector UI drive the same parameters.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, readLook, rmLook, writeLookFixture } from './lib/testProject.mjs';
import { NUMBER_FIELD, focusNumber, numberField, readNumberText } from './lib/ui.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
const JPG_PATH = process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG';

// autosave (default on) persists looks across suite scripts — isolate
ensureTestProjectEnv();
rmLook(ARW_PATH);
rmLook(JPG_PATH);

// rgba16float chain passes + 8-bit readback quantization; means stay well
// inside 1/255 per channel (see verify-ms3).
const GPU_CPU_TOLERANCE = 1 / 255;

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

const app = await electron.launch({ args: [projectRoot] });
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.app-layout', { timeout: 15_000 });
  mkdirSync(join(projectRoot, 'test-artifacts'), { recursive: true });

  console.log('verify-ms4 (graph model):');
  const graph = await page.evaluate(() => window.__debug.graphState());
  check(
    'default graph is input → Develop → output',
    graph.nodes.map((n) => n.kind).join(',') === 'input,Develop,output' && graph.edges.length === 2,
    graph.nodes.map((n) => n.kind)
  );
  // React Flow draws an edge only once both of its nodes are measured, a few
  // frames after .app-layout is there; the check below decides either way.
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('.react-flow__node').length === 3 &&
        document.querySelectorAll('.react-flow__edge').length === 2,
      null, { timeout: 30_000 }
    )
    .catch(() => {});
  check(
    'React Flow renders 3 nodes and 2 edges',
    (await page.locator('.react-flow__node').count()) === 3 &&
      (await page.locator('.react-flow__edge').count()) === 2,
    { nodes: await page.locator('.react-flow__node').count(), edges: await page.locator('.react-flow__edge').count() }
  );

  console.log('verify-ms4 (neutral chain = identity):');
  // fire-and-forget so no evaluate stays in flight across the decode (see ms2)
  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, ARW_PATH);
  await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });

  const neutralGpu = await page.evaluate(() => window.__debug.readbackMean());
  const neutralCpu = await page.evaluate(() => window.__debug.cpuReferenceMean());
  check('neutral GPU matches CPU reference (within 1/255)', meansMatch(neutralGpu, neutralCpu), {
    neutralGpu,
    neutralCpu,
  });
  check(
    'neutral display is neither black nor blown out',
    neutralGpu && neutralGpu.r > 0.02 && neutralGpu.r < 0.98,
    neutralGpu
  );

  console.log('verify-ms4 (exposure +1 EV):');
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 1));
  const evGpu = await page.evaluate(() => window.__debug.readbackMean());
  const evCpu = await page.evaluate(() => window.__debug.cpuReferenceMean());
  check('+1 EV GPU matches CPU reference (within 1/255)', meansMatch(evGpu, evCpu), { evGpu, evCpu });
  check('+1 EV brightens the display', evGpu && neutralGpu && evGpu.g > neutralGpu.g + 0.05, {
    neutral: neutralGpu?.g,
    ev: evGpu?.g,
  });
  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'ms4-exposure.png') });

  console.log('verify-ms4 (saturation −100):');
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0));
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.saturation', -100));
  const satGpu = await page.evaluate(() => window.__debug.readbackMean());
  const satCpu = await page.evaluate(() => window.__debug.cpuReferenceMean());
  check('saturation −100 GPU matches CPU reference (within 1/255)', meansMatch(satGpu, satCpu), { satGpu, satCpu });
  check(
    'saturation −100 renders grayscale (channel means converge)',
    satGpu && Math.abs(satGpu.r - satGpu.g) < 0.01 && Math.abs(satGpu.b - satGpu.g) < 0.01,
    satGpu
  );
  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'ms4-grayscale.png') });
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.saturation', 0));

  console.log('verify-ms4 (inspector UI):');
  await page.locator('.react-flow__node[data-id="dev"]').click();
  const basicSection = page.locator('.inspector-section').filter({ hasText: 'Basic' }).first();
  const slider = basicSection.locator(NUMBER_FIELD).nth(2); // Temp, Tint, then Exposure
  check(
    'clicking the Develop node shows the Basic sliders',
    (await basicSection.locator(NUMBER_FIELD).count()) === 10,
    await basicSection.locator(NUMBER_FIELD).count()
  );

  await focusNumber(slider);
  await page.keyboard.press('ArrowUp');
  const evAfterKey = await page.evaluate(
    () => window.__debug.graphState().nodes.find((n) => n.id === 'dev')?.develop?.basic?.ev
  );
  check('arrow key on the slider updates the graph param', evAfterKey === 0.01, evAfterKey);
  check(
    'inspector number input shows the updated value',
    (await readNumberText(basicSection.locator('.param-row').nth(2))) === '0.01',
    await readNumberText(basicSection.locator('.param-row').nth(2))
  );

  // One press and one click on ▸ / ◂ = the row's own step (docs/spec/vernia-ui.md, common 3),
  // whatever 1 % of the range is: more than the step (Contrast) or less than half of it (Radius).
  const develop = (path) =>
    page.evaluate(
      (p) => p.split('.').reduce((o, k) => o?.[k], window.__debug.graphState().nodes.find((n) => n.id === 'dev')?.develop),
      path
    );
  for (const [label, path, start, step] of [
    ['Contrast', 'basic.contrast', 0, 1],
    ['Radius', 'detail.sharpen.radius', 1, 0.1],
    ['Grain Size', 'effects.grainSize', 1.5, 0.1],
  ]) {
    await page.evaluate(([p, v]) => window.__debug.updateNodeParam('dev', p, v), [path, start]);
    const row = page.locator('.param-row').filter({ has: page.getByText(label, { exact: true }) }).first();
    const got = [];
    await focusNumber(row);
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowDown']) {
      await page.keyboard.press(key);
      got.push(await develop(path));
    }
    await numberField(row).hover();
    for (const side of ['inc', 'inc', 'dec']) {
      await row.locator(`.vn-num-step[data-side="${side}"]`).click();
      got.push(await develop(path));
    }
    const want = [1, 0, -1, 0, 1, 0].map((n) => start + n * step);
    check(`${label}: ↑ ↓ and ▸ ◂ move by ${step}`, got.every((v, i) => Math.abs(v - want[i]) < 1e-9), { got, want });
    await page.evaluate(([p, v]) => window.__debug.updateNodeParam('dev', p, v), [path, start]);
  }
  {
    // the log row: one press was a thousandth of its length (1/1000 of ln(50000 / 2000))
    await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.temp', 5500));
    await focusNumber(basicSection.locator('.param-row').nth(0));
    await page.keyboard.press('ArrowUp');
    const up = await develop('basic.temp');
    await page.keyboard.press('ArrowDown');
    const down = await develop('basic.temp');
    const pos = (v) => (1000 * Math.log(v / 2000)) / Math.log(25);
    check('Temp: ↑ ↓ move by one thousandth of the row', Math.round(pos(up)) === Math.round(pos(5500)) + 1 && Math.round(pos(down)) === Math.round(pos(5500)), { up, down });
  }

  console.log('verify-ms4 (item 1, round-12 fix pack — fitView reframes on image switch):');
  // "開くRAWによってはノードが何も表示されない？" — a look whose nodes sit at
  // coordinates far from whatever pan/zoom the PREVIOUS photo's graph left
  // behind renders with every node off-screen, because NodeEditorPanel never
  // remounts across image switches and React Flow's `fitView` prop only
  // frames the graph once, at mount. Seed a fixture look for a SECOND file
  // (JPG_PATH) with nodes positioned far outside the default viewport
  // established by ARW_PATH above, open it, and assert every node DOM
  // element ends up back inside the editor pane — proving the imagePath-
  // change effect actually re-fit the view.
  const nowIso = new Date().toISOString();
  const farAwayDoc = {
    schemaVersion: 4,
    createdAt: nowIso,
    updatedAt: nowIso,
    graph: {
      nodes: [
        { id: 'in', type: 'input', position: { x: 3000, y: 3000 } },
        { id: 'dev', type: 'Develop', position: { x: 3300, y: 3000 } },
        { id: 'out', type: 'output', position: { x: 3600, y: 3000 } },
      ],
      edges: [
        { id: 'e1', from: 'in', to: 'dev' },
        { id: 'e2', from: 'dev', to: 'out' },
      ],
    },
  };
  // Interactive open: this fixture must land in the active project's
  // looks/, not next to JPG_PATH — writeLookFixture is the project-model
  // equivalent of the old writeFileSync(JPG_PATH + '.silverbox.json', …).
  writeLookFixture(JPG_PATH, farAwayDoc);

  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, JPG_PATH);
  await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });
  // let the resync effect land the new nodes and the fitView-consuming
  // effect run its requestAnimationFrame before measuring
  await page.waitForTimeout(300);

  const paneBox = await page.locator('.node-editor').boundingBox();
  const nodeBoxes = [];
  for (const loc of await page.locator('.react-flow__node').all()) {
    nodeBoxes.push(await loc.boundingBox());
  }
  const intersects = (a, b) =>
    a && b && a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  check(
    'far-away sidecar node positions are reframed inside the editor pane after switching images',
    nodeBoxes.length === 3 && nodeBoxes.every((nb) => intersects(nb, paneBox)),
    { paneBox, nodeBoxes }
  );

  console.log('verify-ms4 (Arrange — undoable auto-layout command, node-editor-ux.md):');
  // Still on JPG_PATH's far-away fixture doc from the fitView check above
  // (in/dev/out at x=3000/3300/3600) — a clean, big delta to prove Arrange
  // actually WRITES new positions rather than just reprojecting them.
  const posOf = (g, id) => g.nodes.find((n) => n.id === id).position;
  const graphBeforeArrange = await page.evaluate(() => window.__debug.graphState());
  const posBeforeArrange = { in: posOf(graphBeforeArrange, 'in'), dev: posOf(graphBeforeArrange, 'dev'), out: posOf(graphBeforeArrange, 'out') };

  const arrangeButton = page.locator('[data-testid="node-editor-arrange"]');
  await arrangeButton.scrollIntoViewIfNeeded();
  await arrangeButton.click();

  const graphAfterArrange = await page.evaluate(() => window.__debug.graphState());
  const posAfterArrange = { in: posOf(graphAfterArrange, 'in'), dev: posOf(graphAfterArrange, 'dev'), out: posOf(graphAfterArrange, 'out') };
  check(
    'Arrange moves every stored node position (not view-only anymore)',
    posAfterArrange.in.x !== posBeforeArrange.in.x &&
      posAfterArrange.dev.x !== posBeforeArrange.dev.x &&
      posAfterArrange.out.x !== posBeforeArrange.out.x,
    { posBeforeArrange, posAfterArrange }
  );
  check(
    'the new positions flow left-to-right, monotonically (nodeAutoLayout.test.ts\'s own invariant, exercised end-to-end)',
    posAfterArrange.in.x < posAfterArrange.dev.x && posAfterArrange.dev.x < posAfterArrange.out.x,
    posAfterArrange
  );

  const undoStackAfterArrange = await page.evaluate(() => window.__debug.undoStackState());
  check(
    'Arrange pushed exactly one \'arrange\' undo entry',
    undoStackAfterArrange.undo.at(-1)?.kind === 'arrange',
    undoStackAfterArrange.undo.at(-1)
  );
  check('the doc is dirty right after Arrange (real mutation, not a view-only toggle)', await page.evaluate(() => window.__debug.graphDirty()), null);

  await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
  const savedLook = readLook(JPG_PATH);
  const savedPos = (id) => savedLook.graph.nodes.find((n) => n.id === id).position;
  check(
    'autosave persists the arranged positions to the look file on disk',
    savedPos('in').x === posAfterArrange.in.x &&
      savedPos('dev').x === posAfterArrange.dev.x &&
      savedPos('out').x === posAfterArrange.out.x,
    { onDisk: savedLook.graph.nodes.map((n) => n.position), posAfterArrange }
  );

  console.log('verify-ms4 (Arrange — idempotent re-click):');
  const undoLenBeforeReclick = undoStackAfterArrange.undo.length;
  await arrangeButton.click();
  const undoStackAfterReclick = await page.evaluate(() => window.__debug.undoStackState());
  const graphAfterReclick = await page.evaluate(() => window.__debug.graphState());
  check(
    're-clicking Arrange on an already-arranged graph pushes NO new undo entry (idempotent)',
    undoStackAfterReclick.undo.length === undoLenBeforeReclick,
    { before: undoLenBeforeReclick, after: undoStackAfterReclick.undo.length }
  );
  check(
    're-clicking Arrange leaves positions untouched',
    posOf(graphAfterReclick, 'dev').x === posAfterArrange.dev.x && posOf(graphAfterReclick, 'dev').y === posAfterArrange.dev.y,
    { before: posAfterArrange.dev, after: posOf(graphAfterReclick, 'dev') }
  );
  check(
    're-clicking Arrange does not mark the doc dirty (true no-op, not just a no-op undo entry)',
    !(await page.evaluate(() => window.__debug.graphDirty())),
    null
  );

  console.log('verify-ms4 (Arrange — ⌘Z restores the exact previous hand-placed positions, redo re-applies):');
  await page.keyboard.press('Meta+z');
  await page.waitForFunction(
    (expected) => window.__debug.graphState().nodes.find((n) => n.id === 'in')?.position.x === expected,
    posBeforeArrange.in.x,
    { timeout: 5_000 }
  );
  const graphAfterUndo = await page.evaluate(() => window.__debug.graphState());
  check(
    '⌘Z restores the exact pre-Arrange positions (in/dev/out)',
    posOf(graphAfterUndo, 'in').x === posBeforeArrange.in.x &&
      posOf(graphAfterUndo, 'in').y === posBeforeArrange.in.y &&
      posOf(graphAfterUndo, 'dev').x === posBeforeArrange.dev.x &&
      posOf(graphAfterUndo, 'dev').y === posBeforeArrange.dev.y &&
      posOf(graphAfterUndo, 'out').x === posBeforeArrange.out.x &&
      posOf(graphAfterUndo, 'out').y === posBeforeArrange.out.y,
    { posBeforeArrange, graphAfterUndo: graphAfterUndo.nodes.map((n) => ({ id: n.id, position: n.position })) }
  );

  await page.locator('[data-testid="redo-button"]').scrollIntoViewIfNeeded();
  await page.locator('[data-testid="redo-button"]').click();
  await page.waitForFunction(
    (expected) => window.__debug.graphState().nodes.find((n) => n.id === 'in')?.position.x === expected,
    posAfterArrange.in.x,
    { timeout: 5_000 }
  );
  const graphAfterRedo = await page.evaluate(() => window.__debug.graphState());
  check(
    'redo re-applies the arranged positions exactly',
    posOf(graphAfterRedo, 'dev').x === posAfterArrange.dev.x && posOf(graphAfterRedo, 'dev').y === posAfterArrange.dev.y,
    { posAfterArrange, graphAfterRedo: graphAfterRedo.nodes.map((n) => ({ id: n.id, position: n.position })) }
  );

  console.log('verify-ms4 (Arrange — nodes remain fully draggable afterward, no more view-only mode):');
  const devNodeAfterArrange = page.locator('.react-flow__node[data-id="dev"]');
  const devBoxBefore = await devNodeAfterArrange.boundingBox();
  const dragDx = 80;
  const dragDy = 30;
  await page.mouse.move(devBoxBefore.x + devBoxBefore.width / 2, devBoxBefore.y + devBoxBefore.height / 2);
  await page.mouse.down();
  await page.mouse.move(devBoxBefore.x + devBoxBefore.width / 2 + dragDx, devBoxBefore.y + devBoxBefore.height / 2 + dragDy, { steps: 10 });
  await page.mouse.up();
  const devPosAfterDrag = await page.evaluate(() => window.__debug.graphState().nodes.find((n) => n.id === 'dev').position);
  check(
    'a plain drag still moves the node after Arrange (draggable, no view-only suppression left)',
    devPosAfterDrag.x !== posAfterArrange.dev.x || devPosAfterDrag.y !== posAfterArrange.dev.y,
    { before: posAfterArrange.dev, after: devPosAfterDrag }
  );

  console.log('screenshots: test-artifacts/ms4-exposure.png, ms4-grayscale.png');
} finally {
  await app.close();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
