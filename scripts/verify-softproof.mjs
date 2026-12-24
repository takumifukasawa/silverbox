/**
 * Soft proof and gamut warning (docs/spec/features-next-3.md W5).
 *
 *  1. Off: the canvas holds the pixels of the normal sRGB readback, and gets
 *     them back after a proof was on.
 *  2. The proofed pixels, read back in the proofed space, are the pixels of a
 *     PNG exported in that space, for a neutral and a saturated edit.
 *  3. Patches with known colors: only those outside the space are warned
 *     about, and only they are painted on the canvas. A photo that is all
 *     inside the space gets no warning.
 *  4. The controls, the grayscale view, and both panes of the wipe compare.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { ensureTestProjectEnv, rmLook, seedLibraryDir } from './lib/testProject.mjs';
import { chooseSegment } from './lib/ui.mjs';

process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = resolve(projectRoot, process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW');
const JPG_SRC = resolve(projectRoot, process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG');
ensureTestProjectEnv();
rmLook(ARW_PATH);
if (!process.env.SILVERBOX_USER_DATA) {
  process.env.SILVERBOX_USER_DATA = mkdtempSync(join(tmpdir(), 'silverbox-softproof-verify-'));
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
const info = (line) => console.log(`  info  ${line}`);

const work = mkdtempSync(join(tmpdir(), 'silverbox-softproof-'));
// Smaller than the preview limit: the preview and the export then work on the same pixels.
const SMALL = join(work, 'small.jpg');
await sharp(JPG_SRC).resize(1200).jpeg({ quality: 95 }).toFile(SMALL);

/** Linear Rec.2020 patches; `out` lists the spaces each lies outside of. */
const PATCHES = [
  { name: 'grey', rgb: [0.18, 0.18, 0.18], out: [] },
  { name: 'blown neutral highlight', rgb: [2.5, 2.5, 2.5], out: [] },
  { name: 'sRGB red', rgb: [0.627409, 0.069125, 0.016423], out: [] },
  { name: 'sRGB green', rgb: [0.32926, 0.919549, 0.088048], out: [] },
  { name: 'P3 red', rgb: [0.753822, 0.045745, -0.001194], out: ['srgb'] },
  { name: 'P3 green, half as bright', rgb: [0.0993, 0.4709, 0.0088], out: ['srgb'] },
  { name: 'Rec.2020 green', rgb: [0, 1, 0], out: ['srgb', 'p3'] },
  { name: 'Rec.2020 cyan', rgb: [0, 0.4, 0.5], out: ['srgb', 'p3'] },
];
const PATCH_PX = 32;
const MAGENTA = [255, 0, 255];

const app = await electron.launch({ args: [projectRoot], env: { ...process.env } });
try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('console', (m) => m.type() === 'error' && /shader|wgsl|pipeline/i.test(m.text()) && pageErrors.push(m.text()));
  await page.waitForSelector('.app-layout', { timeout: 30_000 });
  await page.waitForFunction(() => window.__debug?.settingsState() != null && window.__storeForVerify != null, null, { timeout: 30_000 });
  mkdirSync(join(projectRoot, 'test-artifacts'), { recursive: true });
  const ui = (id) => page.locator(`[data-testid="${id}"]`);

  const openAndWait = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(
      (p) => window.__storeForVerify?.getState().imagePath === p && window.__debug?.imageState()?.status === 'ready',
      path,
      { timeout: 120_000 }
    );
    await page.waitForTimeout(500);
  };
  const saturation = async (v) => {
    await page.evaluate((x) => window.__debug.updateNodeParam('dev', 'basic.saturation', x), v);
    await page.waitForTimeout(400);
  };
  const proofTo = async (space) => {
    await ui('proof-space').selectOption(space);
    await page.waitForTimeout(400);
  };
  const warningOn = async (on) => {
    const button = ui('proof-gamut-warning');
    if (((await button.getAttribute('aria-pressed')) === 'true') !== on) await button.click();
    await page.waitForTimeout(400);
  };

  // The page side of the comparisons: whole frames stay in the page, only counts come back.
  await page.evaluate(() => {
    const canvas = (selector) => {
      const el = document.querySelector(selector);
      const ctx = new OffscreenCanvas(el.width, el.height).getContext('2d');
      ctx.drawImage(el, 0, 0);
      return ctx.getImageData(0, 0, el.width, el.height).data;
    };
    const renderer = () => window.__storeForVerify.getState().renderer;
    const magenta = (px, i) => px[i] === 255 && px[i + 1] === 0 && px[i + 2] === 255;
    window.__sp = {
      canvas,
      /** Pixels of the canvas that differ from the normal sRGB readback, and the frame's hash. */
      async canvasVsReadback() {
        const el = document.querySelector('.canvas-view-canvas');
        const want = await renderer().encodedCropForVerify(0, 0, el.width, el.height);
        const got = canvas('.canvas-view-canvas');
        let differ = 0;
        for (let i = 0; i < got.length; i += 4) if (got[i] !== want[i] || got[i + 1] !== want[i + 1] || got[i + 2] !== want[i + 2]) differ++;
        return { differ, pixels: got.length / 4 };
      },
      async proof(space) {
        return renderer().proofPixelsForVerify(space);
      },
      async warned(space) {
        const { data } = await renderer().proofPixelsForVerify(space);
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] === 255) n++;
        return n;
      },
      /** Canvas paint against the readback's warning flag, pixel by pixel. */
      async paint(space, selector = '.canvas-view-canvas') {
        const { data } = await renderer().proofPixelsForVerify(space);
        const px = canvas(selector);
        let missing = 0;
        let extra = 0;
        let painted = 0;
        for (let i = 0; i < px.length; i += 4) {
          const m = magenta(px, i);
          if (m) painted++;
          if (data[i + 3] === 255 && !m) missing++;
          if (data[i + 3] !== 255 && m) extra++;
        }
        return { painted, missing, extra };
      },
    };
  });

  // -------------------------------------------------------------------------
  console.log('verify-softproof (1. off):');
  await openAndWait(ARW_PATH);
  await saturation(100);
  check('it starts off', (await ui('proof-space').inputValue()) === '' && (await ui('proof-gamut-warning').count()) === 0, await ui('proof-space').inputValue());
  const off = await page.evaluate(() => window.__sp.canvasVsReadback());
  check('the canvas is the normal sRGB render, pixel for pixel', off.differ === 0 && off.pixels > 1e6, off);
  await proofTo('srgb');
  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'softproof-srgb.png') });
  const photo = await page.evaluate(() => window.__sp.paint('srgb'));
  info(`saturated RAW: ${photo.painted} pixels painted for sRGB`);
  check('a saturated RAW is painted exactly where the readback says it is outside sRGB', photo.painted > 0 && photo.missing === 0 && photo.extra === 0, photo);
  await warningOn(false);
  const plain = await page.evaluate(() => window.__sp.canvasVsReadback());
  check('an sRGB proof without the warning looks like the normal view', plain.differ === 0, plain);
  await warningOn(true);
  await proofTo('p3');
  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'softproof-p3.png') });
  const [inSrgb, inP3] = await page.evaluate(async () => [await window.__sp.warned('srgb'), await window.__sp.warned('p3')]);
  check('Display P3 holds more of it than sRGB', inP3 < inSrgb, [inSrgb, inP3]);
  await proofTo('');
  const back = await page.evaluate(() => window.__sp.canvasVsReadback());
  check('turning the proof off brings the normal pixels back', back.differ === 0, back);

  // -------------------------------------------------------------------------
  console.log('verify-softproof (2. the proof is the export):');
  await openAndWait(SMALL);
  for (const [look, sat] of [['neutral', 0], ['saturated', 100]]) {
    await saturation(sat);
    for (const space of ['srgb', 'p3']) {
      const file = join(work, `${look}-${space}.png`);
      await page.evaluate(
        ([p, colorSpace]) => {
          window.__exp = undefined;
          const store = window.__storeForVerify;
          void store
            .getState()
            .exportImage(p, { colorSpace, metadata: 'none' })
            .then(() => {
              window.__exp = { status: store.getState().exportStatus, error: store.getState().exportError };
            });
        },
        [file, space]
      );
      await page.waitForFunction(() => window.__exp !== undefined, null, { timeout: 120_000 });
      const { data: want, info: dims } = await sharp(file, { ignoreIcc: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const got = await page.evaluate(async (s) => {
        const { data, width, height } = await window.__sp.proof(s);
        let text = '';
        for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode(...data.subarray(i, i + 0x8000));
        return { width, height, b64: btoa(text) };
      }, space);
      const px = Buffer.from(got.b64, 'base64');
      let differ = 0;
      for (let i = 0, j = 0; i < px.length; i += 4, j += 3) if (px[i] !== want[j] || px[i + 1] !== want[j + 1] || px[i + 2] !== want[j + 2]) differ++;
      check(`${look}, ${space}: the proofed pixels are those of the exported PNG`, dims.width === got.width && dims.height === got.height && differ === 0, {
        exp: await page.evaluate(() => window.__exp),
        png: [dims.width, dims.height],
        proof: [got.width, got.height],
        differ,
      });
    }
    const warned = await page.evaluate(async () => [await window.__sp.warned('srgb'), await window.__sp.warned('p3')]);
    if (sat === 0) check('an sRGB photo without edits gets no warning in either space', warned[0] === 0 && warned[1] === 0, warned);
    else check('saturated, it leaves sRGB', warned[0] > 0, warned);
  }

  // -------------------------------------------------------------------------
  console.log('verify-softproof (3. known colors):');
  await saturation(0);
  const show = async (patches) => {
    await page.evaluate(
      ({ colors, size }) => {
        const width = colors.length * size;
        const data = new Float32Array(width * size * 4);
        for (let i = 0; i < width * size; i++) data.set([...colors[Math.floor((i % width) / size)], 1], i * 4);
        const store = window.__storeForVerify;
        store.setState({ image: { ...store.getState().image, data, width, height: size, fullWidth: width, fullHeight: size } });
      },
      { colors: patches.map((p) => p.rgb), size: PATCH_PX }
    );
    await page.waitForFunction((w) => document.querySelector('.canvas-view-canvas')?.width === w, patches.length * PATCH_PX, { timeout: 10_000 });
    await page.waitForTimeout(500);
  };
  /** For each patch: how many of its pixels the canvas paints, and the color in its middle. */
  const patchesOn = (selector, count) =>
    page.evaluate(
      ({ sel, n, size }) => {
        const px = window.__sp.canvas(sel);
        const width = px.length / 4 / size;
        const scale = width / (n * size);
        return Array.from({ length: n }, (_, k) => {
          const i = (Math.floor(size / 2) * width + Math.floor((k + 0.5) * size * scale)) * 4;
          return [px[i], px[i + 1], px[i + 2]];
        });
      },
      { sel: selector, n: count, size: PATCH_PX }
    );
  const isMagenta = (c) => c.every((v, i) => v === MAGENTA[i]);
  await show(PATCHES);
  for (const space of ['srgb', 'p3']) {
    await proofTo(space);
    const colors = await patchesOn('.canvas-view-canvas', PATCHES.length);
    const wrong = PATCHES.filter((p, i) => isMagenta(colors[i]) !== p.out.includes(space)).map((p) => p.name);
    check(`${space}: exactly the patches outside it are painted`, wrong.length === 0, { wrong, colors });
    const paint = await page.evaluate((s) => window.__sp.paint(s), space);
    const want = PATCHES.filter((p) => p.out.includes(space)).length * PATCH_PX * PATCH_PX;
    check(`${space}: and they are painted whole, nothing else is`, paint.painted === want && paint.missing === 0 && paint.extra === 0, { paint, want });
  }
  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'softproof-patches.png') });
  await warningOn(false);
  const unpainted = await patchesOn('.canvas-view-canvas', PATCHES.length);
  check('the Gamut button takes the paint off', !unpainted.some(isMagenta), unpainted);
  await warningOn(true);
  await show(PATCHES.filter((p) => p.out.length === 0));
  await proofTo('srgb');
  const inside = await page.evaluate(() => window.__sp.paint('srgb'));
  check('an image with every color inside gets no paint at all', inside.painted === 0 && inside.missing === 0, inside);

  // -------------------------------------------------------------------------
  console.log('verify-softproof (4. with the other views):');
  await show(PATCHES);
  await page.evaluate(() => window.__storeForVerify.getState().toggleGrayscaleView());
  await page.waitForTimeout(400);
  const grey = await patchesOn('.canvas-view-canvas', PATCHES.length);
  check('the grayscale view shows no paint, and the proof menu is off limits', grey.every(([r, g, b]) => r === g && g === b) && (await ui('proof-space').isDisabled()), grey);
  await page.evaluate(() => window.__storeForVerify.getState().toggleGrayscaleView());
  await page.evaluate(() => window.__storeForVerify.setState({ compareMode: true, compareOutputId: null }));
  await chooseSegment(ui('compare-layout'), 'wipe');
  await ui('wipe-divider').waitFor({ timeout: 5_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'softproof-wipe.png') });
  const panes = await page.evaluate(() => {
    const painted = (sel) => {
      const px = window.__sp.canvas(sel);
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] === 255 && px[i + 1] === 0 && px[i + 2] === 255) n++;
      return n / (px.length / 4);
    };
    return [painted('.canvas-view-canvas'), painted('[data-testid="compare-canvas"]')];
  });
  check('both panes of the wipe are proofed', panes[0] > 0 && Math.abs(panes[0] - panes[1]) < 0.02, panes);
  const bar = await page.evaluate(() => {
    const box = document.querySelector('.canvas-controls').getBoundingClientRect();
    const view = document.querySelector('.canvas-view').getBoundingClientRect();
    return { left: box.left - view.left, right: view.right - box.right };
  });
  check('the bar fits in the canvas', bar.left >= 0 && bar.right >= 0, bar);

  check('no page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
}

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('all checks passed');
