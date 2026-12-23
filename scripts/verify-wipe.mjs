/**
 * Wipe compare (docs/spec/features-next-3.md W1): the compare pack's second
 * layout, one draggable vertical divider — left of it shows Before (or Mode B's
 * picked output), right of it the current edit. Checked on the composited
 * screen pixels (screenshot region means), since the clip is CSS: each side is
 * compared with a reference shot of the single-pane view (A/B for Before).
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, rmLook } from './lib/testProject.mjs';
import { chooseSegment, readSegment } from './lib/ui.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';

// autosave (default on) persists sidecars across suite scripts — isolate
ensureTestProjectEnv();
rmLook(ARW_PATH);
/** 8-bit screen levels: compositor rounding between the two layouts. */
const TOLERANCE = 1.5;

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

const match = (a, b) => Math.abs(a.r - b.r) < TOLERANCE && Math.abs(a.g - b.g) < TOLERANCE && Math.abs(a.b - b.b) < TOLERANCE;
const differ = (a, b) => Math.abs(a.g - b.g) > 10;

const app = await electron.launch({ args: [projectRoot] });
const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });
  mkdirSync(join(projectRoot, 'test-artifacts'), { recursive: true });

  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, ARW_PATH);
  await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });

  const settle = () => page.waitForTimeout(500);
  const setEv = async (ev) => {
    await page.evaluate((v) => window.__debug.updateNodeParam('dev', 'basic.ev', v), ev);
    await settle();
  };
  const viewportBox = () => page.locator('.canvas-viewport').boundingBox();

  /** Mean screen colour of a horizontal span (fractions of the viewport width), in the middle band (clear of badges and panels). */
  const spanMean = async (from, to) => {
    const vp = await viewportBox();
    const clip = {
      x: Math.round(vp.x + vp.width * from),
      y: Math.round(vp.y + vp.height * 0.4),
      width: Math.round(vp.width * (to - from)),
      height: Math.round(vp.height * 0.2),
    };
    const png = (await page.screenshot({ clip })).toString('base64');
    return page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
      }
      const n = data.length / 4;
      return { r: r / n, g: g / n, b: b / n };
    }, png);
  };
  // the spans every state is sampled at: A | 0.3 | B | 0.5 | C
  const SPANS = [[0.2, 0.27], [0.35, 0.45], [0.55, 0.65]];
  const spans = async () => {
    const out = [];
    for (const [a, b] of SPANS) out.push(await spanMean(a, b));
    return out;
  };
  /** Single-pane reference shots of the current edit and of Before (the A/B toggle). */
  const references = async () => {
    await settle();
    const current = await spans();
    await page.locator('[data-testid="view-before"]').click();
    await settle();
    const before = await spans();
    await page.locator('[data-testid="view-before"]').click();
    await settle();
    return { current, before };
  };

  const divider = page.locator('[data-testid="wipe-divider"]');
  const dividerFraction = async () => {
    const vp = await viewportBox();
    const box = await divider.boundingBox();
    return (box.x + box.width / 2 - vp.x) / vp.width;
  };
  const dragDividerTo = async (fraction) => {
    const vp = await viewportBox();
    const box = await divider.boundingBox();
    const y = vp.y + vp.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(vp.x + vp.width * fraction, y, { steps: 6 });
    await page.mouse.up();
    await settle();
  };
  const compareOn = async () => {
    await page.locator('[data-testid="compare-toggle"]').click();
    await page.waitForFunction(() => window.__debug.compareState().mode === true, null, { timeout: 30_000 });
  };
  const layout = page.locator('[data-testid="compare-layout"]');

  console.log('verify-wipe (1. left of the divider is Before, right is the current edit):');
  await setEv(2);
  const ref = await references();
  check('setup: Before and current differ in every sampled span', ref.current.every((c, i) => differ(c, ref.before[i])), ref);

  await compareOn();
  check('compare starts in the two-pane layout', (await readSegment(layout)) === 'split', await readSegment(layout));
  check('no divider in the two-pane layout', (await divider.count()) === 0, await divider.count());
  await chooseSegment(layout, 'wipe');
  await settle();
  const fullWidth = (await viewportBox()).width;
  const paneWidth = (await page.locator('[data-testid="compare-pane"]').boundingBox()).width;
  check('wipe overlays the compare pane on the full-width main pane', Math.abs(fullWidth - paneWidth) < 1, { fullWidth, paneWidth });
  check('the divider starts in the middle', Math.abs((await dividerFraction()) - 0.5) < 0.01, await dividerFraction());
  let s = await spans();
  check('left spans show Before', match(s[0], ref.before[0]) && match(s[1], ref.before[1]), { s, before: ref.before });
  check('the right span shows the current edit', match(s[2], ref.current[2]), { s: s[2], current: ref.current[2] });
  const badgeBefore = await page.locator('[data-testid="compare-pane-badge"]').boundingBox();
  const badgeCurrent = await page.locator('[data-testid="compare-pane-badge-main"]').boundingBox();
  const dividerBox = await divider.boundingBox();
  const scopes = await page.locator('[data-testid="histogram"]').boundingBox();
  check(
    "'Before' badge sits left, 'Current' badge right of the divider",
    badgeBefore.x + badgeBefore.width < dividerBox.x && badgeCurrent.x > dividerBox.x,
    { badgeBefore, badgeCurrent, dividerBox }
  );
  check("the 'Current' badge is clear of the scopes panel", scopes !== null && badgeCurrent.x + badgeCurrent.width < scopes.x, {
    badgeCurrent,
    scopes,
  });

  console.log('verify-wipe (2. the boundary follows a drag):');
  const viewBefore = await page.locator('[data-testid="canvas-view-canvas"]').evaluate((el) => el.style.transform);
  await dragDividerTo(0.3);
  check('the divider moved to the pointer', Math.abs((await dividerFraction()) - 0.3) < 0.01, await dividerFraction());
  check(
    'dragging the divider does not pan the photo',
    (await page.locator('[data-testid="canvas-view-canvas"]').evaluate((el) => el.style.transform)) === viewBefore,
    viewBefore
  );
  s = await spans();
  check('the span left of the new position shows Before', match(s[0], ref.before[0]), { s: s[0], before: ref.before[0] });
  check('the spans right of it show the current edit', match(s[1], ref.current[1]) && match(s[2], ref.current[2]), { s, current: ref.current });

  console.log('verify-wipe (3. edits show on the right at once):');
  await setEv(-1);
  const edited = await spans();
  check('the right side changed with the edit', differ(edited[1], s[1]) && differ(edited[2], s[2]), { s, edited });
  check('the left side did not', match(edited[0], s[0]), { s: s[0], edited: edited[0] });

  console.log('verify-wipe (4. the left half still pans both canvases):');
  const vp = await viewportBox();
  const transforms = () =>
    page.evaluate(() =>
      ['canvas-view-canvas', 'compare-canvas'].map((id) => document.querySelector(`[data-testid="${id}"]`).style.transform)
    );
  const t0 = await transforms();
  await page.mouse.move(vp.x + vp.width * 0.15, vp.y + vp.height / 2);
  await page.mouse.down();
  await page.mouse.move(vp.x + vp.width * 0.15 + 40, vp.y + vp.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  const t1 = await transforms();
  check('dragging left of the divider pans, both canvases together', t1[0] !== t0[0] && t1[0] === t1[1], { t0, t1 });
  await page.locator('[data-testid="view-fit"]').click();
  await settle();

  console.log('verify-wipe (5. the position holds for the session; two panes stay available):');
  await page.keyboard.press('y');
  await page.waitForFunction(() => window.__debug.compareState().mode === false, null, { timeout: 30_000 });
  check('the divider goes away with compare', (await divider.count()) === 0, await divider.count());
  await page.keyboard.press('y');
  await page.waitForFunction(() => window.__debug.compareState().mode === true, null, { timeout: 30_000 });
  check('wipe and its position return', Math.abs((await dividerFraction()) - 0.3) < 0.01, await dividerFraction());
  await chooseSegment(layout, 'split');
  await settle();
  const main = await viewportBox();
  const pane = await page.locator('[data-testid="compare-pane"]').boundingBox();
  check('two-pane layout again: Before pane left of Current, no overlap', pane.x + pane.width <= main.x + 1, { pane, main });
  check('and no divider', (await divider.count()) === 0, await divider.count());

  console.log('verify-wipe (6. Mode B: the picked output on the left):');
  await page.locator('[data-testid="add-node-button"]').click();
  await page.locator('[data-testid="add-node-output"]').click();
  const second = await page.evaluate(() => window.__debug.graphState().nodes.find((n) => n.kind === 'output' && n.id !== 'out').id);
  await page.evaluate((id) => window.__debug.connectEdge('in', id), second);
  await setEv(2);
  // The dropdown can wrap the toolbar onto another row, which refits the photo,
  // so the single-pane references are shot with compare on and the divider at
  // the far left (nothing of the compare pane left showing).
  if (!(await page.evaluate(() => window.__debug.compareState().mode))) await compareOn();
  await chooseSegment(layout, 'wipe');
  await dragDividerTo(0);
  const outRef = await spans();
  await page.locator('[data-testid="output-selector"]').selectOption(second);
  await settle();
  const secondRef = await spans();
  await page.locator('[data-testid="output-selector"]').selectOption('out');
  await page.locator('[data-testid="compare-output-selector"]').selectOption(second);
  await dragDividerTo(0.5);
  check('setup: the two outputs differ on screen', differ(outRef[0], secondRef[0]), { out: outRef[0], second: secondRef[0] });
  s = await spans();
  check('left of the divider shows the picked output', match(s[0], secondRef[0]) && match(s[1], secondRef[1]), { s, second: secondRef });
  check('right of it the active output', match(s[2], outRef[2]), { s: s[2], out: outRef[2] });

  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'verify-wipe.png') });
  check('no page errors across the wipe verify checks', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
