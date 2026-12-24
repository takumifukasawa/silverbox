/**
 * Perspective controls in crop mode (docs/spec/perspective.md 12-15, 20),
 * driven by real mouse and keyboard input on the crop overlay and its bar.
 * The rendering itself is verify-perspective.mjs.
 *
 * "No void" is decided without the app's own crop math, in two ways:
 *  - every geometry the app writes during a gesture (sampled after each mouse
 *    move): the crop's four corners go through the brief's inverse formula
 *    (scripts/lib/perspectiveRef.mjs) and must land inside the photo;
 *  - at the end of a gesture: the photo is plain white, so one dark pixel in
 *    the exported crop is void.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, seedLibraryDir } from './lib/testProject.mjs';
import { anchorToUvRef, perspectiveFrameRef, uvToAnchorRef } from './lib/perspectiveRef.mjs';
import { dragNumber, dragNumberThrough, focusNumber, numberField, readNumber, setNumber } from './lib/ui.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
ensureTestProjectEnv();

const W = 1500;
const H = 1000;
const MIN_SIDE = 0.05;
const FULL = { x: 0, y: 0, w: 1, h: 1 };
const FIX_DIR = mkdtempSync(join(tmpdir(), 'silverbox-verify-perspective-ui-'));
const WHITE_JPG = join(FIX_DIR, 'persp-white.jpg');
await sharp({ create: { width: W, height: H, channels: 3, background: '#fff' } }).jpeg({ quality: 100 }).toFile(WHITE_JPG);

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
const cropDist = (a, b) => Math.max(...['x', 'y', 'w', 'h'].map((k) => Math.abs(a[k] - b[k])));

/** Worst distance (px) of a crop corner outside the photo, by the brief's inverse formula. */
function voidPx(geo, crop = geo.crop) {
  const f = perspectiveFrameRef({ ...geo, crop }, W, H);
  let worst = 0;
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const a = uvToAnchorRef(f, u, v);
    if (!a) return Infinity;
    worst = Math.max(worst, -a[0], -a[1], a[0] - f.W, a[1] - f.H);
  }
  return worst;
}
const inUnit = (c) => c.x >= -1e-9 && c.y >= -1e-9 && c.x + c.w <= 1 + 1e-9 && c.y + c.h <= 1 + 1e-9;
const sizeOk = (c) => c.w >= MIN_SIDE - 1e-12 && c.h >= MIN_SIDE - 1e-12;
const cropOk = (geo) => voidPx(geo) <= 0.01 && inUnit(geo.crop) && sizeOk(geo.crop);
/** The crop scaled about its centre. */
const scaled = (c, s) => ({ x: c.x + (c.w * (1 - s)) / 2, y: c.y + (c.h * (1 - s)) / 2, w: c.w * s, h: c.h * s });

const ownUserData = !process.env.SILVERBOX_USER_DATA;
const userDataDir = process.env.SILVERBOX_USER_DATA ?? seedLibraryDir(mkdtempSync(join(tmpdir(), 'silverbox-verify-perspective-ui-userdata-')));
const app = await electron.launch({ args: [projectRoot], env: { ...process.env, SILVERBOX_USER_DATA: userDataDir } });
const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });
  await page.evaluate((p) => {
    void window.__openImageByPath(p);
  }, WHITE_JPG);
  await page.waitForFunction(() => window.__debug?.imageState().status === 'ready' && window.__debug.histogramState() !== null, null, { timeout: 60_000 });

  const id = (testId) => page.locator(`[data-testid="${testId}"]`);
  const V = id('crop-vertical');
  const HZ = id('crop-horizontal');
  const ANGLE = id('crop-angle-slider');
  const geometry = () => page.evaluate(() => window.__debug.geometryState());
  const past = () => page.evaluate(() => window.__debug.historyState().past);
  const undo = () => page.evaluate(() => window.__debug.undo());
  const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const geo = (crop, { angle = 0, v = 0, h = 0, turns = 0 } = {}) => ({
    crop,
    angle,
    orientation: { quarterTurns: turns, flipH: false },
    perspective: { vertical: v, horizontal: h },
  });
  const set = async (g) => {
    await page.evaluate((x) => window.__debug.setGeometry(x), g);
    await settle();
    return geometry();
  };
  /** Darkest channel of the exported crop, 0..255 (white photo: anything dark is void). */
  const darkest = () =>
    page.evaluate(async () => {
      const out = await window.__debug.exportPixelsForVerify({ bits: 8, colorSpace: 'srgb' });
      let min = 255;
      for (let i = 0; i < out.data.length; i += 4) min = Math.min(min, out.data[i], out.data[i + 1], out.data[i + 2]);
      return min;
    });
  /** One mouse gesture through `points` (client px); returns the geometry after every step. */
  const gesture = async (from, points, { steps = 6 } = {}) => {
    const trace = [];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    let p = from;
    for (const q of points) {
      for (let i = 1; i <= steps; i++) {
        await page.mouse.move(p.x + ((q.x - p.x) * i) / steps, p.y + ((q.y - p.y) * i) / steps);
        trace.push(await geometry());
      }
      p = q;
    }
    await page.mouse.up();
    await settle();
    return trace;
  };
  const centreOf = async (locator) => {
    const b = await locator.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const checkTrace = async (name, trace) => {
    const bad = trace.find((g) => !cropOk(g));
    check(`${name}: no void and no side under 0.05 at any of ${trace.length} steps`, trace.length > 0 && !bad, bad && { bad, voidPx: voidPx(bad) });
    const dark = await darkest();
    check(`${name}: the exported crop has no dark pixel`, dark >= 250, dark);
  };

  // -------------------------------------------------------------------------
  console.log('verify-perspective-ui (zero perspective: today\'s numbers):');
  // golden numbers of the build before the controls existed, same input
  await id('crop-toggle').click();
  await id('crop-overlay').waitFor();
  await set(geo({ x: 0.1, y: 0.15, w: 0.7, h: 0.6 }));
  const zeroGolden = [
    {crop: {x: 0.10802300965723499, y: 0.1354992431519777, w: 0.7, h: 0.6}, angle: -12, orientation: {quarterTurns: 0, flipH: false}, perspective: {vertical: 0, horizontal: 0}},
    {crop: {x: 0.25802300965723496, y: 0.1354992431519777, w: 0.4, h: 0.6}, angle: -12, orientation: {quarterTurns: 0, flipH: false}, perspective: {vertical: 0, horizontal: 0}},
    {crop: {x: 0.25802300965723496, y: 0.1354992431519777, w: 0.4, h: 0.6}, angle: -12, orientation: {quarterTurns: 1, flipH: false}, perspective: {vertical: 0, horizontal: 0}},
    {crop: {x: 0.25802300965723496, y: 0.1354992431519777, w: 0.4, h: 0.6}, angle: -12, orientation: {quarterTurns: 1, flipH: true}, perspective: {vertical: 0, horizontal: 0}},
    {crop: {x: 0.21313120284035814, y: 0.16012986651249433, w: 0.4, h: 0.6}, angle: 20, orientation: {quarterTurns: 1, flipH: true}, perspective: {vertical: 0, horizontal: 0}},
    {crop: {x: 0.21313120284035814, y: 0.16012986651249433, w: 0.4, h: 0.6}, angle: 20, orientation: {quarterTurns: 0, flipH: true}, perspective: {vertical: 0, horizontal: 0}},
  ];
  const zeroSteps = [
    ['angle +12', () => setNumber(ANGLE, 12)],
    ['ratio 1:1', () => id('crop-ratio').selectOption('1:1')],
    ['rotate left', () => id('crop-rotate-left').click()],
    ['flip', () => id('crop-flip').click()],
    ['angle -20', () => setNumber(ANGLE, -20)],
    ['rotate right', () => id('crop-rotate-right').click()],
  ];
  for (const [i, [name, act]] of zeroSteps.entries()) {
    await act();
    await settle();
    const g = await geometry();
    check(`zero perspective, ${name}: the geometry is exactly the one before this feature`, same(g, zeroGolden[i]), g);
  }
  await id('crop-ratio').selectOption('free');

  // -------------------------------------------------------------------------
  console.log('verify-perspective-ui (Vertical / Horizontal drags, spec 12 and 13):');
  check('the bar shows both fields at 0', (await readNumber(V)) === 0 && (await readNumber(HZ)) === 0, null);
  for (const { name, field, axis, start, stops, end } of [
    { name: 'Vertical, full frame', field: V, axis: 'vertical', start: geo(FULL), stops: [-40, -100, 70], end: -60 },
    { name: 'Horizontal, off-centre crop with angle', field: HZ, axis: 'horizontal', start: geo({ x: 0.2, y: 0.2, w: 0.5, h: 0.45 }, { angle: 5 }), stops: [50, -100, 100], end: 80 },
    { name: 'Vertical, on top of Horizontal', field: V, axis: 'vertical', start: geo({ x: 0.25, y: 0.3, w: 0.4, h: 0.4 }, { h: 30 }), stops: [-90, 90], end: 75 },
  ]) {
    const g0 = await set(start);
    check(`${name}: the starting crop is void-free (case set-up)`, cropOk(g0), voidPx(g0));

    // out and back to the start value inside one drag
    const n0 = await past();
    const startValue = g0.perspective[axis];
    await dragNumberThrough(page, field, [...stops, startValue]);
    await settle();
    const back = await geometry();
    check(`${name}: a drag that returns to the start value returns the crop exactly`, same(back, g0), { g0, back });
    check(`${name}: that drag is one undo entry`, (await past()) === n0 + 1, (await past()) - n0);
    await undo();

    // sampled drag to the end value
    const n1 = await past();
    const box = await numberField(field).boundingBox();
    const at = (v) => ({ x: box.x + ((v + 100) / 200) * box.width, y: box.y + box.height / 2 });
    const trace = await gesture(at(startValue > 0 ? -50 : 50), [...stops, end].map(at), { steps: 5 });
    const g1 = await geometry();
    check(`${name}: the drag ends at ${end}`, Math.abs(g1.perspective[axis] - end) <= 1, g1.perspective);
    check(`${name}: one drag = one undo entry`, (await past()) === n1 + 1, (await past()) - n1);
    await checkTrace(name, trace);
    check(`${name}: angle, orientation and the other value stay`, same({ ...g1.perspective, [axis]: 0 }, { ...g0.perspective, [axis]: 0 }) && g1.angle === g0.angle && same(g1.orientation, g0.orientation), g1);
    check(`${name}: never larger than at drag start, aspect kept`, trace.every((g) => g.crop.w <= g0.crop.w + 1e-9 && Math.abs(g.crop.w / g.crop.h - g0.crop.w / g0.crop.h) < 1e-6), g1.crop);
    // largest: the start size itself, or half a percent more on this centre must show void
    const bigger = scaled(g1.crop, 1.005);
    check(`${name}: the crop is the largest that fits on its centre`, cropDist(g1.crop, scaled(g1.crop, g0.crop.w / g1.crop.w)) < 1e-9 || voidPx(g1, bigger) > 0.01, { crop: g1.crop, void: voidPx(g1, bigger) });
    // the subject: the photo point under the crop's centre
    const centre = uvToAnchorRef(perspectiveFrameRef(g0, W, H), 0.5, 0.5);
    const now = anchorToUvRef(perspectiveFrameRef(g1, W, H), centre[0], centre[1]);
    const offPx = Math.hypot((now[0] - 0.5) * g1.crop.w * W, (now[1] - 0.5) * g1.crop.h * H);
    check(`${name}: the subject under the crop centre stays there (${offPx.toFixed(3)} px)`, offPx < 0.01, { now });
    await undo();
    check(`${name}: undo restores the geometry before the drag`, same(await geometry(), g0), null);
  }

  // Escape in the middle of a drag
  {
    const g0 = await set(geo({ x: 0.12, y: 0.15, w: 0.7, h: 0.7 }, { angle: 4, v: 20 }));
    const n0 = await past();
    const box = await numberField(V).boundingBox();
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.05, box.y + box.height / 2, { steps: 5 });
    const mid = await geometry();
    const nMid = await past();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await settle();
    const g1 = await geometry();
    check('Escape set-up: the drag had changed the crop', mid.perspective.vertical < -50 && !same(mid.crop, g0.crop), mid);
    check('Escape during a drag restores values and crop exactly', same(g1, g0), { g0, g1 });
    check('…and stays in crop mode', (await id('crop-overlay').count()) === 1, null);
    check('…and the cancelled drag left at most one undo entry, the restore none', nMid === n0 + 1 && (await past()) <= nMid, { n0, nMid, past: await past() });
    if ((await past()) > n0) await undo();
    check('…whose undo changes nothing', same(await geometry(), g0), await geometry());
  }

  // typed values, resets, key steps
  {
    const g0 = await set(geo(FULL));
    const n0 = await past();
    await setNumber(V, -45);
    const g1 = await geometry();
    check('typed value: committed, crop fitted, one undo entry', g1.perspective.vertical === -45 && cropOk(g1) && (await past()) === n0 + 1, g1);
    await setNumber(V, -70);
    check('a second typed value is an undo entry of its own', (await past()) === n0 + 2, (await past()) - n0);
    await page.waitForTimeout(600); // vernia-ui ignores a double-click within 500 ms of the last drag
    await numberField(V).dblclick();
    await settle();
    const g2 = await geometry();
    check('double-click resets to 0 as one more undo entry', g2.perspective.vertical === 0 && (await past()) === n0 + 3, { g2, n: (await past()) - n0 });
    check('a reset does not grow the crop', g2.crop.w <= g1.crop.w && cropOk(g2), g2.crop);
    await undo();
    await undo();
    check('undo steps back through reset and typed values one by one', same(await geometry(), g1), null);
    await undo();
    check('…to the start', same(await geometry(), g0), null);

    await focusNumber(HZ);
    const n1 = await past();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
    const up = await geometry();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
    const down = await geometry();
    check('a run of arrow keys is one undo entry', up.perspective.horizontal > 0 && up.crop.w < 1 && (await past()) === n1 + 1, { up, n: (await past()) - n1 });
    check('…and stepping back to 0 returns the crop exactly', same(down, g0), down);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
    const n2 = await past();
    await page.keyboard.press('Backspace');
    await settle();
    check('Backspace after a run of steps is a reset, an undo entry of its own', (await geometry()).perspective.horizontal === 0 && (await past()) === n2 + 1, (await past()) - n2);
  }
  // the Angle field keeps the same undo rules
  {
    const g0 = await set(geo(FULL));
    const n0 = await past();
    await setNumber(ANGLE, 5);
    await setNumber(ANGLE, 10);
    await page.waitForTimeout(600); // as above
    await numberField(ANGLE).dblclick();
    await settle();
    check('Angle: two typed values and a reset are three undo entries', (await geometry()).angle === 0 && (await past()) === n0 + 3, { angle: (await geometry()).angle, n: (await past()) - n0 });
    await undo();
    const back = (await geometry()).angle;
    await undo();
    check('Angle: undo steps back through them one by one', back === -10 && (await geometry()).angle === -5, { back, angle: (await geometry()).angle });
    await undo();
    check('Angle: …to the start', same(await geometry(), g0), await geometry());
    await focusNumber(ANGLE);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
    check('Angle: a run of three arrow keys is one undo entry of 0.3°', (await past()) === n0 + 1 && Math.abs((await geometry()).angle + 0.3) < 1e-9, { angle: (await geometry()).angle, n: (await past()) - n0 });
    await page.keyboard.press('Backspace');
    check('Angle: Backspace after them is an entry of its own', (await past()) === n0 + 2 && (await geometry()).angle === 0, { angle: (await geometry()).angle, n: (await past()) - n0 });
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective-ui (move, resize, ratio, angle, rotate with perspective, spec 14):');
  const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const clampPoint = (p) => ({ x: Math.min(vp.w - 2, Math.max(2, p.x)), y: Math.min(vp.h - 2, Math.max(2, p.y)) });
  const HARD = { angle: 7, v: -60, h: 45 };
  const small = geo({ x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, HARD);
  {
    const g0 = await set(small);
    check('case set-up: the small crop is void-free', cropOk(g0), voidPx(g0));
    const c = await centreOf(id('crop-rect'));
    const n0 = await past();
    // one drag around all directions, far past every edge
    const ring = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([dx, dy]) => clampPoint({ x: c.x + dx * 900, y: c.y + dy * 600 }));
    const trace = await gesture(c, ring, { steps: 5 });
    const g1 = await geometry();
    check('move: one undo entry', (await past()) === n0 + 1, (await past()) - n0);
    check('move: the size never changes', trace.every((g) => Math.abs(g.crop.w - 0.2) < 1e-9 && Math.abs(g.crop.h - 0.2) < 1e-9), trace.at(-1).crop);
    check('move: the crop reached the photo outline', voidPx(g1, scaled(g1.crop, 1.01)) > 0 || !inUnit(scaled(g1.crop, 1.01)), g1.crop);
    await checkTrace('move', trace);
  }
  for (const [h, dx, dy, opts] of [
    ['e', 900, 0], ['w', -900, 0], ['n', 0, -600], ['s', 0, 600], ['ne', 900, -600], ['se', 900, 600], ['sw', -900, 600], ['nw', -900, -600],
    ['se', -900, -600, { shrink: true }],
    ['ne', 900, -600, { alt: true }],
    ['se', 900, 600, { ratio: '3:2' }],
  ]) {
    await id('crop-ratio').selectOption('free');
    await set(small);
    if (opts?.ratio) {
      // picked again on this crop, so the start already has the ratio
      await id('crop-ratio').selectOption('free');
      await id('crop-ratio').selectOption(opts.ratio);
    }
    const g0 = await geometry();
    const from = await centreOf(id(`crop-handle-${h}`));
    if (opts?.alt) await page.keyboard.down('Alt');
    const trace = await gesture(from, [clampPoint({ x: from.x + dx, y: from.y + dy })]);
    if (opts?.alt) await page.keyboard.up('Alt');
    const g1 = trace.at(-1);
    const name = `resize ${h}${opts?.shrink ? ' to the minimum' : ''}${opts?.alt ? ' with Alt' : ''}${opts?.ratio ? ` at ${opts.ratio}` : ''}`;
    if (opts?.shrink) check(`${name}: both sides stop at 0.05`, Math.abs(g1.crop.w - MIN_SIDE) < 1e-9 && Math.abs(g1.crop.h - MIN_SIDE) < 1e-9, g1.crop);
    else check(`${name}: the crop grew`, g1.crop.w * g1.crop.h > g0.crop.w * g0.crop.h * 1.1, g1.crop);
    if (opts?.ratio) check(`${name}: the ratio holds`, Math.abs((g1.crop.w * W) / (g1.crop.h * H) - 1.5) < 1e-6, g1.crop);
    await checkTrace(name, trace);
  }
  await id('crop-ratio').selectOption('free');
  {
    // a wide and a thin start; the thin one has to grow a side to keep both the ratio and the minimum
    for (const [label, crop] of [['wide', null], ['thin', { x: 0.45, y: 0.3, w: 0.05, h: 0.3 }]]) {
      for (const [key, ar] of [['1:1', 1], ['16:9', 16 / 9], ['2:3', 2 / 3], ['original', W / H]]) {
        const g0 = await set(geo(crop ?? { x: 0.28, y: 0.3, w: 0.4, h: 0.35 }, HARD));
        const n0 = await past();
        await id('crop-ratio').selectOption('free');
        await id('crop-ratio').selectOption(key);
        await settle();
        const g1 = await geometry();
        const got = (g1.crop.w * W) / (g1.crop.h * H);
        check(`ratio ${key} from a ${label} crop: exact, void-free, one undo entry`, cropOk(g0) && Math.abs(got / ar - 1) < 1e-6 && cropOk(g1) && (await past()) === n0 + 1, { g1, got, steps: (await past()) - n0 });
      }
    }
    await id('crop-ratio').selectOption('free');
  }
  {
    const g0 = await set(geo({ x: 0.25, y: 0.28, w: 0.45, h: 0.4 }, { angle: 0, v: -60, h: 45 }));
    const box = await numberField(ANGLE).boundingBox();
    const at = (deg) => ({ x: box.x + ((deg + 45) / 90) * box.width, y: box.y + box.height / 2 });
    const n0 = await past();
    const trace = await gesture(at(20), [at(-44), at(44), at(15)], { steps: 6 });
    const g1 = await geometry();
    check('angle field: one drag is one undo entry', (await past()) === n0 + 1, (await past()) - n0);
    check('angle field: moved, perspective kept', Math.abs(g1.angle + 15) < 1 && same(g1.perspective, g0.perspective), g1);
    await checkTrace('angle field', trace);
  }
  {
    const g0 = await set(geo({ x: 0.25, y: 0.28, w: 0.45, h: 0.4 }, { angle: 3, v: -60, h: 45 }));
    const n0 = await past();
    const box0 = await id('crop-rect').boundingBox();
    const c = { x: box0.x + box0.width / 2, y: box0.y + box0.height / 2 };
    const from = await centreOf(id('crop-rotate-se'));
    const turn = (deg) => {
      const a = (deg * Math.PI) / 180;
      const [x, y] = [from.x - c.x, from.y - c.y];
      return { x: c.x + x * Math.cos(a) - y * Math.sin(a), y: c.y + x * Math.sin(a) + y * Math.cos(a) };
    };
    // sampled by hand: the on-screen box is part of the check
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    const trace = [];
    let boxDrift = 0;
    for (const deg of [5, 12, 20, 30, 20, 5, -10, -25, -35]) {
      const p = turn(deg);
      await page.mouse.move(p.x, p.y);
      await settle();
      trace.push(await geometry());
      const b = await id('crop-rect').boundingBox();
      boxDrift = Math.max(boxDrift, ...['x', 'y', 'width', 'height'].map((k) => Math.abs(b[k] - box0[k])));
    }
    check('corner rotation: the angle followed the pointer', Math.abs(trace.at(-1).angle - 38) < 1, trace.at(-1).angle);
    check(`corner rotation: the crop's box on screen stays put (max ${boxDrift.toFixed(2)} px)`, boxDrift <= 1, boxDrift);
    await page.mouse.move(from.x, from.y);
    await settle();
    check('corner rotation: back at the start point, the geometry is exactly the start', same(await geometry(), g0), await geometry());
    const p = turn(-25);
    await page.mouse.move(p.x, p.y);
    await page.mouse.up();
    await settle();
    check('corner rotation: one undo entry', (await past()) === n0 + 1, (await past()) - n0);
    await checkTrace('corner rotation', trace);
    await id('view-fit').click(); // the gesture zoomed the view
  }
  {
    // a crop that already shows void (hand-written look): the first drag repairs it
    await set(geo(FULL, { v: -80 }));
    const c = await centreOf(id('crop-rect'));
    await checkTrace('move of a crop that started with void', await gesture(c, [{ x: c.x + 40, y: c.y + 20 }]));
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective-ui (90°, flip, Reset, spec 15 and 20):');
  {
    const g0 = await set(geo({ x: 0.3, y: 0.2, w: 0.4, h: 0.5 }, { v: 30, h: -20 }));
    const { x, y, w, h } = g0.crop;
    for (const [button, v1, h1, crop1] of [
      ['crop-rotate-left', 20, 30, { x: y, y: 1 - x - w, w: h, h: w }],
      ['crop-rotate-right', -20, -30, { x: 1 - y - h, y: x, w: h, h: w }],
      ['crop-flip', 30, 20, { x: 1 - x - w, y, w, h }],
    ]) {
      await id(button).click();
      await settle();
      const g1 = await geometry();
      check(
        `${button}: values swap and the crop turns with the photo; the fields show it`,
        g1.perspective.vertical === v1 && g1.perspective.horizontal === h1 && cropDist(g1.crop, crop1) < 1e-9 && (await readNumber(V)) === v1 && (await readNumber(HZ)) === h1,
        g1
      );
      check(`${button}: the exported crop has no dark pixel`, (await darkest()) >= 250, null);
      await undo();
      await settle();
    }
    // with an angle the photo's outline is not symmetric, so the turned crop can leave it and is
    // fitted again on its own centre
    let refitted = 0;
    for (const angle of [8, -11]) {
      // as large as the outline lets it be: a drag of Vertical fits it there
      await set(geo({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 }, { angle, h: -20 }));
      await setNumber(V, 30);
      const a0 = await geometry();
      const c = a0.crop;
      check(`angle ${angle} set-up: the crop is void-free`, cropOk(a0), voidPx(a0));
      for (const [button, v1, h1, turned] of [
        ['crop-rotate-left', 20, 30, { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w }],
        ['crop-rotate-right', -20, -30, { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w }],
        ['crop-flip', 30, 20, { ...c, x: 1 - c.x - c.w }],
      ]) {
        await id(button).click();
        await settle();
        const g1 = await geometry();
        const kept = cropDist(g1.crop, turned) < 1e-9;
        if (!kept) refitted++;
        check(
          `${button} at ${angle}°: values swap, the angle stays, the crop turns with the photo or is the largest that fits there`,
          g1.perspective.vertical === v1 && g1.perspective.horizontal === h1 && g1.angle === angle && cropOk(g1) &&
            (kept || (voidPx(g1, turned) > 0 && cropDist(g1.crop, scaled(turned, g1.crop.w / turned.w)) < 1e-6 && g1.crop.w < turned.w && voidPx(g1, scaled(g1.crop, 1.005)) > 0.01)),
          { g1, turned }
        );
        check(`${button} at ${angle}°: the exported crop has no dark pixel`, (await darkest()) >= 250, null);
        await undo();
        await settle();
      }
    }
    check('…and at least one of them had to be fitted again', refitted > 0, refitted);
    await set(g0);
    await id('crop-reset').click();
    await settle();
    const r = await geometry();
    check('Reset returns crop, angle, orientation and both values to 0', same(r, geo(FULL)), r);
    check('Reset shows 0 in both fields', (await readNumber(V)) === 0 && (await readNumber(HZ)) === 0, null);
    await undo();
    check('Reset is one undo entry', same(await geometry(), g0), null);
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective-ui (thin crops near the 0.05 minimum):');
  for (const [name, crop] of [
    ['tall', { x: 0.72, y: 0.05, w: 0.055, h: 0.9 }],
    ['flat', { x: 0.05, y: 0.75, w: 0.9, h: 0.055 }],
  ]) {
    const g0 = await set(geo(crop));
    const box = await numberField(HZ).boundingBox();
    const at = (v) => ({ x: box.x + ((v + 100) / 200) * box.width, y: box.y + box.height / 2 });
    const trace = await gesture(at(40), [at(100), at(-100)], { steps: 40 });
    await checkTrace(`${name} crop, Horizontal over the whole range`, trace);
    let jump = 0;
    let where = null;
    for (let i = 1; i < trace.length; i++) {
      if (trace[i - 1].perspective.horizontal === 0) continue; // the press jumps to the pointer's value
      const j = cropDist(trace[i].crop, trace[i - 1].crop);
      if (j > jump) [jump, where] = [j, [trace[i - 1].perspective.horizontal, trace[i].perspective.horizontal]];
    }
    console.log(`        largest step of the ${name} crop: ${jump.toFixed(3)} between H ${where?.join(' and ')}`);
    await undo();
    check(`${name} crop: undo restores it`, same(await geometry(), g0), null);
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective-ui (the bar and the bottom handles, wide to narrow window):');
  await set(geo(FULL, { turns: 1 })); // portrait: the fit is limited by the height, so it ends right above the bar
  for (const width of [1440, 1100, 900, 760]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 860), width);
    await page.waitForFunction((w) => innerWidth === w, width, { timeout: 5_000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const r = (el) => {
        const b = el.getBoundingClientRect();
        return { l: b.left, t: b.top, r: b.right, b: b.bottom };
      };
      const q = (t) => document.querySelector(`[data-testid="${t}"]`);
      const bar = r(q('crop-controls'));
      const inside = [...q('crop-controls').querySelectorAll('.sb-num, button, select, .crop-hint')].map(r).every((b) => b.l >= bar.l && b.r <= bar.r && b.t >= bar.t && b.b <= bar.b);
      const low = ['crop-handle-se', 'crop-handle-s', 'crop-handle-sw', 'crop-rotate-se', 'crop-rotate-sw'].map((t) => r(q(t)).b);
      return { mode: window.__debug.canvasView().mode, bar, view: r(document.querySelector('.canvas-view')), inside, lowest: Math.max(...low) };
    });
    check(`${width} px: the bar stays inside the canvas and holds every control`, m.inside && m.bar.l >= m.view.l && m.bar.r <= m.view.r, m);
    check(`${width} px: handles and rotate zones of a full-frame crop end above the bar (${(m.bar.t - m.lowest).toFixed(1)} px)`, m.mode === 'fit' && m.lowest <= m.bar.t, m);
  }
  // the fields still work in the narrow window
  const nNarrow = await past();
  await dragNumber(page, V, -30);
  await settle();
  const narrow = await geometry();
  check('760 px: a Vertical drag works', narrow.perspective.vertical < 0 && cropOk(narrow) && (await past()) === nNarrow + 1, narrow);

  check('no page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
  rmSync(FIX_DIR, { recursive: true, force: true });
  if (ownUserData) rmSync(userDataDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
