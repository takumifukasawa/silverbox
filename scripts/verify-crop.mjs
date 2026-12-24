/**
 * Crop + straighten verify: defaults are identity with a CPU reference (the
 * geometry pass adds zero cost when untouched); a 50%×50% center crop halves
 * outputDims, drops the CPU reference (spatial resample, no mirror — same
 * rule as Detail/clarity), and matches a screenshot-derived mean of the SAME
 * center region taken before cropping; straighten (angle) returns outputDims
 * to baseline (crop stays full) and changes the render, restoring exactly on
 * reset; one crop-handle drag = one undo entry; geometry survives the
 * sidecar; export crops the full-resolution render by the same fraction.
 * Perspective (docs/spec/perspective.md 1-3, 6, 7): over a synthetic dot
 * grid, preview and export put every dot where the spec's own formulas
 * (computed in this script) say, for V, H and both with angle + crop + a 90°
 * turn; zero perspective never creates the perspective pipeline and returns
 * byte-identical pixels.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { existsSync, unlinkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, lookPathFor } from './lib/testProject.mjs';
import { setNumber } from './lib/ui.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
ensureTestProjectEnv();
const SIDECAR = lookPathFor(ARW_PATH);
const OUT_JPG = join(projectRoot, 'test-artifacts', 'crop-export.jpg');
const GPU_CPU_TOLERANCE = 1 / 255;

// Perspective fixture: white dots on black, a 9×9 grid at u, v ∈ {0.1 … 0.9}.
// Larger than the 2560 px preview long edge, so preview and export run at
// different resolutions. Written to a private temp dir, removed at the end.
const MARKS_W = 3000;
const MARKS_H = 2000;
const MARK_RADIUS = 9;
const MARK_DOTS = [];
for (let i = 1; i <= 9; i++) for (let j = 1; j <= 9; j++) MARK_DOTS.push([i / 10, j / 10]);
const MARKS_DIR = mkdtempSync(join(tmpdir(), 'silverbox-verify-crop-marks-'));
const MARKS_JPG = join(MARKS_DIR, 'perspective-marks.jpg');
/** κ from docs/brief-bank/perspective.md ("式"), restated here on purpose: the expectations must not come from perspective.ts. */
const PERSPECTIVE_KAPPA_SPEC = 0.5;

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

if (existsSync(SIDECAR)) unlinkSync(SIDECAR);
if (existsSync(OUT_JPG)) unlinkSync(OUT_JPG);
mkdirSync(join(projectRoot, 'test-artifacts'), { recursive: true });

{
  const circles = MARK_DOTS.map(([u, v]) => `<circle cx="${u * MARKS_W}" cy="${v * MARKS_H}" r="${MARK_RADIUS}" fill="#fff"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${MARKS_W}" height="${MARKS_H}"><rect width="100%" height="100%" fill="#000"/>${circles}</svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toFile(MARKS_JPG);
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
  }, ARW_PATH);
  await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });

  const gpuMean = () => page.evaluate(() => window.__debug.readbackMean());
  const cpuMean = () => page.evaluate(() => window.__debug.cpuReferenceMean());
  const outputDims = () => page.evaluate(() => window.__debug.outputDims());
  const geometryState = () => page.evaluate(() => window.__debug.geometryState());
  const historyPast = () => page.evaluate(() => window.__debug.historyState().past);
  const setGeometry = (geo) => page.evaluate((g) => window.__debug.setGeometry(g), geo);

  // The preview render (and the canvas resize that follows it) is async —
  // poll outputDims() until it matches what a given geometry mutation should
  // produce, instead of racing a fixed sleep against React's effect.
  const waitForOutputDims = (w, h, tol = 0) =>
    page.waitForFunction(
      ({ w, h, tol }) => {
        const d = window.__debug.outputDims();
        return !!d && Math.abs(d.width - w) <= tol && Math.abs(d.height - h) <= tol;
      },
      { w, h, tol },
      { timeout: 15_000 }
    );

  // mean of a normalized rect on the on-screen canvas via a screenshot,
  // decoded with sharp — stats() reads the pre-pipeline input, so the crop
  // must be materialized with toBuffer() BEFORE stats() (same technique as
  // verify-effects's cornerCenterRatio)
  const regionMean = async (x, y, w, h) => {
    const buf = await page.locator('.canvas-view-canvas').screenshot();
    const meta = await sharp(buf).metadata();
    const left = Math.round(meta.width * x);
    const top = Math.round(meta.height * y);
    const width = Math.max(1, Math.round(meta.width * w));
    const height = Math.max(1, Math.round(meta.height * h));
    const region = await sharp(buf)
      .extract({ left, top, width: Math.min(width, meta.width - left), height: Math.min(height, meta.height - top) })
      .toBuffer();
    const stats = await sharp(region).stats();
    const [r, g, b] = stats.channels;
    return { r: r.mean / 255, g: g.mean / 255, b: b.mean / 255 };
  };

  console.log('verify-crop (baseline identity):');
  // the canvas starts at the browser's default 300×150 until the first
  // render lands — histogramState() only turns non-null after that render's
  // debounced stats() call, so it is a reliable "first frame is up" signal
  await page.waitForFunction(() => window.__debug.histogramState() !== null, null, { timeout: 30_000 });
  const baselineDims = await outputDims();
  const baselineMean = await gpuMean();
  const baselineCpu = await cpuMean();
  check('default geometry has a CPU reference', baselineCpu !== null, baselineCpu);
  check('defaults: GPU matches CPU reference (within 1/255)', meansMatch(baselineMean, baselineCpu), {
    baselineMean,
    baselineCpu,
  });

  console.log('verify-crop (central-region baseline, screenshot-derived):');
  const baselineCentral = await regionMean(0.25, 0.25, 0.5, 0.5);

  console.log('verify-crop (crop to the center 50%×50%):');
  await setGeometry({ crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, angle: 0 });
  const halfW = Math.round(baselineDims.width * 0.5);
  const halfH = Math.round(baselineDims.height * 0.5);
  await waitForOutputDims(halfW, halfH, 1);
  const croppedDims = await outputDims();
  check(
    'crop halves outputDims (±1px each axis)',
    Math.abs(croppedDims.width - baselineDims.width / 2) <= 1 && Math.abs(croppedDims.height - baselineDims.height / 2) <= 1,
    { baselineDims, croppedDims }
  );
  const croppedCpu = await cpuMean();
  check('cropped plan has no CPU reference (geometry, like spatial ops)', croppedCpu === null, croppedCpu);
  const croppedMean = await gpuMean();
  check(
    'cropped readback matches the pre-crop central-region screenshot mean (within 0.03)',
    meansMatch(croppedMean, baselineCentral, 0.03),
    { croppedMean, baselineCentral }
  );
  check('no page errors from the crop pass', pageErrors.length === 0, pageErrors);

  console.log('verify-crop (straighten — angle only):');
  await setGeometry({ crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 10 });
  await waitForOutputDims(baselineDims.width, baselineDims.height);
  const angledDims = await outputDims();
  check(
    'full crop + angle returns outputDims to baseline',
    angledDims.width === baselineDims.width && angledDims.height === baselineDims.height,
    { baselineDims, angledDims }
  );
  const angledMean = await gpuMean();
  check(
    'angle 10 changes the render vs baseline',
    Math.abs(angledMean.r - baselineMean.r) > 1e-3 ||
      Math.abs(angledMean.g - baselineMean.g) > 1e-3 ||
      Math.abs(angledMean.b - baselineMean.b) > 1e-3,
    { baselineMean, angledMean }
  );
  await setGeometry({ crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0 });
  await waitForOutputDims(baselineDims.width, baselineDims.height);
  const restoredMean = await gpuMean();
  check('identity restores the baseline render (within 1e-4)', meansMatch(restoredMean, baselineMean, 1e-4), {
    baselineMean,
    restoredMean,
  });

  console.log('verify-crop (UI: drag a corner handle = one undo entry):');
  await page.locator('[data-testid="crop-toggle"]').click();
  await page.waitForSelector('[data-testid="crop-overlay"]', { timeout: 5_000 });
  // crop mode previews the full (uncropped) straightened frame regardless of
  // the committed crop, so entering it never changes outputDims
  await waitForOutputDims(baselineDims.width, baselineDims.height);
  const geomBeforeDrag = await geometryState();
  const pastBeforeDrag = await historyPast();
  const handle = page.locator('[data-testid="crop-handle-se"]');
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - 100, box.y - 90, { steps: 6 }); // drag SE corner inward: shrinks the rect
  await page.mouse.up();
  const geomAfterDrag = await geometryState();
  check('drag changed geometryState', JSON.stringify(geomAfterDrag) !== JSON.stringify(geomBeforeDrag), {
    geomBeforeDrag,
    geomAfterDrag,
  });
  check('one drag = one undo entry', (await historyPast()) === pastBeforeDrag + 1, {
    before: pastBeforeDrag,
    after: await historyPast(),
  });

  console.log('verify-crop (UX pack D round-5: handle affordance — size + per-handle resize cursor):');
  const seCursor = await handle.evaluate((el) => getComputedStyle(el).cursor);
  check('SE corner handle cursor is nwse-resize (the cursor says what the drag will do)', seCursor === 'nwse-resize', seCursor);
  // getComputedStyle's width/height reflect the element's own AUTHORED CSS
  // box (20px, round-7 bump from 16px) — getBoundingClientRect() would
  // instead report the SCREEN size after the ancestor .crop-overlay's
  // pan/zoom `transform: scale(view.scale)` is applied, which is unrelated
  // to the affordance size we're checking here.
  const seVisibleSize = await handle.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { width: parseFloat(cs.width), height: parseFloat(cs.height) };
  });
  check('SE corner handle visible dot is >=20px (round-7 bump from 16px)', seVisibleSize.width >= 20 && seVisibleSize.height >= 20, seVisibleSize);
  const nCursor = await page.locator('[data-testid="crop-handle-n"]').evaluate((el) => getComputedStyle(el).cursor);
  check('N edge handle cursor is ns-resize', nCursor === 'ns-resize', nCursor);
  const eCursor = await page.locator('[data-testid="crop-handle-e"]').evaluate((el) => getComputedStyle(el).cursor);
  check('E edge handle cursor is ew-resize', eCursor === 'ew-resize', eCursor);
  const cropRectCursor = await page.locator('[data-testid="crop-rect"]').evaluate((el) => getComputedStyle(el).cursor);
  check('crop-rect body cursor is move', cropRectCursor === 'move', cropRectCursor);

  console.log('verify-crop (round-10 fix pack item 6: rotate glyph bumped to 32px+; plain cursor over the canvas in crop mode):');
  const rotateGlyphSize10 = await page
    .locator('[data-testid="crop-rotate-glyph"]')
    .first()
    .evaluate((el) => ({ width: Number(el.getAttribute('width')), height: Number(el.getAttribute('height')) }));
  check(
    'rotate glyph visual size is >=32px (round-10 bump)',
    rotateGlyphSize10.width >= 32 && rotateGlyphSize10.height >= 32,
    rotateGlyphSize10
  );
  const viewportCursorInCropMode = await page.locator('.canvas-viewport').evaluate((el) => getComputedStyle(el).cursor);
  check(
    'the canvas viewport does NOT show the pan "grab" cursor while crop mode is active (competes with crop affordances)',
    viewportCursorInCropMode !== 'grab',
    viewportCursorInCropMode
  );

  const draggedW = Math.round(baselineDims.width * geomAfterDrag.crop.w);
  const draggedH = Math.round(baselineDims.height * geomAfterDrag.crop.h);
  await page.locator('[data-testid="crop-done"]').click();
  await waitForOutputDims(draggedW, draggedH, 1);
  const dimsAfterDone = await outputDims();
  check(
    'exiting crop mode applies the smaller committed crop',
    dimsAfterDone.width < baselineDims.width && dimsAfterDone.height < baselineDims.height,
    { baselineDims, dimsAfterDone }
  );
  await page.keyboard.press('Meta+z');
  await waitForOutputDims(baselineDims.width, baselineDims.height);
  const dimsAfterUndo = await outputDims();
  check(
    '⌘Z restores the previous outputDims',
    dimsAfterUndo.width === baselineDims.width && dimsAfterUndo.height === baselineDims.height,
    { baselineDims, dimsAfterUndo }
  );

  console.log('verify-crop (round-12 fix pack item 2: plain `c` is the ONLY crop-mode accelerator):');
  // Crop mode is off here (crop-done above committed and exited it). Focus
  // the canvas area (not a text field) then press bare `c` — same isTextEntry-
  // guarded shape as the plain-`y` compare toggle in App.tsx.
  await page.locator('[data-testid="crop-toggle"]').evaluate((el) => el.blur());
  await page.keyboard.press('c');
  await page.waitForSelector('[data-testid="crop-overlay"]', { timeout: 5_000 });
  check('plain `c` enters crop mode', true, null);
  await page.keyboard.press('c');
  await page.waitForFunction(() => !document.querySelector('[data-testid="crop-overlay"]'), null, { timeout: 30_000 });
  check('plain `c` again exits crop mode', true, null);

  console.log('verify-crop (round-12 fix pack item 2, "クロップのRはいらない気がする": `r` is now unbound from crop):');
  // Round-10 bound plain `r` to crop mode (LR convention); round-11 added `c`
  // as a second, equally-bound alias. "One shortcut per operation" (DESIGN.md
  // §"Visible path to every result") drops the `r` half — plain `r` now does
  // NOTHING to crop mode, from either state.
  await page.keyboard.press('r');
  await page.waitForTimeout(300);
  check(
    'plain `r` does not enter crop mode (currently off)',
    (await page.locator('[data-testid="crop-overlay"]').count()) === 0,
    await page.locator('[data-testid="crop-overlay"]').count()
  );
  await page.keyboard.press('c'); // enter via the one remaining accelerator
  await page.waitForSelector('[data-testid="crop-overlay"]', { timeout: 5_000 });
  await page.keyboard.press('r');
  await page.waitForTimeout(300);
  check(
    'plain `r` does not exit crop mode (currently on)',
    (await page.locator('[data-testid="crop-overlay"]').count()) === 1,
    await page.locator('[data-testid="crop-overlay"]').count()
  );
  await page.keyboard.press('c'); // exit, leaving crop mode off for the sections below
  await page.waitForFunction(() => !document.querySelector('[data-testid="crop-overlay"]'), null, { timeout: 30_000 });

  console.log('verify-crop (LR-style rotate: auto-zoom, no void, screen-constant, reversible):');
  // Plain-JS mirror of RESAMPLE_SHADER's rotate + its inverse map, so the
  // no-void invariant is re-derived here independently of the app's own
  // cropFit.ts. A rotated-plane point p is void-free iff its source
  // q = rot(p − O, −a) + O lands inside [0,W]×[0,H].
  const rot = (vx, vy, a) => {
    const s = Math.sin(a);
    const c = Math.cos(a);
    return [vx * c + vy * s, -vx * s + vy * c];
  };
  // returns the worst out-of-bounds excess (px) over the 4 crop-rect corners;
  // ≤ tol ⇒ void-free. W,H = oriented frame dims (orientation is identity here,
  // so the baseline outputDims are exactly W×H).
  const worstVoid = (crop, angleDeg, W, H) => {
    const a = (angleDeg * Math.PI) / 180;
    const Ox = W / 2;
    const Oy = H / 2;
    const corners = [
      [crop.x, crop.y],
      [crop.x + crop.w, crop.y],
      [crop.x + crop.w, crop.y + crop.h],
      [crop.x, crop.y + crop.h],
    ];
    let worst = 0;
    for (const [nx, ny] of corners) {
      const [qx, qy] = rot(nx * W - Ox, ny * H - Oy, -a);
      const sx = qx + Ox;
      const sy = qy + Oy;
      worst = Math.max(worst, -sx, sx - W, -sy, sy - H);
    }
    return worst;
  };

  // Fresh, known geometry + a fresh crop-mode entry (the previous section
  // left crop mode via "Done"), so this test doesn't depend on the dragged
  // crop rect from the section above.
  await setGeometry({ crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0 });
  await waitForOutputDims(baselineDims.width, baselineDims.height);
  await page.locator('[data-testid="crop-toggle"]').click();
  await page.waitForSelector('[data-testid="crop-overlay"]', { timeout: 5_000 });
  await waitForOutputDims(baselineDims.width, baselineDims.height);

  const cropRect = page.locator('[data-testid="crop-rect"]');
  const rectBoxBeforeRotate = await cropRect.boundingBox();
  const geomBeforeRotate = await geometryState();
  const pastBeforeRotate = await historyPast();

  const rotateZone = page.locator('[data-testid="crop-rotate-se"]');
  await rotateZone.scrollIntoViewIfNeeded();
  const rzBox = await rotateZone.boundingBox();
  const rzCx = rzBox.x + rzBox.width / 2;
  const rzCy = rzBox.y + rzBox.height / 2;
  await page.mouse.move(rzCx, rzCy);
  await page.mouse.down();
  // sweep the SE rotate zone around the crop rect's center to build an angle
  await page.mouse.move(rzCx + 10, rzCy + 60, { steps: 8 });
  await page.mouse.up();

  const geomAfterRotate = await geometryState();
  const rectBoxAfterRotate = await cropRect.boundingBox();
  check('outside-corner drag changed the angle', geomAfterRotate.angle !== geomBeforeRotate.angle, {
    before: geomBeforeRotate.angle,
    after: geomAfterRotate.angle,
  });
  check('outside-corner rotate drag is exactly one undo entry', (await historyPast()) === pastBeforeRotate + 1, {
    before: pastBeforeRotate,
    after: await historyPast(),
  });
  // No-void invariant: after the drag, all 4 crop-rect corners map into the
  // source box (re-derived here in plain JS, not read back from the app).
  const voidExcess = worstVoid(geomAfterRotate.crop, geomAfterRotate.angle, baselineDims.width, baselineDims.height);
  check('no-void: all 4 crop-rect corners map inside the source frame', voidExcess <= 1, {
    voidExcess,
    crop: geomAfterRotate.crop,
    angle: geomAfterRotate.angle,
  });
  // Screen constancy: with the view auto-zoom compensation, the crop rect's
  // on-screen bounding box is unchanged through the whole rotate drag.
  check(
    "the crop rect's on-screen box is pixel-stable through the rotate drag (auto-zoom compensation)",
    Math.abs(rectBoxAfterRotate.x - rectBoxBeforeRotate.x) < 1.5 &&
      Math.abs(rectBoxAfterRotate.y - rectBoxBeforeRotate.y) < 1.5 &&
      Math.abs(rectBoxAfterRotate.width - rectBoxBeforeRotate.width) < 1.5 &&
      Math.abs(rectBoxAfterRotate.height - rectBoxBeforeRotate.height) < 1.5,
    { rectBoxBeforeRotate, rectBoxAfterRotate }
  );
  // the box being unrotated (not skewed) is the real "axis-aligned" claim —
  // assert the overlay's computed transform has no rotation/skew component
  const cropOverlayTransform = await page.locator('[data-testid="crop-overlay"]').evaluate((el) => getComputedStyle(el).transform);
  check(
    'the crop-overlay element itself carries only translate+uniform-scale (no rotation matrix component)',
    /^matrix\(([-\d.e]+), 0, 0, \1,/.test(cropOverlayTransform),
    cropOverlayTransform
  );

  // ±45° clamp still holds via this new gesture too (existing invariant, not loosened)
  await page.mouse.move(rzCx, rzCy);
  await page.mouse.down();
  await page.mouse.move(rzCx - 400, rzCy + 400, { steps: 10 });
  await page.mouse.up();
  const geomClamped = await geometryState();
  check('the ±45° clamp still holds via the outside-corner gesture', Math.abs(geomClamped.angle) <= 45, geomClamped);

  console.log('verify-crop (rotate reversibility: sweep out and back within one drag):');
  // reset to a known full crop + angle 0, staying in crop mode
  await page.locator('[data-testid="crop-reset"]').click();
  const geomBeforeRev = await geometryState();
  const relRotateZone = page.locator('[data-testid="crop-rotate-se"]');
  const relBox = await relRotateZone.boundingBox();
  const relCx = relBox.x + relBox.width / 2;
  const relCy = relBox.y + relBox.height / 2;
  // one drag: sweep out to build an angle, then back to the exact start point
  await page.mouse.move(relCx, relCy);
  await page.mouse.down();
  await page.mouse.move(relCx + 20, relCy + 80, { steps: 8 });
  await page.mouse.move(relCx, relCy, { steps: 8 });
  await page.mouse.up();
  const geomAfterRev = await geometryState();
  check(
    'sweeping the angle out and back restores the pre-drag crop (each of x/y/w/h within 1e-3)',
    Math.abs(geomAfterRev.crop.x - geomBeforeRev.crop.x) < 1e-3 &&
      Math.abs(geomAfterRev.crop.y - geomBeforeRev.crop.y) < 1e-3 &&
      Math.abs(geomAfterRev.crop.w - geomBeforeRev.crop.w) < 1e-3 &&
      Math.abs(geomAfterRev.crop.h - geomBeforeRev.crop.h) < 1e-3,
    { before: geomBeforeRev.crop, after: geomAfterRev.crop }
  );
  check(
    'sweeping the angle out and back restores the pre-drag angle (within 0.5°)',
    Math.abs(geomAfterRev.angle - geomBeforeRev.angle) < 0.5,
    { before: geomBeforeRev.angle, after: geomAfterRev.angle }
  );

  console.log('verify-crop (angle slider keeps the no-void invariant too):');
  await page.locator('[data-testid="crop-reset"]').click();
  // drive the actual slider (onAngleChange path), not the debug hook. UI
  // sign matches LIGHTROOM (slider +30 = clockwise), which negates into the
  // internal "+angle = CCW" doc convention: expect geometry.angle === -30.
  await setNumber(page.locator('[data-testid="crop-angle-slider"]'), 30);
  const geomSlider = await geometryState();
  check('slider +30 (LR sign) writes internal angle -30', Math.abs(geomSlider.angle + 30) < 0.5, geomSlider);
  check('the readout shows the LR-signed +30°', (await page.locator('[data-testid="crop-angle"] .vn-num-text').textContent()) === '30°', await page.locator('[data-testid="crop-angle"] .vn-num-text').textContent());
  const sliderVoid = worstVoid(geomSlider.crop, geomSlider.angle, baselineDims.width, baselineDims.height);
  check('no-void holds via the slider path too', sliderVoid <= 1, {
    sliderVoid,
    crop: geomSlider.crop,
    angle: geomSlider.angle,
  });

  console.log('verify-crop (containment: the rect cannot be dragged/resized into the rotation void):');
  // still at the slider's 30° — the valid area is the tilted source rect
  const rectBoxC = await page.locator('[data-testid="crop-rect"]').boundingBox();
  // MOVE: grab the rect body and shove it far past the top-left corner
  await page.mouse.move(rectBoxC.x + rectBoxC.width / 2, rectBoxC.y + rectBoxC.height / 2);
  await page.mouse.down();
  await page.mouse.move(rectBoxC.x + rectBoxC.width / 2 - 900, rectBoxC.y + rectBoxC.height / 2 - 700, { steps: 6 });
  await page.mouse.up();
  const geomMoved = await geometryState();
  const movedVoid = worstVoid(geomMoved.crop, geomMoved.angle, baselineDims.width, baselineDims.height);
  check('a move drag slides along the tilted boundary — no void enters the rect', movedVoid <= 1, {
    movedVoid,
    crop: geomMoved.crop,
  });
  // RESIZE: drag the NW handle far outward — growth must stop at the boundary
  const nwBox = await page.locator('[data-testid="crop-handle-nw"]').boundingBox();
  await page.mouse.move(nwBox.x + nwBox.width / 2, nwBox.y + nwBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(nwBox.x + nwBox.width / 2 - 900, nwBox.y + nwBox.height / 2 - 700, { steps: 6 });
  await page.mouse.up();
  const geomResized = await geometryState();
  const resizedVoid = worstVoid(geomResized.crop, geomResized.angle, baselineDims.width, baselineDims.height);
  check('a resize drag stops at the tilted boundary — no void enters the rect', resizedVoid <= 1, {
    resizedVoid,
    crop: geomResized.crop,
  });
  check(
    'the resize did actually grow the rect toward the boundary (constraint is a stop, not a freeze)',
    geomResized.crop.w > geomMoved.crop.w - 1e-6 && geomResized.crop.h > geomMoved.crop.h - 1e-6,
    { before: geomMoved.crop, after: geomResized.crop }
  );

  console.log('verify-crop (LR-style grids: thirds always in crop mode, fine grid while rotating):');
  await page.locator('[data-testid="crop-reset"]').click();
  check(
    'rule-of-thirds grid is visible at rest in crop mode (no drag in flight)',
    (await page.locator('[data-testid="crop-grid-thirds"]').count()) === 1 &&
      (await page.locator('[data-testid="crop-grid-fine"]').count()) === 0,
    {
      thirds: await page.locator('[data-testid="crop-grid-thirds"]').count(),
      fine: await page.locator('[data-testid="crop-grid-fine"]').count(),
    }
  );
  const gridRz = await page.locator('[data-testid="crop-rotate-se"]').boundingBox();
  await page.mouse.move(gridRz.x + gridRz.width / 2, gridRz.y + gridRz.height / 2);
  await page.mouse.down();
  await page.mouse.move(gridRz.x + gridRz.width / 2 + 5, gridRz.y + gridRz.height / 2 + 15, { steps: 3 });
  check(
    'a rotate drag swaps in the fine straighten grid mid-drag',
    (await page.locator('[data-testid="crop-grid-fine"]').count()) === 1 &&
      (await page.locator('[data-testid="crop-grid-thirds"]').count()) === 0,
    {
      thirds: await page.locator('[data-testid="crop-grid-thirds"]').count(),
      fine: await page.locator('[data-testid="crop-grid-fine"]').count(),
    }
  );
  await page.mouse.up();
  check(
    'releasing the rotate drag restores the thirds grid',
    (await page.locator('[data-testid="crop-grid-thirds"]').count()) === 1 &&
      (await page.locator('[data-testid="crop-grid-fine"]').count()) === 0,
    {
      thirds: await page.locator('[data-testid="crop-grid-thirds"]').count(),
      fine: await page.locator('[data-testid="crop-grid-fine"]').count(),
    }
  );

  await page.locator('[data-testid="crop-reset"]').click();
  await page.locator('[data-testid="crop-done"]').click();
  await waitForOutputDims(baselineDims.width, baselineDims.height);

  console.log('verify-crop (rotation void renders BLACK, not clamp-smeared edge texels):');
  // Full crop + a committed angle leaves void wedges at the output corners
  // (the unconstrained debug-hook path, exactly what hand-written sidecars
  // can contain). RESAMPLE must cut those to black — before this check the
  // sampler's clamp addressing smeared the border pixels across the wedge.
  await setGeometry({ crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 10 });
  await waitForOutputDims(baselineDims.width, baselineDims.height);
  const cornerPx = await page.evaluate(([w, h]) => window.__debug.encodedCropForVerify(0, 0, 4, 4), [
    baselineDims.width,
    baselineDims.height,
  ]);
  const cornerMax = Math.max(...cornerPx.filter((_, i) => i % 4 !== 3)); // ignore alpha
  check('a 4×4 corner probe inside the rotation void is pure black', cornerMax === 0, { cornerMax });
  const centerPx = await page.evaluate(
    ([w, h]) => window.__debug.encodedCropForVerify(Math.floor(w / 2), Math.floor(h / 2), 4, 4),
    [baselineDims.width, baselineDims.height]
  );
  const centerMax = Math.max(...centerPx.filter((_, i) => i % 4 !== 3));
  check('the image center still renders real (non-black) pixels', centerMax > 0, { centerMax });
  await setGeometry({ crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0 });

  console.log('verify-crop (round-6: anchored resize clamp — E handle stops at the frame edge instead of shoving the LEFT side):');
  await setGeometry({ crop: { x: 0.6, y: 0.3, w: 0.3, h: 0.3 }, angle: 0 });
  await waitForOutputDims(Math.round(baselineDims.width * 0.3), Math.round(baselineDims.height * 0.3), 1);
  await page.locator('[data-testid="crop-toggle"]').click();
  await page.waitForSelector('[data-testid="crop-overlay"]', { timeout: 5_000 });

  const geomBeforeE = await geometryState();
  const eHandle = page.locator('[data-testid="crop-handle-e"]');
  await eHandle.scrollIntoViewIfNeeded();
  const eBox = await eHandle.boundingBox();
  await page.mouse.move(eBox.x + eBox.width / 2, eBox.y + eBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(eBox.x + 900, eBox.y, { steps: 6 }); // drag far past the right edge
  await page.mouse.up();
  const geomAfterE = await geometryState();
  check('E-handle drag past the right edge leaves x unchanged (left edge never moves)', Math.abs(geomAfterE.crop.x - geomBeforeE.crop.x) < 1e-9, {
    before: geomBeforeE.crop.x,
    after: geomAfterE.crop.x,
  });
  check(
    'E-handle drag caps w at exactly 1 - x (right edge stops at the frame boundary)',
    Math.abs(geomAfterE.crop.w - (1 - geomAfterE.crop.x)) < 1e-6,
    geomAfterE.crop
  );

  console.log('verify-crop (round-6: W handle pins the RIGHT edge instead of shoving it):');
  // Still inside crop mode (never exited after the E-handle section above) —
  // crop mode previews the FULL frame regardless of the committed crop (see
  // the component doc comment), so outputDims does NOT track this setGeometry
  // call; only geometryState() does. Don't waitForOutputDims here.
  await setGeometry({ crop: { x: 0.1, y: 0.3, w: 0.3, h: 0.3 }, angle: 0 });
  const geomBeforeW = await geometryState();
  const rightEdgeBeforeW = geomBeforeW.crop.x + geomBeforeW.crop.w;
  const wHandle = page.locator('[data-testid="crop-handle-w"]');
  await wHandle.scrollIntoViewIfNeeded();
  const wBox = await wHandle.boundingBox();
  await page.mouse.move(wBox.x + wBox.width / 2, wBox.y + wBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(wBox.x - 900, wBox.y, { steps: 6 }); // drag far past the left edge
  await page.mouse.up();
  const geomAfterW = await geometryState();
  const rightEdgeAfterW = geomAfterW.crop.x + geomAfterW.crop.w;
  check('W-handle drag past the left edge pins the right edge (x+w unchanged)', Math.abs(rightEdgeAfterW - rightEdgeBeforeW) < 1e-6, {
    before: rightEdgeBeforeW,
    after: rightEdgeAfterW,
  });
  check('W-handle drag stops at x = 0 (never shoves the right edge along with it)', Math.abs(geomAfterW.crop.x) < 1e-9, geomAfterW.crop);

  console.log('verify-crop (round-6: corner + ratio-lock resize clamp — the driven axis cannot push past its own anchor):');
  await page.locator('[data-testid="crop-ratio"]').selectOption('1:1');
  // Same crop-mode caveat as the W-handle section above: no waitForOutputDims.
  await setGeometry({ crop: { x: 0.6, y: 0.6, w: 0.3, h: 0.3 }, angle: 0 });
  const geomBeforeSE = await geometryState();
  const seHandle2 = page.locator('[data-testid="crop-handle-se"]');
  await seHandle2.scrollIntoViewIfNeeded();
  const seBox2 = await seHandle2.boundingBox();
  await page.mouse.move(seBox2.x + seBox2.width / 2, seBox2.y + seBox2.height / 2);
  await page.mouse.down();
  await page.mouse.move(seBox2.x + 900, seBox2.y + 900, { steps: 6 }); // drag far past both edges
  await page.mouse.up();
  const geomAfterSE = await geometryState();
  check('SE corner + ratio lock: x unchanged (west edge never shoved)', Math.abs(geomAfterSE.crop.x - geomBeforeSE.crop.x) < 1e-9, geomAfterSE.crop);
  check('SE corner + ratio lock: y unchanged (north edge never shoved)', Math.abs(geomAfterSE.crop.y - geomBeforeSE.crop.y) < 1e-9, geomAfterSE.crop);
  check(
    'SE corner + ratio lock: rect stays inside the frame ([0,1] on both axes)',
    geomAfterSE.crop.x + geomAfterSE.crop.w <= 1 + 1e-6 && geomAfterSE.crop.y + geomAfterSE.crop.h <= 1 + 1e-6,
    geomAfterSE.crop
  );
  const seOutputAr = (geomAfterSE.crop.w * baselineDims.width) / (geomAfterSE.crop.h * baselineDims.height);
  check('SE corner + ratio lock: aspect ratio survived the clamp (output w/h ≈ 1:1)', Math.abs(seOutputAr - 1) < 0.02, {
    crop: geomAfterSE.crop,
    seOutputAr,
  });

  console.log('verify-crop (round-6: rotate zones show a permanent glyph affordance, not just an invisible hit zone):');
  check('4 rotate-zone glyphs render in crop mode', (await page.locator('[data-testid="crop-rotate-glyph"]').count()) === 4, {
    count: await page.locator('[data-testid="crop-rotate-glyph"]').count(),
  });
  console.log('verify-crop (round-7: rotate glyph doubled — user hand-test "回転のアイコンが小さすぎる"):');
  const rotateGlyphSize = await page
    .locator('[data-testid="crop-rotate-glyph"]')
    .first()
    .evaluate((el) => ({ width: el.getAttribute('width'), height: el.getAttribute('height') }));
  check(
    'rotate glyph visual size is >=24px (round-7 bump from 14px)',
    Number(rotateGlyphSize.width) >= 24 && Number(rotateGlyphSize.height) >= 24,
    rotateGlyphSize
  );
  const rotateZoneSize = await page.locator('[data-testid="crop-rotate-se"]').evaluate((el) => {
    const cs = getComputedStyle(el);
    return { width: parseFloat(cs.width), height: parseFloat(cs.height) };
  });
  check(
    "rotate zone's own hitbox grew to at least fit the bigger glyph (hover area matches what's visible)",
    rotateZoneSize.width >= Number(rotateGlyphSize.width) && rotateZoneSize.height >= Number(rotateGlyphSize.height),
    { rotateZoneSize, rotateGlyphSize }
  );

  console.log(
    'verify-crop (round-7: overlap investigation — SE corner handle vs SE rotate zone at the MIN-size crop rect):'
  );
  // GEOMETRY_MIN_CROP_SIZE (graphDoc.ts) is 0.05 — the smallest legal crop,
  // and where the round-7/round-10 handle/rotate-zone size bumps are most
  // likely to collide on screen. The DOM elements' own boxes (handle 20px,
  // zone 36px (round-10, up from 32px — see styles.css's .crop-rotate-zone),
  // both anchored on the SAME corner point) DO overlap here by design — the
  // rotate zone renders first (underneath) and the resize handle on top (see
  // CropOverlay.tsx's paint-order comment), so overlap is resolved by
  // z-order, not avoided. What actually matters for usability is that (a)
  // the handle's own center is still reachable and still resizes, and (b)
  // the zone's outer edge (away from the corner) is still reachable and
  // still rotates — both checked directly below rather than just inspecting
  // the boxes.
  const MIN_CROP = 0.05;
  await page.locator('[data-testid="crop-ratio"]').selectOption('free');
  await setGeometry({ crop: { x: 0.475, y: 0.475, w: MIN_CROP, h: MIN_CROP }, angle: 0 });
  const seHandleBoxMin = await page.locator('[data-testid="crop-handle-se"]').boundingBox();
  const seZoneBoxMin = await page.locator('[data-testid="crop-rotate-se"]').boundingBox();
  const overlaps = (a, b) => !(a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y);
  console.log(`  (info) SE handle/zone element boxes overlap at the min-size crop rect: ${overlaps(seHandleBoxMin, seZoneBoxMin)}`);

  const geomBeforeMinDrag = await geometryState();
  await page.mouse.move(seHandleBoxMin.x + seHandleBoxMin.width / 2, seHandleBoxMin.y + seHandleBoxMin.height / 2);
  await page.mouse.down();
  await page.mouse.move(seHandleBoxMin.x + seHandleBoxMin.width / 2 + 40, seHandleBoxMin.y + seHandleBoxMin.height / 2 + 30, {
    steps: 6,
  });
  await page.mouse.up();
  const geomAfterMinDrag = await geometryState();
  check(
    'at the min-size crop rect, dragging the SE handle CENTER still resizes (the overlapping rotate zone does not swallow it)',
    geomAfterMinDrag.crop.w !== geomBeforeMinDrag.crop.w && geomAfterMinDrag.angle === geomBeforeMinDrag.angle,
    { before: geomBeforeMinDrag, after: geomAfterMinDrag }
  );

  // re-seed the min rect (the resize drag above changed it) and confirm the
  // rotate zone's OUTER edge (away from the corner, where it can't be
  // confused with the handle) is still reachable.
  await setGeometry({ crop: { x: 0.475, y: 0.475, w: MIN_CROP, h: MIN_CROP }, angle: 0 });
  const seZoneBoxMin2 = await page.locator('[data-testid="crop-rotate-se"]').boundingBox();
  await page.mouse.move(seZoneBoxMin2.x + seZoneBoxMin2.width - 3, seZoneBoxMin2.y + seZoneBoxMin2.height - 3);
  await page.mouse.down();
  await page.mouse.move(seZoneBoxMin2.x + seZoneBoxMin2.width + 20, seZoneBoxMin2.y + seZoneBoxMin2.height - 30, { steps: 6 });
  await page.mouse.up();
  const geomAfterMinRotate = await geometryState();
  check(
    "at the min-size crop rect, dragging the rotate zone's OUTER edge still rotates",
    geomAfterMinRotate.angle !== 0,
    geomAfterMinRotate
  );

  console.log('verify-crop (round-7 UX pack G §1: alt = resize the crop from center):');
  await page.locator('[data-testid="crop-ratio"]').selectOption('free');

  // A mid-frame rect with generous room on every side — isolates "grows from
  // the center" from the edge-of-frame clamp (tested separately below).
  await setGeometry({ crop: { x: 0.3, y: 0.3, w: 0.2, h: 0.2 }, angle: 0 });
  const altStart = await geometryState();
  const eHandleAlt = page.locator('[data-testid="crop-handle-e"]');
  await eHandleAlt.scrollIntoViewIfNeeded();
  const eBoxAlt = await eHandleAlt.boundingBox();
  const eCenterAlt = { x: eBoxAlt.x + eBoxAlt.width / 2, y: eBoxAlt.y + eBoxAlt.height / 2 };

  // Plain (no-alt) drag first, as the "1x" baseline the alt/center-mode "2x"
  // growth is compared against below — avoids hand-deriving the pixel↔crop-
  // fraction scale factor to predict an absolute expected width.
  await page.mouse.move(eCenterAlt.x, eCenterAlt.y);
  await page.mouse.down();
  await page.mouse.move(eCenterAlt.x + 80, eCenterAlt.y, { steps: 6 });
  await page.mouse.up();
  const geomPlainE = await geometryState();
  const plainGrowth = geomPlainE.crop.w - altStart.crop.w;
  check('sanity: the plain (no-alt) E-handle drag actually grew w', plainGrowth > 1e-6, {
    before: altStart.crop.w,
    after: geomPlainE.crop.w,
  });

  await setGeometry(altStart); // reseed the exact same start rect
  await page.mouse.move(eCenterAlt.x, eCenterAlt.y);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(eCenterAlt.x + 80, eCenterAlt.y, { steps: 6 });
  // still mid-drag with Alt held: the center-dot affordance should be showing
  const dotVisibleMidDrag = (await page.locator('[data-testid="crop-center-dot"]').count()) === 1;
  await page.keyboard.up('Alt');
  await page.mouse.up();
  const geomAltE = await geometryState();

  check(
    'alt-drag on "e" moves the WEST edge too (x actually changed, unlike the plain drag which pins it)',
    Math.abs(geomAltE.crop.x - altStart.crop.x) > 1e-6,
    { before: altStart.crop.x, after: geomAltE.crop.x }
  );
  check(
    'alt-drag on "e": the rect\'s center (x + w/2) is unchanged from the drag-start center',
    Math.abs(geomAltE.crop.x + geomAltE.crop.w / 2 - (altStart.crop.x + altStart.crop.w / 2)) < 1e-6,
    { before: altStart.crop.x + altStart.crop.w / 2, after: geomAltE.crop.x + geomAltE.crop.w / 2 }
  );
  const altGrowth = geomAltE.crop.w - altStart.crop.w;
  check(
    'alt-drag on "e" grows w by ~2x the plain (anchored) drag\'s growth for the identical pointer delta',
    Math.abs(altGrowth - 2 * plainGrowth) < 1e-3,
    { plainGrowth, altGrowth, ratio: altGrowth / plainGrowth }
  );
  check('the alt/center-resize dot was visible mid-drag while Alt was held', dotVisibleMidDrag, dotVisibleMidDrag);
  check(
    'the dot is gone once Alt is released and the drag ends (not stuck on)',
    (await page.locator('[data-testid="crop-center-dot"]').count()) === 0,
    await page.locator('[data-testid="crop-center-dot"]').count()
  );

  console.log('verify-crop (round-7 UX pack G §1: alt at the frame edge stops symmetrically, center still fixed):');
  // Center close to the LEFT edge (cx=0.15) so a big rightward drag saturates
  // the center clamp well before it would hit the right edge — the room on
  // the left (0.15) is the binding constraint, exactly the "min of both
  // sides' room" the brief calls for.
  await setGeometry({ crop: { x: 0.05, y: 0.3, w: 0.2, h: 0.2 }, angle: 0 });
  const edgeStart = await geometryState();
  const cxEdgeStart = edgeStart.crop.x + edgeStart.crop.w / 2;
  const eHandleEdge = page.locator('[data-testid="crop-handle-e"]');
  await eHandleEdge.scrollIntoViewIfNeeded();
  const eBoxEdge = await eHandleEdge.boundingBox();
  await page.mouse.move(eBoxEdge.x + eBoxEdge.width / 2, eBoxEdge.y + eBoxEdge.height / 2);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(eBoxEdge.x + 900, eBoxEdge.y + eBoxEdge.height / 2, { steps: 6 }); // drag far past the right edge
  await page.keyboard.up('Alt');
  await page.mouse.up();
  const geomEdge = await geometryState();
  check(
    'alt-drag saturated at the frame edge WITHOUT drifting the center',
    Math.abs(geomEdge.crop.x + geomEdge.crop.w / 2 - cxEdgeStart) < 1e-6,
    { cxEdgeStart, cxAfter: geomEdge.crop.x + geomEdge.crop.w / 2 }
  );
  check('the cap used the SMALLER side\'s room (west, 0.15) — west edge stops exactly at 0', Math.abs(geomEdge.crop.x) < 1e-6, geomEdge.crop);
  check('…so w saturates at 2× that room (0.3)', Math.abs(geomEdge.crop.w - 2 * cxEdgeStart) < 1e-6, geomEdge.crop);

  console.log('verify-crop (round-7 UX pack G §1: alt + ratio-lock corner keeps CENTER and RATIO):');
  await page.locator('[data-testid="crop-ratio"]').selectOption('1:1');
  await setGeometry({ crop: { x: 0.6, y: 0.6, w: 0.2, h: 0.2 }, angle: 0 });
  const seStartAlt = await geometryState();
  const cxSeAlt = seStartAlt.crop.x + seStartAlt.crop.w / 2;
  const cySeAlt = seStartAlt.crop.y + seStartAlt.crop.h / 2;
  const seHandleAlt = page.locator('[data-testid="crop-handle-se"]');
  await seHandleAlt.scrollIntoViewIfNeeded();
  const seBoxAlt = await seHandleAlt.boundingBox();
  await page.mouse.move(seBoxAlt.x + seBoxAlt.width / 2, seBoxAlt.y + seBoxAlt.height / 2);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(seBoxAlt.x + 900, seBoxAlt.y + 900, { steps: 6 }); // drag far past both edges
  await page.keyboard.up('Alt');
  await page.mouse.up();
  const geomSeAlt = await geometryState();
  check(
    'alt+ratio-lock corner: center (x+w/2, y+h/2) unchanged from the drag-start center',
    Math.abs(geomSeAlt.crop.x + geomSeAlt.crop.w / 2 - cxSeAlt) < 1e-6 && Math.abs(geomSeAlt.crop.y + geomSeAlt.crop.h / 2 - cySeAlt) < 1e-6,
    { before: { cx: cxSeAlt, cy: cySeAlt }, after: { cx: geomSeAlt.crop.x + geomSeAlt.crop.w / 2, cy: geomSeAlt.crop.y + geomSeAlt.crop.h / 2 } }
  );
  const seAltOutputAr = (geomSeAlt.crop.w * baselineDims.width) / (geomSeAlt.crop.h * baselineDims.height);
  check('alt+ratio-lock corner: aspect ratio survived the clamp (output w/h ≈ 1:1)', Math.abs(seAltOutputAr - 1) < 0.02, {
    crop: geomSeAlt.crop,
    seAltOutputAr,
  });
  check(
    'alt+ratio-lock corner: rect stays inside the frame ([0,1] on both axes)',
    geomSeAlt.crop.x >= -1e-6 && geomSeAlt.crop.y >= -1e-6 && geomSeAlt.crop.x + geomSeAlt.crop.w <= 1 + 1e-6 && geomSeAlt.crop.y + geomSeAlt.crop.h <= 1 + 1e-6,
    geomSeAlt.crop
  );

  console.log('verify-crop (round-7 UX pack G §1: UI legibility — hover-only dot, hint line):');
  await page.locator('[data-testid="crop-ratio"]').selectOption('free');
  await setGeometry({ crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0 });
  check('the "⌥ = resize from center" hint is always present in crop mode', (await page.locator('[data-testid="crop-alt-hint"]').textContent())?.includes('center'), await page.locator('[data-testid="crop-alt-hint"]').textContent());
  const seHandleHover = page.locator('[data-testid="crop-handle-se"]');
  await seHandleHover.scrollIntoViewIfNeeded();
  await seHandleHover.hover();
  check('hovering a handle WITHOUT Alt held shows no center dot', (await page.locator('[data-testid="crop-center-dot"]').count()) === 0, await page.locator('[data-testid="crop-center-dot"]').count());
  await page.keyboard.down('Alt');
  check('hovering a handle WITH Alt held shows the center dot (no drag needed)', (await page.locator('[data-testid="crop-center-dot"]').count()) === 1, await page.locator('[data-testid="crop-center-dot"]').count());
  await page.keyboard.up('Alt');
  check('releasing Alt while still hovering hides the dot again', (await page.locator('[data-testid="crop-center-dot"]').count()) === 0, await page.locator('[data-testid="crop-center-dot"]').count());
  await page.mouse.move(10, 10); // move off the handle so it doesn't affect later sections

  // restore Free ratio + identity, exit crop mode — back to baseline for the sections below
  await page.locator('[data-testid="crop-ratio"]').selectOption('free');
  await page.locator('[data-testid="crop-reset"]').click();
  await page.locator('[data-testid="crop-done"]').click();
  await waitForOutputDims(baselineDims.width, baselineDims.height);

  console.log('verify-crop (sidecar round-trip):');
  await setGeometry({ crop: { x: 0.1, y: 0.2, w: 0.6, h: 0.5 }, angle: 7.5 });
  const sidecarW = Math.round(baselineDims.width * 0.6);
  const sidecarH = Math.round(baselineDims.height * 0.5);
  await waitForOutputDims(sidecarW, sidecarH, 1);
  const savedDims = await outputDims();
  await page.keyboard.press('Meta+s');
  await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, ARW_PATH);
  await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });
  const reopenedGeometry = await geometryState();
  check(
    'reopen restores the geometry values',
    reopenedGeometry.crop.x === 0.1 &&
      reopenedGeometry.crop.y === 0.2 &&
      reopenedGeometry.crop.w === 0.6 &&
      reopenedGeometry.crop.h === 0.5 &&
      reopenedGeometry.angle === 7.5,
    reopenedGeometry
  );
  await waitForOutputDims(savedDims.width, savedDims.height);
  const reopenedDims = await outputDims();
  check(
    'reopen outputDims match the saved crop',
    reopenedDims.width === savedDims.width && reopenedDims.height === savedDims.height,
    { savedDims, reopenedDims }
  );

  console.log('verify-crop (export honors the crop):');
  await setGeometry({ crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, angle: 0 });
  const img = await page.evaluate(() => window.__debug.imageState());
  const expectedW = Math.round(0.5 * img.fullWidth);
  const expectedH = Math.round(0.5 * img.fullHeight);
  await page.evaluate((p) => window.__debug.exportImageTo(p), OUT_JPG);
  await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
  const exportState = await page.evaluate(() => window.__debug.exportState());
  check('export completes without error', exportState.status === 'idle', exportState);
  const exported = await sharp(OUT_JPG).metadata();
  check('exported dims ≈ 0.5× full-res dims', exported.width === expectedW && exported.height === expectedH, {
    expected: { w: expectedW, h: expectedH },
    actual: { w: exported.width, h: exported.height },
  });
  check(
    'exported aspect ratio matches the crop aspect (within rounding)',
    Math.abs(exported.width / exported.height - expectedW / expectedH) < 0.01,
    { ratio: exported.width / exported.height, expectedRatio: expectedW / expectedH }
  );

  // --- Perspective in the resample pass (docs/spec/perspective.md items 1-3,
  // 6, 7; brief K3). Expected positions are computed HERE from the spec's
  // formulas — never by importing perspective.ts — over a synthetic image
  // of white dots on black, then found again in the preview readback and the
  // full-res export by a thresholded centroid near the expected spot.
  console.log('verify-crop (perspective: zero perspective never creates the perspective pipeline):');
  const rendererStats = () => page.evaluate(() => window.__debug.rendererStats());
  check(
    'no perspective so far: perspective resample pipeline not created',
    (await rendererStats())?.resamplePerspectivePipelineCreated === false,
    await rendererStats()
  );

  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, MARKS_JPG);
  await page.waitForFunction(
    ([w, h]) => {
      const s = window.__debug?.imageState();
      return s?.status === 'ready' && s.fullWidth === w && s.fullHeight === h;
    },
    [MARKS_W, MARKS_H],
    { timeout: 120_000 }
  );
  await page.waitForFunction(() => window.__debug.histogramState() !== null, null, { timeout: 30_000 });
  const marksImg = await page.evaluate(() => window.__debug.imageState());

  // One geometry state → output dims at a given oriented frame size.
  const outDimsFor = (geo, W, H) => ({ w: Math.max(1, Math.round(geo.crop.w * W)), h: Math.max(1, Math.round(geo.crop.h * H)) });

  /**
   * Expected output position (output px, continuous; texel i spans [i, i+1])
   * of a source dot at normalized (u, v) of the DECODED (unoriented) image,
   * for an oriented frame of W×H px. Spec formulas: k = −(κ/R)·(h, v)/100,
   * κ = 0.5, R = half diagonal; forward r = rot(q − O, +a), w = 1 + k·r,
   * p = O + r/w, with rot(v, a) = (x·c + y·s, y·c − x·s) (y-down, +a = CCW on
   * screen). quarterTurns 1 maps source (u, v) → oriented (v, 1 − u).
   */
  const expectedOut = (geo, u, v, W, H) => {
    const qt = geo.orientation?.quarterTurns ?? 0;
    const [ou, ov] = qt === 1 ? [v, 1 - u] : [u, v];
    const qx = ou * W;
    const qy = ov * H;
    const R = Math.hypot(W, H) / 2;
    const kx = (-(PERSPECTIVE_KAPPA_SPEC / R) * geo.perspective.horizontal) / 100;
    const ky = (-(PERSPECTIVE_KAPPA_SPEC / R) * geo.perspective.vertical) / 100;
    const a = (geo.angle * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const ux = qx - W / 2;
    const uy = qy - H / 2;
    const rx = ux * c + uy * s;
    const ry = uy * c - ux * s;
    const w = 1 + kx * rx + ky * ry;
    return { x: W / 2 + rx / w - geo.crop.x * W, y: H / 2 + ry / w - geo.crop.y * H };
  };

  /** Thresholded centroid of bright pixels within ±rad of (ex, ey) in an RGBA buffer of width×height. */
  const centroidNear = (px, width, height, ex, ey, rad, channels = 1) => {
    let sx = 0;
    let sy = 0;
    let m = 0;
    for (let y = Math.max(0, Math.floor(ey - rad)); y < Math.min(height, Math.ceil(ey + rad)); y++) {
      for (let x = Math.max(0, Math.floor(ex - rad)); x < Math.min(width, Math.ceil(ex + rad)); x++) {
        const i = (y * width + x) * channels;
        const l = px[i + (channels === 4 ? 1 : 0)];
        if (l < 128) continue;
        sx += x + 0.5;
        sy += y + 0.5;
        m++;
      }
    }
    return m > 0 ? { x: sx / m, y: sy / m, m } : null;
  };

  /** Max position error (output px) over every dot whose expected spot is well inside the output. */
  const dotErrors = (px, width, height, channels, geo, W, H, searchRad) => {
    let maxErr = 0;
    let n = 0;
    const misses = [];
    for (const [u, v] of MARK_DOTS) {
      const e = expectedOut(geo, u, v, W, H);
      if (e.x < searchRad || e.y < searchRad || e.x > width - searchRad || e.y > height - searchRad) continue;
      const c = centroidNear(px, width, height, e.x, e.y, searchRad, channels);
      if (!c) {
        misses.push([u, v]);
        continue;
      }
      maxErr = Math.max(maxErr, Math.hypot(c.x - e.x, c.y - e.y));
      n++;
    }
    return { maxErr, n, misses };
  };

  const setMarksGeometry = async (geo) => {
    await setGeometry(geo);
    const od = geo.orientation?.quarterTurns % 2 === 1 ? [marksImg.height, marksImg.width] : [marksImg.width, marksImg.height];
    const d = outDimsFor(geo, od[0], od[1]);
    await waitForOutputDims(d.w, d.h, 1);
    // the plan lands asynchronously after the dims; a second readback-free wait on the frame
    await page.waitForTimeout(400);
  };
  // Pixels cross the page boundary as the GREEN channel only, base64 —
  // a full-frame number[] would be tens of millions of JSON numbers. (The
  // packing is inlined in both evaluates: page functions cannot share code.)
  const previewPixels = async () => {
    const d = await outputDims();
    const b64 = await page.evaluate(async ([w, h]) => {
      const rgba = await window.__debug.encodedCropForVerify(0, 0, w, h);
      const n = rgba.length / 4;
      const g = new Uint8Array(n);
      for (let i = 0; i < n; i++) g[i] = rgba[i * 4 + 1];
      let bin = '';
      for (let i = 0; i < n; i += 0x8000) bin += String.fromCharCode.apply(null, g.subarray(i, i + 0x8000));
      return btoa(bin);
    }, [d.width, d.height]);
    return { px: Buffer.from(b64, 'base64'), width: d.width, height: d.height };
  };
  const exportPixels = async () => {
    const r = await page.evaluate(async () => {
      const out = await window.__debug.exportPixelsForVerify({ bits: 8, colorSpace: 'srgb' });
      const rgba = out.data;
      const n = rgba.length / 4;
      const g = new Uint8Array(n);
      for (let i = 0; i < n; i++) g[i] = rgba[i * 4 + 1];
      let bin = '';
      for (let i = 0; i < n; i += 0x8000) bin += String.fromCharCode.apply(null, g.subarray(i, i + 0x8000));
      return { b64: btoa(bin), width: out.width, height: out.height };
    });
    return { px: Buffer.from(r.b64, 'base64'), width: r.width, height: r.height };
  };

  const persCases = [
    { name: 'V −60 (top widens)', geo: { crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0, perspective: { vertical: -60, horizontal: 0 } } },
    { name: 'H +50 (right widens)', geo: { crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0, perspective: { vertical: 0, horizontal: 50 } } },
    {
      name: 'V +40, H −30, angle 5°, crop',
      geo: { crop: { x: 0.1, y: 0.12, w: 0.75, h: 0.7 }, angle: 5, perspective: { vertical: 40, horizontal: -30 } },
    },
    {
      name: 'V +40, H −30, angle 5°, crop, 90° turn',
      geo: {
        crop: { x: 0.1, y: 0.12, w: 0.75, h: 0.7 },
        angle: 5,
        orientation: { quarterTurns: 1, flipH: false },
        perspective: { vertical: 40, horizontal: -30 },
      },
    },
  ];

  console.log('verify-crop (perspective: zero perspective is byte-identical and pipeline-free):');
  const zeroGeo = { ...persCases[2].geo, perspective: { vertical: 0, horizontal: 0 } };
  await setMarksGeometry(zeroGeo);
  const zeroPreview = await previewPixels();
  const zeroExport = await exportPixels();
  check(
    'zero perspective (angle + crop active): perspective pipeline still not created',
    (await rendererStats())?.resamplePerspectivePipelineCreated === false,
    await rendererStats()
  );
  const zeroPos = dotErrors(zeroPreview.px, zeroPreview.width, zeroPreview.height, 1, zeroGeo, marksImg.width, marksImg.height, 14);
  check(`zero perspective: dots sit where angle + crop alone put them (≤1.5 px; max ${zeroPos.maxErr.toFixed(2)} over ${zeroPos.n})`, zeroPos.maxErr <= 1.5 && zeroPos.misses.length === 0 && zeroPos.n >= 10, zeroPos);

  for (const { name, geo } of persCases) {
    console.log(`verify-crop (perspective: ${name}):`);
    await setMarksGeometry(geo);
    const turned = geo.orientation?.quarterTurns === 1;
    const pW = turned ? marksImg.height : marksImg.width;
    const pH = turned ? marksImg.width : marksImg.height;
    const fW = turned ? marksImg.fullHeight : marksImg.fullWidth;
    const fH = turned ? marksImg.fullWidth : marksImg.fullHeight;
    const prev = await previewPixels();
    const exp = await exportPixels();
    const pe = dotErrors(prev.px, prev.width, prev.height, 1, geo, pW, pH, 14);
    const ee = dotErrors(exp.px, exp.width, exp.height, 1, geo, fW, fH, 18);
    check(`preview: every dot within 1.5 px of the spec position (${pe.n} dots, max ${pe.maxErr.toFixed(2)} px)`, pe.maxErr <= 1.5 && pe.misses.length === 0 && pe.n >= 10, pe);
    check(`export: every dot within 1.5 px of the spec position (${ee.n} dots, max ${ee.maxErr.toFixed(2)} px)`, ee.maxErr <= 1.5 && ee.misses.length === 0 && ee.n >= 10, ee);
    // centre stays put: the dot at the frame centre is expected at O − crop origin
    const cP = centroidNear(prev.px, prev.width, prev.height, pW / 2 - geo.crop.x * pW, pH / 2 - geo.crop.y * pH, 14);
    check(
      'centre of the frame does not move (preview, ≤1 px)',
      cP && Math.hypot(cP.x - (pW / 2 - geo.crop.x * pW), cP.y - (pH / 2 - geo.crop.y * pH)) <= 1,
      cP
    );
    // preview vs export agree in NORMALIZED position, dot by dot
    let maxNorm = 0;
    for (const [u, v] of MARK_DOTS) {
      const ep = expectedOut(geo, u, v, pW, pH);
      const ef = expectedOut(geo, u, v, fW, fH);
      if (ep.x < 14 || ep.y < 14 || ep.x > prev.width - 14 || ep.y > prev.height - 14) continue;
      const a = centroidNear(prev.px, prev.width, prev.height, ep.x, ep.y, 14);
      const b = centroidNear(exp.px, exp.width, exp.height, ef.x, ef.y, 18);
      if (!a || !b) continue;
      maxNorm = Math.max(maxNorm, Math.abs(a.x / prev.width - b.x / exp.width), Math.abs(a.y / prev.height - b.y / exp.height));
    }
    check(`preview and export agree in normalized position (≤ 0.001; max ${maxNorm.toFixed(5)})`, maxNorm <= 0.001, maxNorm);
    const at = (u, v) => {
      const e = expectedOut(geo, u, v, pW, pH);
      return centroidNear(prev.px, prev.width, prev.height, e.x, e.y, 14);
    };
    if (name.startsWith('V −60')) {
      // spec item 1: negative vertical widens the TOP. Measured directly on
      // the preview: the outer top dots spread apart, the outer bottom dots close in.
      const tl = at(0.2, 0.2), tr = at(0.8, 0.2), bl = at(0.2, 0.8), br = at(0.8, 0.8);
      const src = 0.6 * pW;
      check('V −60: top row spacing grows, bottom row spacing shrinks', tl && tr && bl && br && tr.x - tl.x > src * 1.05 && br.x - bl.x < src * 0.95, {
        top: tr && tl && tr.x - tl.x,
        bottom: br && bl && br.x - bl.x,
        src,
      });
    }
    if (name.startsWith('H +50')) {
      // mirror of item 1: positive horizontal widens the RIGHT side.
      const lt = at(0.2, 0.2), lb = at(0.2, 0.8), rt = at(0.8, 0.2), rb = at(0.8, 0.8);
      const src = 0.6 * pH;
      check('H +50: right column spacing grows, left column spacing shrinks', lt && lb && rt && rb && rb.y - rt.y > src * 1.05 && lb.y - lt.y < src * 0.95, {
        right: rb && rt && rb.y - rt.y,
        left: lb && lt && lb.y - lt.y,
        src,
      });
    }
  }
  check(
    'a non-zero perspective plan created the perspective pipeline',
    (await rendererStats())?.resamplePerspectivePipelineCreated === true,
    await rendererStats()
  );

  console.log('verify-crop (perspective: back to zero restores the pixels exactly):');
  await setMarksGeometry(zeroGeo);
  const backPreview = await previewPixels();
  const backExport = await exportPixels();
  const sameBytes = (a, b) => a.width === b.width && a.height === b.height && a.px.equals(b.px);
  check('preview pixels identical to the zero-perspective render before', sameBytes(zeroPreview, backPreview), {
    a: [zeroPreview.width, zeroPreview.height],
    b: [backPreview.width, backPreview.height],
  });
  check('export pixels identical to the zero-perspective render before', sameBytes(zeroExport, backExport), {
    a: [zeroExport.width, zeroExport.height],
    b: [backExport.width, backExport.height],
  });
} finally {
  await app.close();
  if (existsSync(SIDECAR)) unlinkSync(SIDECAR);
  const marksLook = lookPathFor(MARKS_JPG);
  if (existsSync(marksLook)) unlinkSync(marksLook);
  rmSync(MARKS_DIR, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
