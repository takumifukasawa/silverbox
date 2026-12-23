/**
 * Node-editor selection and navigation verify (docs/spec/features-next.md D,
 * items 1, 2, 3 and 7). Everything under test is driven by real mouse and
 * keyboard input; the store is only read, except to set up a parameter edit.
 *
 *  1. Left drag on empty space draws a selection box; right drag pans, from
 *     empty space and from a node; a right click changes nothing; the wheel
 *     zooms; Space still fits the preview.
 *  2. The selection survives a thumbnail refresh, a parameter change and
 *     undo. Group move (by a node, by the frame), group delete and group
 *     bypass are one undo each. Undeletable nodes stay. Delete goes to the
 *     node or wire before the filmstrip. The Inspector shows the last clicked
 *     node.
 *  3. The Fit button and `F` frame the selection, else everything; `F` only
 *     after a press inside the editor.
 *  7. The hint line is there, also in the smallest window.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, rmLook, writeLookFixture } from './lib/testProject.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
const JPG_PATH = process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG';
const ARTIFACTS = join(projectRoot, 'test-artifacts');

// autosave (default on) persists looks across suite scripts — isolate
ensureTestProjectEnv();
rmLook(ARW_PATH);
rmLook(JPG_PATH);

const now = new Date().toISOString();
// Two outputs, so one is deletable and "the last output" is a real case.
writeLookFixture(JPG_PATH, {
  schemaVersion: 4,
  createdAt: now,
  updatedAt: now,
  graph: {
    nodes: [
      { id: 'in', type: 'input', position: { x: 0, y: 0 } },
      { id: 'dev', type: 'Develop', position: { x: 260, y: 0 } },
      { id: 'exp', type: 'exposure', position: { x: 460, y: 0 }, params: { ev: 0 } },
      { id: 'out', type: 'output', position: { x: 660, y: 0 } },
      { id: 'out2', type: 'output', position: { x: 660, y: 140 } },
    ],
    edges: [
      { id: 'e1', from: 'in', to: 'dev' },
      { id: 'e2', from: 'dev', to: 'exp' },
      { id: 'e3', from: 'exp', to: 'out' },
      { id: 'e4', from: 'dev', to: 'out2' },
    ],
  },
});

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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const app = await electron.launch({ args: [projectRoot] });
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.app-layout', { timeout: 15_000 });
  mkdirSync(ARTIFACTS, { recursive: true });

  const open = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(
      (p) => window.__storeForVerify.getState().imagePath === p && window.__debug.imageState().status === 'ready',
      path,
      { timeout: 120_000 }
    );
  };
  // Two photos in the playlist, for the Delete-precedence checks.
  await open(ARW_PATH);
  await open(JPG_PATH);
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 5, { timeout: 10_000 });

  const settle = () => page.waitForTimeout(150);
  const node = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
  const box = (id) => node(id).boundingBox();
  const mid = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  /** What the user sees as selected. */
  const selected = () =>
    page.evaluate(() => ({
      nodes: [...document.querySelectorAll('.react-flow__node.selected')].map((n) => n.dataset.id).sort(),
      edges: [...document.querySelectorAll('.react-flow__edge.selected')].map((e) => e.dataset.id).sort(),
    }));
  const selectedNodes = async () => (await selected()).nodes;
  const view = () => page.evaluate(() => document.querySelector('.react-flow__viewport').style.transform);
  /** How far a gesture moved the view, in px. */
  const viewShift = async (gesture) => {
    const parse = (s) => /translate\((.+?)px, (.+?)px\)/.exec(s).slice(1).map(Number);
    const a = parse(await view());
    await gesture();
    await settle();
    const b = parse(await view());
    return [Math.round(b[0] - a[0]), Math.round(b[1] - a[1])];
  };
  const undoLen = () => page.evaluate(() => window.__debug.undoStackState().undo.length);
  const undoTop = () => page.evaluate(() => window.__debug.undoStackState().undo.at(-1)?.label);
  const graph = () => page.evaluate(() => window.__debug.graphState());
  const ids = async () => (await graph()).nodes.map((n) => n.id).sort();
  const positions = async () => Object.fromEntries((await graph()).nodes.map((n) => [n.id, n.position]));
  const primary = () => page.evaluate(() => window.__storeForVerify.getState().selectedNodeId);
  const inspectorTitle = () => page.locator('.inspector-title').first().textContent();
  const photoCount = () => page.evaluate(() => window.__debug.projectState().photoCount);
  const drag = async (from, to, { button = 'left', release = true } = {}) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button });
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
    await page.mouse.move(to.x, to.y, { steps: 6 });
    if (release) await page.mouse.up({ button });
  };
  /** Corners of a box just around the given nodes, both on empty space. */
  const around = async (...nodeIds) => {
    const bs = await Promise.all(nodeIds.map(box));
    const pad = 12;
    return [
      { x: Math.min(...bs.map((b) => b.x)) - pad, y: Math.min(...bs.map((b) => b.y)) - pad },
      { x: Math.max(...bs.map((b) => b.x + b.width)) + pad, y: Math.max(...bs.map((b) => b.y + b.height)) + pad },
    ];
  };
  const boxSelect = async (...nodeIds) => {
    const [a, b] = await around(...nodeIds);
    await drag(a, b);
    await settle();
  };
  const editor = await page.locator('.node-editor').boundingBox();
  const empty = { x: editor.x + 30, y: editor.y + 30 };
  const clickEmpty = async () => {
    await page.mouse.click(empty.x, empty.y);
    await settle();
  };
  const undo = async () => {
    await page.keyboard.press('Meta+z');
    await settle();
  };

  console.log('verify-nodeeditor-ux (1. box select, pan):');
  await settle();
  {
    const [a, b] = await around('dev', 'exp');
    const shift = await viewShift(() => drag(a, b, { release: false }));
    check('a left drag on empty space draws a selection box', (await page.locator('.react-flow__selection').count()) === 1, null);
    await page.screenshot({ path: join(ARTIFACTS, 'nodeeditor-ux-box.png') });
    await page.mouse.up();
    await settle();
    check('the box selects exactly the nodes inside it', same(await selectedNodes(), ['dev', 'exp']), await selected());
    // a few px, not zero: the view creeps while the pointer is near the panel's edge
    check('a left drag does not pan', Math.max(...shift.map(Math.abs)) <= 5, { shift, drag: [b.x - a.x, b.y - a.y] });
    await page.screenshot({ path: join(ARTIFACTS, 'nodeeditor-ux-selected.png') });
  }
  {
    const n = await undoLen();
    const d1 = await viewShift(() => drag(empty, { x: empty.x + 60, y: empty.y + 20 }, { button: 'right' }));
    check('a right drag on empty space pans by the drag', Math.abs(d1[0] - 60) <= 2 && Math.abs(d1[1] - 20) <= 2, d1);
    const c = mid(await box('dev'));
    const d2 = await viewShift(() => drag(c, { x: c.x - 60, y: c.y - 20 }, { button: 'right' }));
    check('a right drag that starts on a node pans too', Math.abs(d2[0] + 60) <= 2 && Math.abs(d2[1] + 20) <= 2, d2);
    check('panning keeps the selection and moves no node', same(await selectedNodes(), ['dev', 'exp']) && (await undoLen()) === n, await selected());
    const d3 = await viewShift(async () => {
      await page.mouse.click(empty.x, empty.y, { button: 'right' });
      const p = mid(await box('out'));
      await page.mouse.click(p.x, p.y, { button: 'right' });
    });
    check('a right click without a drag changes neither view nor selection', same(d3, [0, 0]) && same(await selectedNodes(), ['dev', 'exp']), {
      d3,
      sel: await selected(),
    });
  }
  {
    const before = await view();
    await page.mouse.move(empty.x, empty.y);
    await page.mouse.wheel(0, 60);
    await settle();
    const after = await view();
    check('the wheel still zooms', after !== before && !after.endsWith(before.split(' ').at(-1)), { before, after });
    await page.mouse.wheel(0, -60);
    await settle();
  }
  {
    await page.locator('[data-testid="view-100"]').click();
    await boxSelect('exp');
    const zoomed = await page.evaluate(() => window.__debug.canvasView().mode);
    const before = await view();
    await page.keyboard.press('Space');
    const fitted = await page
      .waitForFunction(() => window.__debug.canvasView().mode === 'fit', { timeout: 2_000 })
      .then(() => true, () => false);
    check('Space right after a box select still fits the preview', zoomed !== 'fit' && fitted && (await view()) === before, { zoomed, fitted });
  }

  console.log('verify-nodeeditor-ux (2. the selection survives):');
  await boxSelect('dev', 'exp');
  {
    const thumb = () => page.evaluate(() => window.__storeForVerify.getState().nodeThumbs.dev);
    const before = await thumb();
    await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 1));
    await settle();
    check('… a parameter change', same(await selectedNodes(), ['dev', 'exp']), await selected());
    await page.waitForFunction((t) => window.__storeForVerify.getState().nodeThumbs.dev !== t, before, { timeout: 15_000 });
    await settle();
    check('… a thumbnail refresh', same(await selectedNodes(), ['dev', 'exp']), await selected());
    await undo();
    check('… undo', same(await selectedNodes(), ['dev', 'exp']) && (await graph()).nodes.find((x) => x.id === 'dev').develop?.basic?.ev !== 1, await selected());
  }

  console.log('verify-nodeeditor-ux (2. group move):');
  const checkGroupMove = async (what, grab) => {
    await boxSelect('dev', 'exp');
    const before = await positions();
    const n = await undoLen();
    const from = await grab();
    await drag(from, { x: from.x + 40, y: from.y + 30 });
    await settle();
    const after = await positions();
    const delta = (id) => [after[id].x - before[id].x, after[id].y - before[id].y].map((v) => Math.round(v));
    check(
      `dragging ${what} moves the whole selection and nothing else`,
      delta('dev')[0] > 0 && delta('dev')[1] > 0 && same(delta('dev'), delta('exp')) && same(before.in, after.in) && same(before.out, after.out),
      { dev: delta('dev'), exp: delta('exp') }
    );
    check('… as one undo entry', (await undoLen()) === n + 1 && (await undoTop()) === 'Move nodes', { n, now: await undoLen(), top: await undoTop() });
    check('… and the group stays selected', same(await selectedNodes(), ['dev', 'exp']), await selected());
    await undo();
    check('… one undo puts every node back', same(await positions(), before), await positions());
  };
  await checkGroupMove('one of the nodes', async () => {
    const b = await box('dev');
    return { x: b.x + b.width / 2, y: b.y + b.height - 6 };
  });
  await checkGroupMove('the frame between the nodes', async () => {
    const [d, e] = [await box('dev'), await box('exp')];
    // above the wire that runs through the middle
    return { x: (d.x + d.width + e.x) / 2, y: d.y + 6 };
  });
  {
    await clickEmpty();
    const before = await positions();
    const from = mid(await box('exp'));
    await drag({ x: from.x, y: from.y + 14 }, { x: from.x + 30, y: from.y + 34 });
    await settle();
    check('dragging an unselected node selects it and moves only it', same(await selectedNodes(), ['exp']) && same((await positions()).dev, before.dev), await selected());
    check('… and the Inspector shows it', (await primary()) === 'exp', await primary());
    await undo();
  }

  console.log('verify-nodeeditor-ux (2. Inspector, bypass):');
  const clickNode = async (id, opts) => {
    // the label, below the thumbnail with its two buttons
    const b = await box(id);
    await node(id).click({ position: { x: b.width / 2, y: b.height - 8 }, ...opts });
    await settle();
  };
  await clickNode('dev');
  const devTitle = await inspectorTitle();
  await clickNode('exp', { modifiers: ['Meta'] });
  const expTitle = await inspectorTitle();
  check('⌘-click adds a node and the Inspector follows the last click', same(await selectedNodes(), ['dev', 'exp']) && (await primary()) === 'exp' && expTitle !== devTitle, {
    sel: await selected(),
    devTitle,
    expTitle,
  });
  await clickNode('dev');
  check('a click on a member keeps the group and shows that node', same(await selectedNodes(), ['dev', 'exp']) && (await inspectorTitle()) === devTitle, {
    sel: await selected(),
    title: await inspectorTitle(),
  });
  await boxSelect('dev', 'exp');
  check('a new box around the shown node keeps showing it', (await primary()) === 'dev', await primary());
  {
    const disabled = async () => (await graph()).nodes.filter((n) => n.disabled).map((n) => n.id).sort();
    await boxSelect('in', 'dev', 'exp');
    const n = await undoLen();
    await page.keyboard.press('m');
    await settle();
    check('`m` bypasses every selected node that can be bypassed', same(await disabled(), ['dev', 'exp']), await disabled());
    check('… as one undo entry', (await undoLen()) === n + 1, { n, now: await undoLen() });
    await undo();
    check('… one undo re-enables them all', same(await disabled(), []), await disabled());
  }
  {
    await clickEmpty();
    await clickNode('dev');
    await clickNode('exp', { modifiers: ['Alt'] });
    check(
      '⌥-click inspects a node without selecting it',
      same(await selectedNodes(), ['dev']) && (await page.evaluate(() => window.__storeForVerify.getState().inspectNodeId)) === 'exp',
      await selected()
    );
    await clickNode('exp', { modifiers: ['Alt'] });
  }
  {
    await boxSelect('dev', 'exp');
    const [d, e] = [await box('dev'), await box('exp')];
    await page.mouse.click((d.x + d.width + e.x) / 2, d.y + 6);
    await settle();
    check('a click between the nodes of the frame clears the selection', same(await selectedNodes(), []) && (await primary()) === null, await selected());
    check('… and removes the frame', (await page.locator('.react-flow__nodesselection-rect').count()) === 0, null);
  }

  console.log('verify-nodeeditor-ux (2. Delete):');
  const photos = await photoCount();
  check('setup: two photos in the project', photos === 2, photos);
  const allIds = await ids();
  const allEdges = (await graph()).edges;
  {
    await boxSelect('in');
    const n = await undoLen();
    await page.keyboard.press('Backspace');
    await settle();
    check('Delete with only the input selected changes nothing, its wire included', same((await graph()).edges, allEdges) && same(await ids(), allIds) && (await undoLen()) === n, await ids());
    check('… and leaves the photo in the project', (await photoCount()) === photos, await photoCount());
  }
  {
    // one gesture for all five nodes: the empty corners of the graph
    await boxSelect('in', 'dev', 'exp', 'out', 'out2');
    check('setup: every node selected', same(await selectedNodes(), allIds), await selected());
    const n = await undoLen();
    await page.keyboard.press('Backspace');
    await settle();
    const left = await ids();
    check('Delete with everything selected leaves the input and one output', left.length === 2 && left.includes('in') && left.some((id) => id.startsWith('out')), left);
    check('… the survivors stay selected', same(await selectedNodes(), left), await selected());
    check('… as one undo entry', (await undoLen()) === n + 1, { n, now: await undoLen() });
    await undo();
    check('… one undo brings every node and wire back', same(await ids(), allIds) && same((await graph()).edges, allEdges), await graph());
    check('… and they are drawn', (await page.locator('.react-flow__node').count()) === 5, await page.locator('.react-flow__node').count());
  }
  const pickOtherPhoto = async () => {
    // ⌘-click the photo that is not open: a filmstrip multi-selection
    await page.locator('[data-testid="filmstrip-cell"]:not(.filmstrip-cell--current)').first().click({ modifiers: ['Meta'] });
    await settle();
    return page.evaluate(() => window.__storeForVerify.getState().filmstripSelection.length);
  };
  {
    await clickNode('exp');
    const picked = await pickOtherPhoto();
    await page.keyboard.press('Backspace');
    await settle();
    check('with a node and photos selected, Delete takes the node', picked === 1 && !(await ids()).includes('exp') && (await photoCount()) === photos, {
      picked,
      ids: await ids(),
      photos: await photoCount(),
    });
    await undo();
    await clickEmpty();
  }
  {
    const wire = await page.evaluate(() => {
      const path = document.querySelector('.react-flow__edge[data-id="e1"] path');
      const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
      return { x: p.x, y: p.y };
    });
    await page.mouse.click(wire.x, wire.y);
    await settle();
    check('a click selects a wire', same(await selected(), { nodes: [], edges: ['e1'] }), await selected());
    await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.5));
    await settle();
    check('… and the wire stays selected through a parameter change', same((await selected()).edges, ['e1']), await selected());
    await undo();
    const picked = await page.evaluate(() => window.__storeForVerify.getState().filmstripSelection.length);
    if (picked === 0) await pickOtherPhoto();
    await page.keyboard.press('Delete');
    await settle();
    check('with a wire and photos selected, Delete takes the wire', !(await graph()).edges.some((e) => e.id === 'e1') && (await photoCount()) === photos, {
      edges: (await graph()).edges.map((e) => e.id),
      photos: await photoCount(),
    });
    await undo();
    check('… undo brings it back', same((await graph()).edges, allEdges), (await graph()).edges);
  }
  await page.keyboard.press('Escape');

  console.log('verify-nodeeditor-ux (3. fit):');
  const fitButton = page.locator('[data-testid="node-editor-fit"]');
  const inside = async (id) => {
    const b = await box(id);
    return b.x >= editor.x && b.y >= editor.y && b.x + b.width <= editor.x + editor.width && b.y + b.height <= editor.y + editor.height;
  };
  const allInside = async () => (await Promise.all(allIds.map(inside))).every(Boolean);
  const panAway = async () => {
    // from the left edge to the right edge, twice: past the last node
    for (let i = 0; i < 2; i++) await drag(empty, { x: editor.x + editor.width - 20, y: empty.y }, { button: 'right' });
    await settle();
  };
  await clickEmpty();
  await panAway();
  check('setup: the graph is out of view', !(await allInside()), null);
  check('the button reads "Fit all" with nothing selected', (await fitButton.textContent()) === 'Fit all', await fitButton.textContent());
  await fitButton.click();
  await settle();
  check('the button brings every node into view', await allInside(), null);
  await panAway();
  await page.keyboard.press('f');
  await settle();
  check('`F` does the same', await allInside(), null);
  {
    await boxSelect('dev', 'exp');
    check('the button reads "Fit selection" with nodes selected', (await fitButton.textContent()) === 'Fit selection', await fitButton.textContent());
    await panAway();
    await page.keyboard.press('f');
    await settle();
    const [d, e] = [await box('dev'), await box('exp')];
    const center = (Math.min(d.x, e.x) + Math.max(d.x + d.width, e.x + e.width)) / 2;
    check('`F` centres the selected nodes', (await inside('dev')) && (await inside('exp')) && Math.abs(center - (editor.x + editor.width / 2)) < 3, {
      center,
      want: editor.x + editor.width / 2,
    });
    check('… and keeps the selection', same(await selectedNodes(), ['dev', 'exp']), await selected());
  }
  {
    await panAway();
    const canvas = await page.locator('.canvas-viewport').boundingBox();
    const before = await view();
    await page.mouse.click(canvas.x + 10, canvas.y + 10);
    await page.keyboard.press('f');
    await settle();
    check('`F` does nothing when the last press was outside the editor', (await view()) === before, { before, after: await view() });
    await page.mouse.click(empty.x, empty.y, { button: 'right' });
    await page.keyboard.press('f');
    await settle();
    check('… and works again after a press inside', (await view()) !== before, await view());
  }

  console.log('verify-nodeeditor-ux (another photo):');
  {
    await boxSelect('dev', 'exp');
    await open(ARW_PATH);
    await settle();
    check('opening another photo clears the selection, though its node ids repeat', same(await selected(), { nodes: [], edges: [] }), await selected());
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(400);
    check('with nothing selected in the graph, Delete removes the photo as before', (await photoCount()) === photos - 1, await photoCount());
    await page.locator('body').press('Meta+z');
    await page.waitForFunction((n) => window.__debug.projectState().photoCount === n, photos, { timeout: 20_000 });
    await page.waitForFunction(() => window.__debug.imageState().status === 'ready', { timeout: 120_000 });
  }

  console.log('verify-nodeeditor-ux (7. hint line):');
  {
    const hint = page.locator('[data-testid="node-editor-hint"]');
    const fits = () =>
      hint.evaluate((el) => {
        const h = el.getBoundingClientRect();
        const c = document.querySelector('.node-editor-controls').getBoundingClientRect();
        return { text: el.textContent, clipped: el.scrollWidth > el.clientWidth, overlaps: h.right > c.left, height: h.height };
      });
    const ok = (f) => /select/i.test(f.text) && /right-drag/i.test(f.text) && !f.clipped && !f.overlaps && f.height < 24;
    const wide = await fits();
    check('one line tells how to box-select and pan', ok(wide), wide);
    await page.screenshot({ path: join(ARTIFACTS, 'nodeeditor-ux-hint.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 700));
    await page.waitForTimeout(500);
    const narrow = await fits();
    check('… also in a narrow window', ok(narrow), narrow);
    await page.screenshot({ path: join(ARTIFACTS, 'nodeeditor-ux-narrow.png') });
  }
} finally {
  await app.close();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
