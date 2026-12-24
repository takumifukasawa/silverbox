/**
 * Mask and spot outlines under perspective (docs/spec/perspective.md 11): what
 * the overlays draw is what the passes affect, within 1 px, and the handles
 * follow the mouse. Two independent yardsticks, neither from the app's code:
 *  - the pixels: hard-edged masks and spots over flat photos, read back from
 *    the GPU; the edge found in them against the SVG outline on screen;
 *  - the formulas: the stored circle or line sent through the brief's forward
 *    map (scripts/lib/perspectiveRef.mjs).
 *
 * Distances are in canvas px (one pixel of the preview raster) unless a name
 * says screen px.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, seedLibraryDir } from './lib/testProject.mjs';
import { anchorToUvRef, perspectiveFrameRef, uvToAnchorRef } from './lib/perspectiveRef.mjs';
import { readNumber, setNumber } from './lib/ui.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
ensureTestProjectEnv();

const W = 1500;
const H = 1000;
const FULL = { x: 0, y: 0, w: 1, h: 1 };
/** Set to a folder to keep screenshots of every case. */
const SHOTS = process.env.SILVERBOX_OUTLINE_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const FIX_DIR = mkdtempSync(join(tmpdir(), 'silverbox-verify-perspective-outline-'));
const GREY_JPG = join(FIX_DIR, 'outline-grey.jpg');
/** Grey with a white right part: spots copy white discs onto the grey. */
const SPLIT_JPG = join(FIX_DIR, 'outline-split.jpg');
/** The white part's left edge, as a fraction of the width (and of the height, for the turned photo's top part). */
const SPLIT = 0.6;
{
  const grey = { create: { width: W, height: H, channels: 3, background: '#808080' } };
  await sharp(grey).jpeg({ quality: 100 }).toFile(GREY_JPG);
  const white = await sharp({ create: { width: Math.round(W * (1 - SPLIT)), height: H, channels: 3, background: '#fff' } }).png().toBuffer();
  await sharp(grey).composite([{ input: white, left: Math.round(W * SPLIT), top: 0 }]).jpeg({ quality: 100 }).toFile(SPLIT_JPG);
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
const f2 = (n) => (Number.isFinite(n) ? n.toFixed(2) : String(n));

// --- reference --------------------------------------------------------------

const geo = (v, h, { angle = 0, crop = FULL, turns = 0 } = {}) => ({
  crop,
  angle,
  orientation: { quarterTurns: turns, flipH: false },
  perspective: { vertical: v, horizontal: h },
});
/** Everything a case needs to place things: the frame, the canvas, and both maps in canvas px. */
function viewOf(g, dims) {
  const f = perspectiveFrameRef(g, W, H);
  const max = Math.max(f.W, f.H);
  return {
    f,
    dims,
    max,
    /** Anchor radius (normalized) → the number the UI shows: the size at the image centre over the output's long side. */
    shown: (r) => (r * max) / Math.max(g.crop.w * f.W, g.crop.h * f.H),
    toCanvas: (qx, qy) => {
      const uv = anchorToUvRef(f, qx, qy);
      return uv && { x: uv[0] * dims.width, y: uv[1] * dims.height };
    },
    toAnchor: (p) => uvToAnchorRef(f, p.x / dims.width, p.y / dims.height),
  };
}
/** Canvas points of the stored circle, sampled finer than a pixel. */
function refCircle(v, cx, cy, radius, n = 6000) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    const p = v.toCanvas(cx * v.f.W + radius * v.max * Math.cos(t), cy * v.f.H + radius * v.max * Math.sin(t));
    if (p) out.push(p);
  }
  return out;
}
/** Canvas points of the line of equal weight at `t` along a stored axis. */
function refLine(v, s, t, n = 30_000) {
  const ax = s.x0 * v.f.W;
  const ay = s.y0 * v.f.H;
  const dx = s.x1 * v.f.W - ax;
  const dy = s.y1 * v.f.H - ay;
  const len = Math.hypot(dx, dy);
  const out = [];
  for (let i = 0; i <= n; i++) {
    const k = ((i / n) * 2 - 1) * 1.5 * v.max;
    const p = v.toCanvas(ax + dx * t - (dy / len) * k, ay + dy * t + (dx / len) * k);
    if (p) out.push(p);
  }
  return out;
}

// --- point sets -------------------------------------------------------------

/** Points on the canvas (1 px inside) and over the photo (3 px inside): void pixels show no edge. */
const visible = (v, pts) =>
  pts.filter((p) => {
    if (p.x < 1 || p.y < 1 || p.x > v.dims.width - 1 || p.y > v.dims.height - 1) return false;
    const a = v.toAnchor(p);
    return a && a[0] > 3 && a[1] > 3 && a[0] < v.f.W - 3 && a[1] < v.f.H - 3;
  });
/** Largest distance from a point of `a` to the nearest of `b` (both sampled finer than a pixel), via an 8 px grid. */
function farthest(a, b) {
  const cell = 8;
  const grid = new Map();
  for (const p of b) {
    const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(p);
  }
  let worst = a.length > 0 ? 0 : Infinity;
  for (const p of a) {
    let best = Infinity;
    const gx = Math.floor(p.x / cell);
    const gy = Math.floor(p.y / cell);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const q of grid.get(`${gx + i},${gy + j}`) ?? []) best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y));
      }
    }
    worst = Math.max(worst, best);
  }
  return worst;
}
/** Where a read-back image switches between affected and not: the midpoints of the pixel pairs that differ. */
function pixelEdge(img, affected) {
  const out = [];
  const on = (x, y) => affected(img.data[y * img.w + x]);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (x + 1 < img.w && on(x, y) !== on(x + 1, y)) out.push({ x: x + 1, y: y + 0.5 });
      if (y + 1 < img.h && on(x, y) !== on(x, y + 1)) out.push({ x: x + 0.5, y: y + 1 });
    }
  }
  return out;
}

// --- app ----------------------------------------------------------------------

const ownUserData = !process.env.SILVERBOX_USER_DATA;
const userDataDir = process.env.SILVERBOX_USER_DATA ?? seedLibraryDir(mkdtempSync(join(tmpdir(), 'silverbox-verify-perspective-outline-userdata-')));
const app = await electron.launch({ args: [projectRoot], env: { ...process.env, SILVERBOX_USER_DATA: userDataDir } });
const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  const id = (testId) => page.locator(`[data-testid="${testId}"]`);
  const open = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(
      (p) => window.__debug?.folderState().currentPath === p && window.__debug.imageState().status === 'ready' && window.__debug.histogramState() !== null,
      path,
      { timeout: 60_000 }
    );
    await page.waitForTimeout(300);
  };
  const settle = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  /** A store change, then the render it posts. */
  const change = async (fn, ...args) => {
    const before = await page.evaluate(() => window.__debug.renderPostCount());
    await page.evaluate(fn, ...args);
    await page.waitForFunction((b) => window.__debug.renderPostCount() > b, before, { timeout: 4_000 }).catch(() => {});
    await page.waitForTimeout(150);
  };
  const setGeometry = async (g) => {
    await change((x) => window.__debug.setGeometry(x), g);
    await id('view-fit').click();
    await settle();
    return viewOf(g, await page.evaluate(() => window.__debug.outputDims()));
  };
  const past = () => page.evaluate(() => window.__debug.historyState().past);
  /** The green channel of the preview. */
  const readback = async () => {
    const r = await page.evaluate(async () => {
      const d = window.__debug.outputDims();
      const px = await window.__debug.encodedCropForVerify(0, 0, d.width, d.height);
      let bin = '';
      for (let i = 0; i < px.length; i += 0x8000) {
        const part = [];
        for (let j = i; j < Math.min(px.length, i + 0x8000); j += 4) part.push(px[j + 1]);
        bin += String.fromCharCode(...part);
      }
      return { b64: btoa(bin), w: d.width, h: d.height };
    });
    return { w: r.w, h: r.h, data: new Uint8Array(Buffer.from(r.b64, 'base64')) };
  };
  /** Points along an SVG shape, about 0.5 px apart, in its own (canvas px) coordinates. */
  const drawn = (selector) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return [];
      // a <path> may hold several runs: measured one by one, so no point falls into a gap
      const runs = el.tagName === 'path' ? el.getAttribute('d').split(/(?=M)/).filter(Boolean) : [null];
      const out = [];
      for (const d of runs) {
        let e = el;
        if (d !== null) {
          e = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          e.setAttribute('d', d);
        }
        const total = e.getTotalLength();
        const n = Math.min(40_000, Math.ceil(total * 2));
        for (let i = 0; i <= n; i++) {
          const p = e.getPointAtLength((total * i) / n);
          out.push({ x: p.x, y: p.y });
        }
      }
      return out;
    }, selector);
  /** Canvas px ↔ client px, from the canvas element itself. */
  const toClient = async (v, p) => {
    const b = await page.locator('.canvas-view-canvas').boundingBox();
    return { x: b.x + (p.x / v.dims.width) * b.width, y: b.y + (p.y / v.dims.height) * b.height };
  };
  const fromClient = async (v, p) => {
    const b = await page.locator('.canvas-view-canvas').boundingBox();
    return { x: ((p.x - b.x) / b.width) * v.dims.width, y: ((p.y - b.y) / b.height) * v.dims.height };
  };
  const centreOf = async (locator) => {
    const b = await locator.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const drag = async (from, to, { hold } = {}) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 3 });
    await settle();
    const during = hold ? await hold() : undefined;
    await page.mouse.up();
    await settle();
    return during;
  };
  const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const shoot = async (name) => {
    if (SHOTS) await page.locator('.canvas-view').screenshot({ path: join(SHOTS, `${name}.png`) });
  };

  /** One outline against the formulas (both ways) and, when given, against the pixels (both ways). */
  const checkOutline = async (name, v, selector, ref, edge) => {
    const line = visible(v, await drawn(selector));
    const want = visible(v, ref);
    const toRef = Math.max(farthest(line, want), farthest(want, line));
    check(`${name}: the drawn line is the formula's (${f2(toRef)} px over ${want.length} points)`, want.length > 100 && toRef <= 0.6, { toRef, drawn: line.length, want: want.length });
    if (!edge) return;
    const seen = visible(v, edge);
    const toPixels = Math.max(farthest(line, seen), farthest(seen, line));
    check(`${name}: the photo changes exactly there (${f2(toPixels)} px over ${seen.length} edge pixels)`, seen.length > 50 && toPixels <= 1, { toPixels, seen: seen.length });
  };

  // `crop` cases stay void-free enough to show the shapes; the orientation case turns the frame to portrait
  const CASES = [
    { name: 'vertical', g: geo(-80, 0) },
    { name: 'horizontal', g: geo(0, 75) },
    { name: 'both with an angle', g: geo(60, -50, { angle: 9 }) },
    { name: 'both with an angle and a crop', g: geo(-70, 60, { angle: -7, crop: { x: 0.3, y: 0.25, w: 0.4, h: 0.45 } }) },
    { name: 'quarter turn', g: geo(65, 45, { angle: 4, turns: 1, crop: { x: 0.15, y: 0.2, w: 0.7, h: 0.6 } }) },
  ];

  // =========================================================================
  console.log('verify-perspective-outline (masks: outline, formulas, pixels):');
  await open(GREY_JPG);
  await change(() => window.__debug.addLocalAdjustment());
  const ids = await page.evaluate(() => {
    const g = window.__debug.graphState();
    const blend = g.nodes.filter((n) => n.kind === 'blend').at(-1).id;
    return { mask: g.nodes.filter((n) => n.kind === 'mask').at(-1).id, dev: g.edges.find((e) => e.target === blend && e.targetHandle === 'b').source };
  });
  await change((n) => window.__debug.updateNodeParam(n, 'basic.ev', 2), ids.dev);
  await page.evaluate((n) => window.__debug.selectNode(n), ids.mask);
  await id('mask-overlay').waitFor();
  const setMask = (shape) => change(([n, s]) => window.__debug.setMaskShape(n, s), [ids.mask, shape]);
  const mask = () => page.evaluate((n) => window.__debug.maskState(n).shapes[0], ids.mask);
  const radial = (cx, cy, radius, feather) => ({ type: 'radial', mode: 'add', cx, cy, radius, feather, invert: false });
  const linear = (x0, y0, x1, y1, feather) => ({ type: 'linear', mode: 'add', x0, y0, x1, y1, feather, invert: false });
  const AREA = '[data-testid="mask-overlay"]';
  /** +2 EV over grey 128: a value half-way between grey and the result. */
  const lit = (n) => n > 170;

  for (const { name, g } of CASES) {
    const v = await setGeometry(g);
    for (const [what, s] of [
      ['a circle beside the centre', radial(0.42, 0.42, 0.11, 0)],
      ['a circle cut by the frame', radial(0.62, 0.68, 0.24, 0)],
    ]) {
      await setMask(s);
      await checkOutline(`${name}, ${what}`, v, `${AREA} .mask-area-outline`, refCircle(v, s.cx, s.cy, s.radius), pixelEdge(await readback(), lit));
    }
    await setMask(radial(0.45, 0.48, 0.2, 0.5));
    await checkOutline(`${name}, feather line`, v, `${AREA} .mask-area-feather`, refCircle(v, 0.45, 0.48, 0.1));
    if (SHOTS) {
      await page.keyboard.press('o');
      await page.waitForTimeout(400);
      await shoot(`${name.replaceAll(' ', '-')}-radial`);
      await setMask(linear(0.4, 0.35, 0.58, 0.66, 0.6));
      await shoot(`${name.replaceAll(' ', '-')}-linear`);
      await page.keyboard.press('o');
      await page.waitForTimeout(300);
    }
    const s = linear(0.4, 0.35, 0.58, 0.66, 0);
    await setMask(s);
    await checkOutline(`${name}, linear 50% line`, v, `${AREA} .mask-area-line-50`, refLine(v, s, 0.5), pixelEdge(await readback(), lit));
    for (const [cls, t] of [['100', 0], ['0', 1]]) await checkOutline(`${name}, linear ${cls}% line`, v, `${AREA} .mask-area-line-${cls}`, refLine(v, s, t));
  }

  // =========================================================================
  console.log('verify-perspective-outline (masks: handles and drawing with the mouse):');
  // the canvas covers more than one canvas px per screen px, so 1 screen px is the finest a mouse can say
  for (const { name, g } of CASES) {
    const v = await setGeometry(g);
    const px = (await page.evaluate(() => 1 / window.__debug.canvasView().scale));
    const near = (d) => d <= Math.max(1, px);
    const s0 = radial(0.46, 0.47, 0.16, 0.5);
    await setMask(s0);
    const centreRef = v.toCanvas(s0.cx * v.f.W, s0.cy * v.f.H);
    const centre0 = await centreOf(id('mask-handle-center'));
    const rim0 = await centreOf(id('mask-handle-rim'));
    const rimC = await fromClient(v, rim0);
    const onLine = Math.min(...refCircle(v, s0.cx, s0.cy, s0.radius).map((p) => gap(p, rimC)));
    check(`${name}: centre handle on the mapped centre, rim handle on the outline, level with it`, near(gap(await fromClient(v, centre0), centreRef)) && near(onLine) && near(Math.abs(rimC.y - centreRef.y)) && rimC.x > centreRef.x, { rimC, centreRef, onLine });

    // rim, sideways: the handle itself stays under the pointer
    const n0 = await past();
    const to = { x: rim0.x + 30, y: rim0.y };
    await drag(rim0, to);
    let s1 = await mask();
    check(`${name}: rim dragged sideways stays under the pointer (${f2(gap(await centreOf(id('mask-handle-rim')), to))} screen px), one undo entry`, gap(await centreOf(id('mask-handle-rim')), to) <= 1 && (await past()) === n0 + 1 && s1.cx === s0.cx && s1.cy === s0.cy, s1);
    // rim, diagonally: the outline passes under the pointer
    const diagonal = { x: centre0.x + 45, y: centre0.y + 60 };
    await drag(to, diagonal);
    s1 = await mask();
    const at = v.toAnchor(await fromClient(v, diagonal));
    const want = Math.hypot(at[0] - s1.cx * v.f.W, at[1] - s1.cy * v.f.H) / v.max;
    const diagC = await fromClient(v, diagonal);
    const toOutline = Math.min(...(await drawn(`${AREA} .mask-area-outline`)).map((p) => gap(p, diagC)));
    check(`${name}: rim dragged diagonally puts the outline under the pointer (${f2(toOutline / px)} screen px)`, near(toOutline) && Math.abs(want - s1.radius) * v.max < 2, { want, got: s1.radius, toOutline });
    // centre
    const c1 = { x: centre0.x - 40, y: centre0.y + 25 };
    await drag(centre0, c1);
    check(`${name}: centre handle follows the pointer`, gap(await centreOf(id('mask-handle-center')), c1) <= 1 && (await mask()).radius === s1.radius, await mask());

    // axis ends
    await setMask(linear(0.4, 0.38, 0.58, 0.62, 0.3));
    for (const [h, dx, dy] of [['mask-handle-p0', -25, 20], ['mask-handle-p1', 30, -15]]) {
      const from = await centreOf(id(h));
      const goal = { x: from.x + dx, y: from.y + dy };
      await drag(from, goal);
      check(`${name}: ${h} follows the pointer`, gap(await centreOf(id(h)), goal) <= 1, { goal, at: await centreOf(id(h)) });
    }

    // draw-to-create: the preview while drawing is the shape that is stored, and it passes under the pointer
    for (const kind of ['radial', 'linear']) {
      const count = await page.evaluate(() => window.__debug.graphState().nodes.length);
      const a = await toClient(v, v.toCanvas(0.52 * v.f.W, 0.55 * v.f.H));
      const b = { x: a.x + 55, y: a.y - 40 };
      await id(`add-local-adjustment-${kind}`).click();
      const line = kind === 'radial' ? '.mask-area-outline' : '.mask-area-line-50';
      const live = await drag(a, b, { hold: () => drawn(`.mask-draw-overlay ${line}`) });
      await page.waitForFunction((c) => window.__debug.graphState().nodes.length > c, count, { timeout: 4_000 });
      await settle();
      const made = await page.evaluate(() => window.__debug.maskState());
      const s = made?.shapes[0];
      const bC = await fromClient(v, b);
      const ref = kind === 'radial' ? refCircle(v, s.cx, s.cy, s.radius) : refLine(v, s, 0.5);
      const same = farthest(visible(v, live), visible(v, ref));
      const pointer = kind === 'radial' ? Math.min(...ref.map((p) => gap(p, bC))) : gap(v.toCanvas(s.x1 * v.f.W, s.y1 * v.f.H), bC);
      check(`${name}: drawing a ${kind} mask — the live shape is the stored one (${f2(same)} px) and ends under the pointer (${f2(pointer / px)} screen px)`, same <= 0.6 && near(pointer), { s, same, pointer });
      await page.evaluate(() => window.__debug.undo());
      await page.evaluate((n) => window.__debug.selectNode(n), ids.mask);
      await settle();
    }
  }

  // =========================================================================
  console.log('verify-perspective-outline (spots):');
  await open(SPLIT_JPG);
  await change(() => window.__debug.commitSpot({ x: 0.3, y: 0.5 }, { x: 0.8, y: 0.5 }, 0.05));
  const spotsId = await page.evaluate(() => window.__debug.activeSpotsNodeId());
  const setSpots = (spots) => change(([n, s]) => window.__debug.setSpots(n, s), [spotsId, spots]);
  const spot = (i = 0) => page.evaluate(([n, k]) => window.__debug.spotsState(n).spots[k], [spotsId, i]);
  await id('spots-toggle').click();
  const line = (end, i = 0) => `[data-testid="spot-handle-${end}-${i}"] .spot-shape-line`;
  for (const { name, g } of CASES) {
    const v = await setGeometry(g);
    const px = await page.evaluate(() => 1 / window.__debug.canvasView().scale);
    const near = (d) => d <= Math.max(1, px);
    // the photo's right part is white; one left turn brings it to the top of the frame
    const [dst, src] = g.orientation.quarterTurns === 1 ? [[0.45, 0.62], [0.55, 0.3]] : [[0.45, 0.42], [0.68, 0.55]];
    const s = { dx: dst[0], dy: dst[1], sx: src[0], sy: src[1], radius: 0.05, feather: 0 };
    await setSpots([s]);
    const img = await readback();
    // only the area around the destination: the white part itself has an edge too
    const around = v.toCanvas(s.dx * v.f.W, s.dy * v.f.H);
    const reach = Math.max(...refCircle(v, s.dx, s.dy, s.radius).map((p) => gap(p, around))) + 6;
    const edge = pixelEdge(img, (n) => n > 200).filter((p) => gap(p, around) < reach);
    await checkOutline(`${name}, spot destination`, v, line('dst'), refCircle(v, s.dx, s.dy, s.radius), edge);
    await checkOutline(`${name}, spot source`, v, line('src'), refCircle(v, s.sx, s.sy, s.radius));
    await shoot(`${name.replaceAll(' ', '-')}-spot`);

    // handles
    const at = async (nx, ny) => toClient(v, v.toCanvas(nx * v.f.W, ny * v.f.H));
    const rim0 = await centreOf(id('spot-handle-rim-0'));
    const goal = { x: rim0.x + 22, y: rim0.y };
    await drag(rim0, goal);
    const s1 = await spot();
    check(`${name}: the spot's rim follows the pointer (${f2(gap(await centreOf(id('spot-handle-rim-0')), goal))} screen px)`, gap(await centreOf(id('spot-handle-rim-0')), goal) <= 1 && s1.radius > s.radius, s1);
    for (const [end, x, y, dx, dy] of [['dst', 'dx', 'dy', -18, 14], ['src', 'sx', 'sy', 15, 12]]) {
      const before = await spot();
      const from = await at(before[x], before[y]);
      const goal2 = { x: from.x + dx, y: from.y + dy };
      await drag(from, goal2);
      const after = await spot();
      check(`${name}: dragging ${end} by its inside follows the pointer and keeps the radius`, gap(await at(after[x], after[y]), goal2) <= 1 && after.radius === before.radius, { before, after });
    }

    // the numbers: the same in the bar and the Inspector, the size at the image centre, and writable
    const bar = await readNumber(id('spot-radius-slider'));
    const insp = await readNumber(id('spot-inspector-radius'));
    const want = v.shown((await spot()).radius);
    check(`${name}: bar ${bar} % and Inspector ${insp} show the size at the image centre`, Math.abs(bar / 100 - want) < 1e-9 && Math.abs(insp - want) < 1e-9, { bar, insp, want });
    await setNumber(id('spot-radius-slider'), 6);
    const byBar = (await spot()).radius;
    await setNumber(id('spot-inspector-radius'), 0.04);
    const byInspector = (await spot()).radius;
    check(`${name}: a value typed in either is stored as that size`, Math.abs(v.shown(byBar) - 0.06) < 1e-9 && Math.abs(v.shown(byInspector) - 0.04) < 1e-9, { byBar, byInspector });

    // cursor → press and drag → stored spot, all one shape
    await page.evaluate(() => window.__debug.setSpotBrushRadius(0.045));
    const nx = 0.56;
    const ny = 0.36;
    const p0 = await at(nx, ny);
    const p1 = { x: p0.x - 40, y: p0.y + 55 };
    await page.mouse.move(p0.x + 3, p0.y);
    await page.mouse.move(p0.x, p0.y);
    await settle();
    const ring = await drawn('.spot-brush-cursor-ring');
    const live = await drag(p0, p1, { hold: async () => ({ dst: await drawn('.spot-draw-overlay-dst'), src: await drawn('.spot-draw-overlay-src') }) });
    const made = await spot(1);
    check(`${name}: a spot was drawn`, !!made && Math.abs(v.shown(made.radius) - 0.045) < 1e-9, made);
    if (made) {
      const refDst = visible(v, refCircle(v, made.dx, made.dy, made.radius));
      const refSrc = visible(v, refCircle(v, made.sx, made.sy, made.radius));
      // both ways: a missing part of the circle, and any line that is not part of it
      const both = (ref, line) => Math.max(farthest(ref, line), farthest(visible(v, line), ref));
      const d = [both(refDst, ring), both(refDst, live.dst), both(refSrc, live.src)];
      check(`${name}: brush cursor, live destination and live source are the stored circles (${d.map(f2).join(' / ')} px)`, near(d[0]) && d[1] <= 0.6 && d[2] <= 0.6, d);
      check(`${name}: the source lies under the pointer`, gap(await at(made.sx, made.sy), p1) <= 1, made);
    }
  }
  {
    // a plain click: the source sits 1.5 radii beside the spot, on the screen's level
    const v = await setGeometry(geo(-80, 0));
    await setSpots([]);
    const p = await toClient(v, v.toCanvas(0.3 * v.f.W, 0.3 * v.f.H));
    await page.mouse.click(p.x, p.y);
    await settle();
    const s = await spot();
    const [a, b] = [v.toCanvas(s.dx * v.f.W, s.dy * v.f.H), v.toCanvas(s.sx * v.f.W, s.sy * v.f.H)];
    const radii = Math.hypot((s.sx - s.dx) * v.f.W, (s.sy - s.dy) * v.f.H) / (s.radius * v.max);
    check('click: the source is 1.5 radii to the right, level with the spot', Math.abs(radii - 1.5) < 1e-6 && Math.abs(a.y - b.y) < 0.01 && b.x > a.x, { s, radii });
  }

  // =========================================================================
  console.log('verify-perspective-outline (zero perspective: the plain circles and the plain numbers):');
  {
    const g = geo(0, 0, { angle: 6, crop: { x: 0.1, y: 0.12, w: 0.7, h: 0.75 } });
    const v = await setGeometry(g);
    await setSpots([{ dx: 0.4, dy: 0.45, sx: 0.7, sy: 0.5, radius: 0.05, feather: 0 }]);
    check('spots are the round handles, no SVG outline', (await page.locator('div.spot-handle-dst').count()) === 1 && (await page.locator('.spot-shape').count()) === 0, null);
    const box = await id('spot-handle-dst-0').boundingBox();
    const scale = await page.evaluate(() => window.__debug.canvasView().scale);
    check('…with the stored radius', Math.abs(box.width - 2 * 0.05 * W * scale) < 0.5 && Math.abs(box.height - box.width) < 0.01, box);
    const rim = await centreOf(id('spot-handle-rim-0'));
    const c = await toClient(v, v.toCanvas(0.4 * W, 0.45 * H));
    const to = { x: rim.x + 20, y: rim.y + 30 };
    await drag(rim, to);
    const want = Math.hypot(to.x - c.x, to.y - c.y) / scale / W;
    check('…and a rim drag writes the pointer distance', Math.abs((await spot()).radius - want) * W < 0.5, { got: await spot(), want });
    await page.mouse.move(c.x + 10, c.y - 150);
    await page.mouse.move(c.x, c.y - 150);
    await settle();
    check('the brush cursor is a <circle>', (await page.locator('circle.spot-brush-cursor-ring').count()) === 1, null);
    await id('spots-toggle').click();

    await open(GREY_JPG);
    await setGeometry(g);
    await change(() => window.__debug.addLocalAdjustment());
    await id('mask-overlay').waitFor();
    check('a radial mask is three <circle> lines and a fill', (await page.locator(`${AREA} circle`).count()) === 4 && (await page.locator(`${AREA} path`).count()) === 0, null);
    await page.evaluate(() => window.__debug.setMaskShape(window.__debug.graphState().nodes.filter((n) => n.kind === 'mask').at(-1).id, { type: 'linear', mode: 'add', x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6, feather: 0.3, invert: false }));
    await settle();
    check('a linear mask keeps its <rect> gradient', (await page.locator(`${AREA} rect.mask-area-gradient`).count()) === 1 && (await page.locator(`${AREA} path`).count()) === 0, null);
  }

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
