/**
 * Perspective end-to-end verify (docs/spec/perspective.md; brief
 * docs/brief-bank/perspective.md, task K5). Every expected value is computed
 * HERE in double precision from the brief's formulas (scripts/lib/
 * perspectiveRef.mjs, itself written from the brief, never from src/), over
 * synthetic photos written to a private temp dir. verify-crop.mjs (dot
 * positions in preview + export), verify-masks.mjs §11 and verify-spots.mjs
 * §9 (each pass alone over a synthetic `image`) already cover the single
 * passes; this script covers what only the COMBINED app shows:
 *
 *  1. Image + mask + spots together (spec 7-10): on an opened photo with a
 *     feature dot, a radial mask stored on that dot and a spot whose
 *     destination sits on a green dot and whose source sits on a red dot,
 *     the dot, the measured mask weight and the cloned red dot all land
 *     where the formulas say — and on the SAME feature — for V, H, both,
 *     with angle, crop, 90° turns and flip, in preview and export. The
 *     stored mask/spot coordinates never change with the values (spec 8).
 *  2. Zero values (spec 2): a busy doc (angle, crop, turn, flip, lens,
 *     mask, spots) never creates the perspective pipeline; setting and
 *     clearing perspective returns byte-identical preview/export pixels,
 *     the same step count, and saved bytes equal except updatedAt with no
 *     `perspective` key. (The comparison against the real build of the
 *     commit before perspective was run once — see the K5 report.)
 *  3. Exactly one resample pass per recorded chain (spec 6), via the
 *     renderer's resamplePasses* counters, with masks and spots active.
 *  4. Save / reopen / undo, presets with and without the geometry family,
 *     look paste keeps the target's values, filmstrip thumbnail and LUT
 *     export unchanged (spec 16, 18, 19).
 *  5. Extremes (spec 4): V/H at ±100 with full and corner crops (and an
 *     angle) over position-encoding ramps — every pixel inside the photo
 *     reads the ramp value its anchor point predicts (no NaN, no black
 *     hole, no mirrored content), every void pixel is black.
 *  6. 90° turns and flip through the crop-mode buttons (spec 15): the
 *     export after the click is the export before, turned/mirrored, pixel
 *     for pixel; each click is one undo step.
 *  7. 16-bit export (renderToPixels16) agrees with the 8-bit export within
 *     1/255 under perspective.
 *  8. Straight lines (spec 5): lines pre-bent by the lens model come out
 *     straight with lens correction + perspective (and measurably bent
 *     without the lens correction — the check can fail).
 *  9. CLI (spec 18): `--render` of the saved look equals the app's own
 *     export; `--diff` lists both perspective values.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, seedLibraryDir } from './lib/testProject.mjs';
import { anchorToUvRef, maskWeightRef, perspectiveFrameRef, srgbDecodeRef, uvToAnchorRef } from './lib/perspectiveRef.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
ensureTestProjectEnv();
const ELECTRON_BIN = join(projectRoot, 'node_modules', '.bin', 'electron');

/** Manual lens distortion strength (graphRenderer.ts's LENS_DISTORTION_STRENGTH), restated: the lens model is the shader's own radial polynomial. */
const LENS_DISTORTION_STRENGTH = 0.15;
const ALL_FAMILY_IDS = ['basic-tone', 'wb', 'curves', 'hsl', 'bw', 'grading', 'effects', 'detail', 'geometry', 'spots', 'masks', 'custom-nodes'];

// --- fixtures (private temp dir, removed at the end) --------------------
const FIX_W = 3000;
const FIX_H = 2000;
const FIX_DIR = mkdtempSync(join(tmpdir(), 'silverbox-verify-perspective-'));
const FEAT_JPG = join(FIX_DIR, 'persp-features.jpg');
const PLAIN_JPG = join(FIX_DIR, 'persp-plain.jpg');
const LINES_JPG = join(FIX_DIR, 'persp-lines.jpg');
const DOT_R = 8;
const GRID_DOTS = [];
for (const u of [0.2, 0.35, 0.5, 0.65, 0.8]) for (const v of [0.2, 0.4, 0.6, 0.8]) GRID_DOTS.push([u, v]);
/** The white grid dot the mask is stored on. */
const M_P = [0.35, 0.4];
/** Green dot under the spot's destination (cloned over), red dot under its source. */
const G_P = [0.58, 0.5];
const R_Q = [0.45, 0.62];
const MASK_RADIUS = 0.03;
const MASK_FEATHER = 0.5;
const SPOT_RADIUS = 0.012;
const SPOT_FEATHER = 0.2;
/** Lens distortion slider value the line fixture is pre-bent for. */
const LINES_DISTORTION = 60;
const LINES_KD = LENS_DISTORTION_STRENGTH * (LINES_DISTORTION / 100);
/** Lines straight in the lens-corrected frame, as [u0, v0, u1, v1] of the decoded image. */
const LINES = [
  [0.12, 0.2, 0.88, 0.2],
  [0.12, 0.38, 0.88, 0.38],
  [0.12, 0.66, 0.88, 0.66],
  [0.12, 0.82, 0.88, 0.82],
  [0.2, 0.12, 0.2, 0.88],
  [0.4, 0.12, 0.4, 0.88],
  [0.63, 0.12, 0.63, 0.88],
  [0.81, 0.12, 0.81, 0.88],
];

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

// --- reference geometry (double precision, from the brief) ---------------

/** Decoded-image normalized (u, v) → oriented-frame normalized point (flipH, then quarterTurns CCW; the shader's orientInverse, inverted). */
function orientNorm(u, v, o) {
  const x = o.flipH ? 1 - u : u;
  switch (o.quarterTurns) {
    case 1:
      return [v, 1 - x];
    case 2:
      return [1 - x, 1 - v];
    case 3:
      return [1 - v, x];
    default:
      return [x, v];
  }
}

/** Output px (continuous, texel i spans [i, i+1]) of a decoded-image point under `geo`, for decoded dims srcW×srcH. */
function featurePos(geo, srcW, srcH, [u, v]) {
  const f = perspectiveFrameRef(geo, srcW, srcH);
  const [ou, ov] = orientNorm(u, v, geo.orientation);
  const uv = anchorToUvRef(f, ou * f.W, ov * f.H);
  return uv && { x: uv[0] * geo.crop.w * f.W, y: uv[1] * geo.crop.h * f.H };
}

/** Anchor px of an output pixel centre, resample convention (output px = crop origin + pos). */
function anchorOfPixel(f, crop, x, y) {
  return uvToAnchorRef(f, (x + 0.5) / (crop.w * f.W), (y + 0.5) / (crop.h * f.H));
}

/** A crop is void-free iff its 4 corners map inside the frame (the valid set is convex — brief, "切り抜き"). */
function cropValidRef(geo, srcW, srcH, crop) {
  const f = perspectiveFrameRef({ ...geo, crop }, srcW, srcH);
  for (const [u, v] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    const a = uvToAnchorRef(f, u, v);
    if (!a || a[0] < -1e-6 || a[1] < -1e-6 || a[0] > f.W + 1e-6 || a[1] > f.H + 1e-6) return false;
  }
  return true;
}

/** A size×size (normalized) crop slid from the centre toward corner (cx, cy) ∈ {0,1}² as far as it stays void-free. */
function cornerCrop(geo, srcW, srcH, size, cx, cy) {
  const at = (t) => {
    const x = (0.5 - size / 2) * (1 - t) + (cx === 0 ? 0 : 1 - size) * t;
    const y = (0.5 - size / 2) * (1 - t) + (cy === 0 ? 0 : 1 - size) * t;
    return { x, y, w: size, h: size };
  };
  if (!cropValidRef(geo, srcW, srcH, at(0))) return null;
  if (cropValidRef(geo, srcW, srcH, at(1))) return at(1);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (cropValidRef(geo, srcW, srcH, at(mid))) lo = mid;
    else hi = mid;
  }
  return at(lo);
}

// --- pixel helpers --------------------------------------------------------

/** img = { w, h, max, data } with packed RGB. Encoded value 0..1. */
const enc = (img, x, y, c) => img.data[(y * img.w + x) * 3 + c] / img.max;
const lin = (img, x, y, c) => srgbDecodeRef(enc(img, x, y, c));

function centroid(img, ex, ey, rad, pred) {
  let sx = 0;
  let sy = 0;
  let m = 0;
  for (let y = Math.max(0, Math.floor(ey - rad)); y < Math.min(img.h, Math.ceil(ey + rad)); y++) {
    for (let x = Math.max(0, Math.floor(ex - rad)); x < Math.min(img.w, Math.ceil(ex + rad)); x++) {
      if (!pred(enc(img, x, y, 0), enc(img, x, y, 1), enc(img, x, y, 2))) continue;
      sx += x + 0.5;
      sy += y + 0.5;
      m++;
    }
  }
  return m > 0 ? { x: sx / m, y: sy / m, m } : null;
}
const isWhite = (r, g, b) => r > 0.8 && g > 0.8 && b > 0.8;
const isRed = (r, g, b) => r > 0.6 && g < 0.4 && b < 0.4;
const isGreen = (r, g, b) => g > 0.6 && r < 0.4 && b < 0.4;
const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity);
const fmt = (v) => (Number.isFinite(v) ? v.toFixed(3) : String(v));

function sameImg(a, b) {
  return a.w === b.w && a.h === b.h && Buffer.from(a.data.buffer, a.data.byteOffset, a.data.byteLength).equals(Buffer.from(b.data.buffer, b.data.byteOffset, b.data.byteLength));
}

/** Max and mean |a − b| (encoded 0..1) between two same-size images where b is read through `map(x, y) → [bx, by]`. */
function compareMapped(a, b, map) {
  let max = 0;
  let sum = 0;
  let worst = null;
  for (let y = 0; y < a.h; y++) {
    for (let x = 0; x < a.w; x++) {
      const [bx, by] = map(x, y);
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(enc(a, x, y, c) - enc(b, bx, by, c));
        sum += d;
        if (d > max) {
          max = d;
          worst = { x, y, c };
        }
      }
    }
  }
  return { max, mean: sum / (a.w * a.h * 3), worst };
}

// --- fixtures -------------------------------------------------------------
{
  const dot = ([u, v], fill) => `<circle cx="${u * FIX_W}" cy="${v * FIX_H}" r="${DOT_R}" fill="${fill}"/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${FIX_W}" height="${FIX_H}"><rect width="100%" height="100%" fill="#808080"/>` +
    GRID_DOTS.map((p) => dot(p, '#fff')).join('') +
    dot(G_P, '#00ff00') +
    dot(R_Q, '#ff0000') +
    '</svg>';
  const buf = await sharp(Buffer.from(svg)).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
  writeFileSync(FEAT_JPG, buf);
  writeFileSync(PLAIN_JPG, buf);
  // Lines: each is straight in the lens-CORRECTED frame q, so the source
  // draws it along the shader's distortion lookup qd = O + rel·(1 + kd·rn²).
  const R = Math.hypot(FIX_W, FIX_H) / 2;
  const polylines = LINES.map(([u0, v0, u1, v1]) => {
    const pts = [];
    for (let i = 0; i <= 400; i++) {
      const t = i / 400;
      const rx = (u0 + (u1 - u0) * t) * FIX_W - FIX_W / 2;
      const ry = (v0 + (v1 - v0) * t) * FIX_H - FIX_H / 2;
      const s = 1 + LINES_KD * ((rx * rx + ry * ry) / (R * R));
      pts.push(`${(FIX_W / 2 + rx * s).toFixed(3)},${(FIX_H / 2 + ry * s).toFixed(3)}`);
    }
    return `<polyline points="${pts.join(' ')}" fill="none" stroke="#000" stroke-width="5"/>`;
  }).join('');
  const linesSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${FIX_W}" height="${FIX_H}"><rect width="100%" height="100%" fill="#fff"/>${polylines}</svg>`;
  await sharp(Buffer.from(linesSvg)).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toFile(LINES_JPG);
}

const ownUserData = !process.env.SILVERBOX_USER_DATA;
const userDataDir = process.env.SILVERBOX_USER_DATA ?? seedLibraryDir(mkdtempSync(join(tmpdir(), 'silverbox-verify-perspective-userdata-')));
const appEnv = { ...process.env, SILVERBOX_USER_DATA: userDataDir };

/** Filled by the app session, read by the CLI section. */
let cliLookText = null;
let appExportJpg = null;

const app = await electron.launch({ args: [projectRoot], env: appEnv });
const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  const graphState = () => page.evaluate(() => window.__debug.graphState());
  const geometryState = () => page.evaluate(() => window.__debug.geometryState());
  const historyPast = () => page.evaluate(() => window.__debug.historyState().past);
  const rendererStats = () => page.evaluate(() => window.__debug.rendererStats());
  const renderCount = () => page.evaluate(() => window.__debug.renderPostCount());
  /** Run a store change, then wait for the preview render it posts (or 4 s when it posts none). */
  const change = async (fn) => {
    const before = await renderCount();
    await fn();
    await page.waitForFunction((b) => window.__debug.renderPostCount() > b, before, { timeout: 4_000 }).catch(() => {});
    await page.waitForTimeout(350);
  };
  const setGeometry = (geo) => change(() => page.evaluate((g) => window.__debug.setGeometry(g), geo));
  const openImage = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(
      (p) => window.__debug?.folderState().currentPath === p && window.__debug.imageState().status === 'ready',
      path,
      { timeout: 120_000 }
    );
    await page.waitForFunction(() => window.__debug.histogramState() !== null, null, { timeout: 30_000 });
    await page.waitForTimeout(500);
  };
  const lookPath = () => page.evaluate(() => window.__debug.projectState().currentLookPath);
  const save = async () => {
    await page.keyboard.press('Meta+s');
    await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
  };

  /** Preview readback (8-bit sRGB) as packed RGB. */
  const previewImg = async () => {
    const r = await page.evaluate(async () => {
      const d = window.__debug.outputDims();
      const rgba = await window.__debug.encodedCropForVerify(0, 0, d.width, d.height);
      const n = d.width * d.height;
      const out = new Uint8Array(n * 3);
      for (let i = 0; i < n; i++) {
        out[i * 3] = rgba[i * 4];
        out[i * 3 + 1] = rgba[i * 4 + 1];
        out[i * 3 + 2] = rgba[i * 4 + 2];
      }
      let bin = '';
      for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
      return { b64: btoa(bin), width: d.width, height: d.height };
    });
    return { w: r.width, h: r.height, max: 255, data: new Uint8Array(Buffer.from(r.b64, 'base64')) };
  };
  /**
   * Export-path pixels (renderToPixels / renderToPixels16) as packed RGB: of
   * the open photo decoded at `longEdge`, or of a neutral linear ramp
   * (`ramp: { w, h, axis }`, value = texel centre / size along the axis).
   */
  const exportImg = async ({ bits = 8, longEdge, ramp } = {}) => {
    const r = await page.evaluate(
      async ({ bits, longEdge, ramp }) => {
        let image;
        if (ramp) {
          const data = new Float32Array(ramp.w * ramp.h * 4);
          for (let y = 0; y < ramp.h; y++) {
            for (let x = 0; x < ramp.w; x++) {
              const v = ramp.axis === 'x' ? (x + 0.5) / ramp.w : (y + 0.5) / ramp.h;
              const i = (y * ramp.w + x) * 4;
              data[i] = data[i + 1] = data[i + 2] = v;
              data[i + 3] = 1;
            }
          }
          image = { data, width: ramp.w, height: ramp.h };
        }
        const out = await window.__debug.exportPixelsForVerify({ bits, colorSpace: 'srgb', ...(longEdge ? { longEdge } : {}), ...(image ? { image } : {}) });
        let bytes;
        if (bits === 16) {
          bytes = new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength);
        } else {
          const n = out.width * out.height;
          bytes = new Uint8Array(n * 3);
          for (let i = 0; i < n; i++) {
            bytes[i * 3] = out.data[i * 4];
            bytes[i * 3 + 1] = out.data[i * 4 + 1];
            bytes[i * 3 + 2] = out.data[i * 4 + 2];
          }
        }
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return { b64: btoa(bin), width: out.width, height: out.height };
      },
      { bits, longEdge, ramp }
    );
    const buf = Buffer.from(r.b64, 'base64');
    const data = bits === 16 ? new Uint16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) : new Uint8Array(buf);
    return { w: r.width, h: r.height, max: bits === 16 ? 65535 : 255, data };
  };

  const ZERO_P = { vertical: 0, horizontal: 0 };
  const geo = (crop, angle, orientation, perspective) => ({
    crop: crop ?? { x: 0, y: 0, w: 1, h: 1 },
    angle: angle ?? 0,
    orientation: orientation ?? { quarterTurns: 0, flipH: false },
    perspective: perspective ?? ZERO_P,
  });

  // =========================================================================
  // A. The features photo with a busy graph (spots + masked local adjustment)
  // =========================================================================
  await openImage(FEAT_JPG);
  const featImg = await page.evaluate(() => window.__debug.imageState());
  check('features fixture opened at its own size', featImg.fullWidth === FIX_W && featImg.fullHeight === FIX_H, featImg);
  // decoded size of the export path at EXPORT_LONG: with identity geometry the output IS the decode
  const EXPORT_LONG = 2000;
  const exportDecoded = await exportImg({ longEdge: EXPORT_LONG });

  // spot first (auto-inserted right after input), then the masked local adjustment
  await change(() => page.evaluate(() => window.__debug.commitSpot({ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.5 }, 0.02)));
  await change(() => page.evaluate(() => window.__debug.addLocalAdjustment()));
  const gBusy = await graphState();
  const spotsId = gBusy.nodes.find((n) => n.kind === 'spots')?.id;
  const maskId = gBusy.nodes.filter((n) => n.kind === 'mask').at(-1)?.id;
  const blendId = gBusy.nodes.filter((n) => n.kind === 'blend').at(-1)?.id;
  const maskedDevId = gBusy.edges.find((e) => e.target === blendId && e.targetHandle === 'b')?.source;
  check('busy graph: spots node, mask node and the masked develop exist', !!spotsId && !!maskId && !!maskedDevId, { spotsId, maskId, blendId, maskedDevId });

  const setMask = (shape) => change(() => page.evaluate(([m, s]) => window.__debug.setMaskShape(m, s), [maskId, shape]));
  const setSpots = (spots) => change(() => page.evaluate(([n, s]) => window.__debug.setSpots(n, s), [spotsId, spots]));
  const setMaskedEv = (ev) => change(() => page.evaluate(([n, v]) => window.__debug.updateNodeParam(n, 'basic.ev', v), [maskedDevId, ev]));
  const radialAt = ([cx, cy], radius = MASK_RADIUS, feather = MASK_FEATHER) => ({ type: 'radial', mode: 'add', cx, cy, radius, feather, invert: false });

  // -------------------------------------------------------------------------
  console.log('verify-perspective (spec 2: zero values on a busy doc — angle, crop, turn, flip, lens, mask, spots):');
  {
    const busyZero = geo({ x: 0.1, y: 0.08, w: 0.75, h: 0.8 }, 3.5, { quarterTurns: 1, flipH: true }, ZERO_P);
    await setGeometry(busyZero);
    await change(() => page.evaluate(() => window.__debug.setLens({ distortion: 30, caRed: 10, caBlue: -10, vignette: 20, profile: { enabled: false } })));
    await setMask(radialAt([0.45, 0.5], 0.2, 0.4));
    await setMaskedEv(0.8);
    await setSpots([
      { dx: 0.35, dy: 0.4, sx: 0.55, sy: 0.45, radius: 0.04, feather: 0.3 },
      { dx: 0.6, dy: 0.62, sx: 0.5, sy: 0.7, radius: 0.03, feather: 0 },
    ]);
    const prev0 = await previewImg();
    const exp0 = await exportImg({ longEdge: 1500 });
    const stats0 = await rendererStats();
    check('zero perspective on a busy doc: the perspective resample pipeline is never created', stats0?.resamplePerspectivePipelineCreated === false, stats0);
    await save();
    const path0 = await lookPath();
    const bytes0 = readFileSync(path0, 'utf8');
    check('zero perspective: the saved look has no perspective key anywhere', !bytes0.includes('"perspective"'), bytes0.length);

    await setGeometry({ ...busyZero, perspective: { vertical: 25, horizontal: -15 } });
    const prevP = await previewImg();
    check('sanity: a non-zero value changes the preview', !sameImg(prev0, prevP), null);
    await setGeometry(busyZero);
    const prev1 = await previewImg();
    const exp1 = await exportImg({ longEdge: 1500 });
    const stats1 = await rendererStats();
    check('back to zero: preview pixels and size identical', sameImg(prev0, prev1), { a: [prev0.w, prev0.h], b: [prev1.w, prev1.h] });
    check('back to zero: export pixels and size identical', sameImg(exp0, exp1), { a: [exp0.w, exp0.h], b: [exp1.w, exp1.h] });
    check('back to zero: the same number of plan steps runs', stats1.execStepCount === stats0.execStepCount, { before: stats0.execStepCount, after: stats1.execStepCount });
    await save();
    const bytes1 = readFileSync(path0, 'utf8');
    const stripUpdated = (t) => t.replace(/"updatedAt": "[^"]*"/, '"updatedAt": ""');
    check('back to zero: the saved bytes equal the first save except updatedAt', stripUpdated(bytes0) === stripUpdated(bytes1), {
      len0: bytes0.length,
      len1: bytes1.length,
    });
    await change(() => page.evaluate(() => window.__debug.setLens({ distortion: 0, caRed: 0, caBlue: 0, vignette: 0, profile: { enabled: false } })));
  }

  // -------------------------------------------------------------------------
  // Image + mask + spots on the same features (spec 7-10).
  const combinedCases = [
    { name: 'V +60', g: geo(null, 0, null, { vertical: 60, horizontal: 0 }) },
    { name: 'H −70', g: geo(null, 0, null, { vertical: 0, horizontal: -70 }) },
    { name: 'V −45 H +55, angle 6°, crop', g: geo({ x: 0.06, y: 0.08, w: 0.86, h: 0.84 }, 6, null, { vertical: -45, horizontal: 55 }) },
    { name: 'V −45 H +55, angle 6°, crop, 90° left', g: geo({ x: 0.06, y: 0.08, w: 0.86, h: 0.84 }, 6, { quarterTurns: 1, flipH: false }, { vertical: -45, horizontal: 55 }) },
    { name: 'V +35 H −50, crop, flip', g: geo({ x: 0.1, y: 0.05, w: 0.8, h: 0.85 }, 0, { quarterTurns: 0, flipH: true }, { vertical: 35, horizontal: -50 }) },
    { name: 'V −30 H +40, angle −4°, crop, 90° right + flip', g: geo({ x: 0.05, y: 0.1, w: 0.85, h: 0.8 }, -4, { quarterTurns: 3, flipH: true }, { vertical: -30, horizontal: 40 }) },
  ];
  for (const { name, g } of combinedCases) {
    console.log(`verify-perspective (image + mask + spot on the same features: ${name}):`);
    const o = g.orientation;
    const maskShape = radialAt(orientNorm(M_P[0], M_P[1], o));
    const [dx, dy] = orientNorm(G_P[0], G_P[1], o);
    const [sx, sy] = orientNorm(R_Q[0], R_Q[1], o);
    const spot = { dx, dy, sx, sy, radius: SPOT_RADIUS, feather: SPOT_FEATHER };
    await setGeometry(g);
    await setSpots([spot]);
    await setMask(maskShape);

    // spec 8: changing the values never rewrites the stored coordinates
    await setGeometry({ ...g, perspective: { vertical: -g.perspective.vertical * 0.5 + 7, horizontal: g.perspective.horizontal * 0.3 - 11 } });
    const storedMask = (await page.evaluate((m) => window.__debug.maskState(m), maskId)).shapes[0];
    const storedSpot = (await page.evaluate((n) => window.__debug.spotsState(n), spotsId)).spots[0];
    check(
      'stored mask and spot coordinates do not change with the values (spec 8)',
      storedMask.cx === maskShape.cx && storedMask.cy === maskShape.cy && storedMask.radius === maskShape.radius && storedSpot.dx === dx && storedSpot.dy === dy && storedSpot.sx === sx && storedSpot.sy === sy,
      { storedMask, storedSpot }
    );
    await setGeometry(g);

    const renders = {};
    for (const [label, ev, shape] of [
      ['off', 0, maskShape],
      ['on', -2, maskShape],
      ['full', -2, radialAt([0.5, 0.5], 5, 0)],
    ]) {
      await setMaskedEv(ev);
      await setMask(shape);
      renders[label] = { preview: await previewImg(), export: await exportImg({ bits: 16, longEdge: EXPORT_LONG }) };
    }
    await setMask(maskShape);
    await setMaskedEv(0);

    const norm = {};
    for (const path of ['preview', 'export']) {
      const off = renders.off[path];
      const on = renders.on[path];
      const full = renders.full[path];
      const srcW = path === 'preview' ? featImg.width : exportDecoded.w;
      const srcH = path === 'preview' ? featImg.height : exportDecoded.h;
      const f = perspectiveFrameRef(g, srcW, srcH);
      const local = (off.w / (g.crop.w * f.W)) * Math.max(f.W, f.H);
      const tolPos = 1.5;

      // the feature the mask is stored on
      const eDot = featurePos(g, srcW, srcH, M_P);
      const inside = (p, m) => p && p.x > m && p.y > m && p.x < off.w - m && p.y < off.h - m;
      check(`${path}: all three features land inside the output (case set-up)`, inside(eDot, 30) && inside(featurePos(g, srcW, srcH, G_P), 30) && inside(featurePos(g, srcW, srcH, R_Q), 30), {
        eDot,
        w: off.w,
        h: off.h,
      });
      const mDot = centroid(off, eDot.x, eDot.y, 16, isWhite);
      check(`${path}: the dot under the mask sits at its formula position (≤ ${tolPos} px; ${fmt(dist(mDot, eDot))})`, dist(mDot, eDot) <= tolPos, { mDot, eDot });

      // measured mask weight w = (off − on) / (off − full), linear green
      let maxErr = 0;
      let worst = null;
      let n = 0;
      let sM = [0, 0, 0];
      let sR = [0, 0, 0];
      const win = 3 * MASK_RADIUS * local;
      for (let y = Math.max(0, Math.floor(eDot.y - win)); y < Math.min(off.h, Math.ceil(eDot.y + win)); y++) {
        for (let x = Math.max(0, Math.floor(eDot.x - win)); x < Math.min(off.w, Math.ceil(eDot.x + win)); x++) {
          const a = lin(off, x, y, 1);
          const den = a - lin(full, x, y, 1);
          if (den < 0.05) continue;
          const wm = (a - lin(on, x, y, 1)) / den;
          const an = uvToAnchorRef(f, (x + 0.5) / off.w, (y + 0.5) / off.h);
          const wr = an ? maskWeightRef(f, maskShape, an[0], an[1]) : 0;
          const err = Math.abs(wm - wr);
          n++;
          if (err > maxErr) {
            maxErr = err;
            worst = { x, y, wm, wr };
          }
          sM = [sM[0] + wm * (x + 0.5), sM[1] + wm * (y + 0.5), sM[2] + wm];
          sR = [sR[0] + wr * (x + 0.5), sR[1] + wr * (y + 0.5), sR[2] + wr];
        }
      }
      const cM = { x: sM[0] / sM[2], y: sM[1] / sM[2] };
      const cR = { x: sR[0] / sR[2], y: sR[1] / sR[2] };
      const wTol = path === 'export' ? 2 / 255 : 8 / 255; // preview: 8-bit readback quantization of a ratio
      check(`${path}: measured mask weight matches the stored shape (max ${fmt(maxErr * 255)}/255 ≤ ${fmt(wTol * 255)}/255 over ${n} px)`, maxErr <= wTol && n > 500, {
        worst,
        n,
      });
      check(`${path}: mask weight centroid at its formula position (${fmt(dist(cM, cR))} px ≤ 0.5)`, dist(cM, cR) <= 0.5, { cM, cR });
      const rel = mDot ? { x: mDot.x - cM.x - (eDot.x - cR.x), y: mDot.y - cM.y - (eDot.y - cR.y) } : { x: Infinity, y: Infinity };
      check(`${path}: mask and dot stay on the same feature (offset vs formula ${fmt(Math.hypot(rel.x, rel.y))} px ≤ 1)`, Math.hypot(rel.x, rel.y) <= 1, rel);

      // the spot: the red dot is cloned onto the green dot's place
      const eG = featurePos(g, srcW, srcH, G_P);
      const eR = featurePos(g, srcW, srcH, R_Q);
      const spotWin = 1.2 * SPOT_RADIUS * local;
      const clone = centroid(off, eG.x, eG.y, spotWin, isRed);
      const green = centroid(off, eG.x, eG.y, spotWin, isGreen);
      const redSrc = centroid(off, eR.x, eR.y, 16, isRed);
      check(`${path}: the cloned red dot sits on the destination feature (${fmt(dist(clone, eG))} px ≤ ${tolPos})`, dist(clone, eG) <= tolPos, { clone, eG });
      check(`${path}: the green dot under the spot is gone`, green === null, green);
      check(`${path}: the source red dot stays at its own position (${fmt(dist(redSrc, eR))} px ≤ ${tolPos})`, dist(redSrc, eR) <= tolPos, { redSrc, eR });
      norm[path] = { dot: mDot && { x: mDot.x / off.w, y: mDot.y / off.h }, w: { x: cM.x / off.w, y: cM.y / off.h }, clone: clone && { x: clone.x / off.w, y: clone.y / off.h } };
    }
    const nd = Math.max(
      ...['dot', 'w', 'clone'].map((k) => (norm.preview[k] && norm.export[k] ? Math.max(Math.abs(norm.preview[k].x - norm.export[k].x), Math.abs(norm.preview[k].y - norm.export[k].y)) : Infinity))
    );
    check(`preview and export agree in normalized position for dot, mask and clone (${fmt(nd)} ≤ 0.001, spec 7)`, nd <= 0.001, norm);
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective (spec 6: exactly one resample pass per chain, masks and spots active):');
  {
    await setGeometry(combinedCases[2].g);
    const s0 = await rendererStats();
    await exportImg({ longEdge: 800 });
    const s1 = await rendererStats();
    check('the perspective pipeline is in use', s1.resamplePerspectivePipelineCreated === true, s1);
    check('one export records exactly one resample pass', s1.resamplePassesRecorded - s0.resamplePassesRecorded === 1, { before: s0.resamplePassesRecorded, after: s1.resamplePassesRecorded });
    check('no command encoder ever recorded more than one resample pass (preview, export, thumbnails)', s1.resamplePassesMaxPerEncoder === 1, s1);
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective (spec 16 + 6: undo, save, reopen):');
  const P1 = { vertical: -22.5, horizontal: 31 };
  const lifeGeo = geo({ x: 0.06, y: 0.08, w: 0.86, h: 0.84 }, 6, { quarterTurns: 1, flipH: false }, ZERO_P);
  {
    await setGeometry(lifeGeo);
    const past0 = await historyPast();
    await setGeometry({ ...lifeGeo, perspective: P1 });
    check('one perspective change is one undo entry', (await historyPast()) === past0 + 1, { past0, past: await historyPast() });
    await change(() => page.evaluate(() => window.__debug.undo()));
    const undone = await geometryState();
    check('undo restores the previous values', undone.perspective.vertical === 0 && undone.perspective.horizontal === 0, undone.perspective);
    await change(() => page.evaluate(() => window.__debug.redo()));
    const redone = await geometryState();
    check('redo brings them back', redone.perspective.vertical === P1.vertical && redone.perspective.horizontal === P1.horizontal, redone.perspective);
    const expBefore = await exportImg({ longEdge: 1200 });
    await save();
    const text = readFileSync(await lookPath(), 'utf8');
    const doc = JSON.parse(text);
    const inputNode = doc.graph.nodes.find((n) => n.type === 'input');
    check(
      'saved on the input node as perspective {vertical, horizontal}, not inside geometry',
      inputNode?.perspective?.vertical === P1.vertical && inputNode?.perspective?.horizontal === P1.horizontal && !('perspective' in (inputNode?.geometry ?? {})),
      inputNode
    );
    check('schemaVersion is unchanged (4)', doc.schemaVersion === 4, doc.schemaVersion);
    await openImage(PLAIN_JPG);
    await openImage(FEAT_JPG);
    const reopened = await geometryState();
    check('reopen restores the values', reopened.perspective.vertical === P1.vertical && reopened.perspective.horizontal === P1.horizontal, reopened);
    const expAfter = await exportImg({ longEdge: 1200 });
    check('reopen renders the same export pixels', sameImg(expBefore, expAfter), { a: [expBefore.w, expBefore.h], b: [expAfter.w, expAfter.h] });
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective (CLI fixture: the app export of the saved look):');
  {
    appExportJpg = join(FIX_DIR, 'app-export.jpg');
    await page.evaluate((p) => window.__debug.exportImageTo(p, { quality: 95, metadata: 'none' }), appExportJpg);
    await page.waitForTimeout(200);
    await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 120_000 });
    check('app export written', existsSync(appExportJpg), await page.evaluate(() => window.__debug.exportState()));
    cliLookText = readFileSync(await lookPath(), 'utf8');
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective (spec 19: filmstrip thumbnail and LUT export ignore perspective):');
  {
    const cellSel = `[data-testid="filmstrip-cell"][data-path="${FEAT_JPG}"] [data-testid="filmstrip-thumb"]`;
    const cellSrc = () => page.$eval(cellSel, (img) => img.src).catch(() => null);
    const cellHash = () =>
      page.evaluate(async (sel) => {
        const img = document.querySelector(sel);
        if (!img || !img.src) return null;
        await img.decode().catch(() => {});
        const canvas = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const { data } = ctx.getImageData(0, 0, img.naturalWidth, img.naturalHeight);
        const digest = await crypto.subtle.digest('SHA-256', data);
        return Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      }, cellSel);
    const waitSrcChange = async (prev) => {
      const t0 = Date.now();
      while (Date.now() - t0 < 8_000) {
        const s = await cellSrc();
        if (s && s !== prev) return s;
        await page.waitForTimeout(150);
      }
      return cellSrc();
    };
    const lutText = async (base) => {
      await page.evaluate(() => {
        window.__k5LutBefore = window.__debug.exportLutState();
      });
      await page.evaluate((b) => window.__debug.exportLutTo(b), base);
      await page.waitForFunction(() => {
        const s = window.__debug.exportLutState();
        return s && s !== window.__k5LutBefore && window.__debug.exportState().status !== 'working';
      }, null, { timeout: 60_000 });
      const info = await page.evaluate(() => window.__debug.exportLutState());
      const cube = info.paths.find((p) => p.endsWith('.cube'));
      return cube ? readFileSync(cube, 'utf8').replace(/^TITLE .*$/m, 'TITLE') : null;
    };

    // a colour edit so the cell is develop-aware, then perspective on vs off
    await change(() => page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.7)));
    let src = await cellSrc();
    await setGeometry({ ...lifeGeo, perspective: P1 });
    await save();
    src = await waitSrcChange(src);
    await page.waitForTimeout(800);
    const hashWith = await cellHash();
    const lutWith = await lutText(join(FIX_DIR, 'lut-with'));
    await setGeometry(lifeGeo);
    await save();
    await page.waitForTimeout(2_000);
    const hashWithout = await cellHash();
    const lutWithout = await lutText(join(FIX_DIR, 'lut-without'));
    await change(() => page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', -0.7)));
    await save();
    await waitSrcChange(await cellSrc());
    await page.waitForTimeout(800);
    const hashOther = await cellHash();
    check('the filmstrip cell has a develop-aware thumbnail', !!hashWith, hashWith);
    check('filmstrip thumbnail identical with and without perspective', hashWith === hashWithout, { hashWith, hashWithout });
    check('sanity: the same cell does change with a colour edit', hashOther !== hashWith, { hashOther, hashWith });
    check('LUT export written', !!lutWith && !!lutWithout, { lutWith: !!lutWith, lutWithout: !!lutWithout });
    check('LUT (.cube) identical with and without perspective', lutWith === lutWithout, { len: [lutWith?.length, lutWithout?.length] });
    await change(() => page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0)));
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective (spec 18: look paste keeps the target values; presets carry them only with geometry):');
  {
    const P2 = { vertical: 12, horizontal: -4 };
    await setGeometry({ ...lifeGeo, perspective: P1 });
    await change(() => page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.45)));
    await page.keyboard.press('Meta+Shift+c');
    await setGeometry({ ...lifeGeo, perspective: P2 });
    await change(() => page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0)));
    await page.keyboard.press('Meta+Shift+v');
    await page.waitForTimeout(400);
    const afterPaste = await geometryState();
    const devAfterPaste = (await graphState()).nodes.find((n) => n.id === 'dev');
    check('paste landed (develop ev from the clipboard)', devAfterPaste?.develop?.basic?.ev === 0.45, devAfterPaste?.develop?.basic);
    check('paste keeps the target perspective', afterPaste.perspective.vertical === P2.vertical && afterPaste.perspective.horizontal === P2.horizontal, afterPaste.perspective);

    await setGeometry({ ...lifeGeo, perspective: P1 });
    await page.evaluate((f) => window.__debug.savePreset('K5 with geometry', f), ALL_FAMILY_IDS);
    await page.evaluate((f) => window.__debug.savePreset('K5 without geometry', f), ALL_FAMILY_IDS.filter((id) => id !== 'geometry'));
    await page.waitForFunction(() => ['K5 with geometry', 'K5 without geometry'].every((n) => window.__debug.presetsState().some((p) => p.name === n)), null, { timeout: 10_000 });
    const presets = await page.evaluate(() => window.__debug.presetsState());
    const slugWith = presets.find((p) => p.name === 'K5 with geometry').slug;
    const slugWithout = presets.find((p) => p.name === 'K5 without geometry').slug;
    await setGeometry({ ...lifeGeo, perspective: P2 });
    await change(() => page.evaluate((s) => window.__debug.applyPreset(s), slugWithout));
    const g1 = await geometryState();
    check('a preset without the geometry family leaves the values alone', g1.perspective.vertical === P2.vertical && g1.perspective.horizontal === P2.horizontal, g1.perspective);
    await change(() => page.evaluate((s) => window.__debug.applyPreset(s), slugWith));
    const g2 = await geometryState();
    check('a preset with the geometry family carries the values', g2.perspective.vertical === P1.vertical && g2.perspective.horizontal === P1.horizontal, g2.perspective);
  }

  // =========================================================================
  // B. A plain copy of the features photo (default graph)
  // =========================================================================
  await openImage(PLAIN_JPG);
  const plainImg = await page.evaluate(() => window.__debug.imageState());
  check('plain fixture opened with a default graph (no spots/masks)', !(await graphState()).nodes.some((n) => n.kind === 'spots' || n.kind === 'mask'), null);

  // -------------------------------------------------------------------------
  console.log('verify-perspective (spec 4: extremes — no NaN, no black hole, no mirrored content):');
  {
    const RW = 600;
    const RH = 400;
    // calibration: with identity geometry the export reproduces the ramp (the default graph is identity on neutral values)
    await setGeometry(geo());
    const calX = await exportImg({ bits: 16, ramp: { w: RW, h: RH, axis: 'x' } });
    let calErr = 0;
    for (let y = 0; y < RH; y += 7) for (let x = 0; x < RW; x++) calErr = Math.max(calErr, Math.abs(lin(calX, x, y, 0) - (x + 0.5) / RW));
    check(`calibration: identity export reproduces the linear ramp (max ${fmt(calErr * 255)}/255)`, calErr <= 0.5 / 255, calErr);

    const combos = [
      [100, 100, 0],
      [100, -100, 0],
      [-100, 100, 0],
      [-100, -100, 0],
      [100, 0, 0],
      [0, -100, 0],
      [100, 100, 10],
      [-100, 100, -10],
    ];
    for (const [V, Hh, ang] of combos) {
      const base = geo(null, ang, null, { vertical: V, horizontal: Hh });
      const crops = [{ x: 0, y: 0, w: 1, h: 1 }];
      for (const [cx, cy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]) {
        const c = cornerCrop(base, RW, RH, 0.3, cx, cy);
        if (c) crops.push(c);
      }
      check(`V ${V} H ${Hh} angle ${ang}: a void-free 0.3 crop exists in every corner`, crops.length === 5, crops.length);
      let worst = { err: 0 };
      let inside = 0;
      let voidPx = 0;
      let badVoid = 0;
      let minD = Infinity;
      for (const crop of crops) {
        const g = { ...base, crop };
        await page.evaluate((gg) => window.__debug.setGeometry(gg), g);
        const ix = await exportImg({ bits: 16, ramp: { w: RW, h: RH, axis: 'x' } });
        const iy = await exportImg({ bits: 16, ramp: { w: RW, h: RH, axis: 'y' } });
        const f = perspectiveFrameRef(g, RW, RH);
        for (let y = 0; y < ix.h; y++) {
          for (let x = 0; x < ix.w; x++) {
            const vx = crop.x * f.W + x + 0.5 - f.W / 2;
            const vy = crop.y * f.H + y + 0.5 - f.H / 2;
            minD = Math.min(minD, 1 - f.kx * vx - f.ky * vy);
            const a = anchorOfPixel(f, crop, x, y);
            const out = !a || a[0] < -1 || a[1] < -1 || a[0] > f.W + 1 || a[1] > f.H + 1;
            const deep = a && a[0] >= 1 && a[1] >= 1 && a[0] <= f.W - 1 && a[1] <= f.H - 1;
            if (out) {
              voidPx++;
              if (Math.max(enc(ix, x, y, 0), enc(ix, x, y, 1), enc(ix, x, y, 2), enc(iy, x, y, 1)) > 1 / 255) badVoid++;
              continue;
            }
            if (!deep) continue;
            inside++;
            const ex = Math.min(Math.max(a[0], 0.5), f.W - 0.5) / f.W;
            const ey = Math.min(Math.max(a[1], 0.5), f.H - 0.5) / f.H;
            const err = Math.max(Math.abs(lin(ix, x, y, 1) - ex), Math.abs(lin(iy, x, y, 1) - ey), Math.abs(lin(ix, x, y, 0) - ex), Math.abs(lin(iy, x, y, 2) - ey));
            if (!(err <= worst.err)) worst = { err, x, y, crop, got: [lin(ix, x, y, 1), lin(iy, x, y, 1)], exp: [ex, ey] };
          }
        }
      }
      check(
        `V ${V} H ${Hh} angle ${ang}: every in-photo pixel reads the ramp at its anchor point (max ${fmt(worst.err * 255)}/255 ≤ 1/255, ${inside} px, min d ${fmt(minD)})`,
        worst.err <= 1 / 255 && inside > 0,
        worst
      );
      check(`V ${V} H ${Hh} angle ${ang}: every void pixel is black (${voidPx} void px)`, badVoid === 0, { badVoid, voidPx });
    }

    // the preview path at the extremes: no black hole inside the photo
    for (const [V, Hh] of [
      [100, 100],
      [-100, -100],
    ]) {
      let holes = 0;
      let checked = 0;
      let notBlackVoid = 0;
      for (const [cx, cy] of [
        [0, 0],
        [1, 1],
      ]) {
        const base = geo(null, 0, null, { vertical: V, horizontal: Hh });
        const crop = cornerCrop(base, plainImg.width, plainImg.height, 0.3, cx, cy);
        for (const c of [crop, { x: 0, y: 0, w: 1, h: 1 }]) {
          const g = { ...base, crop: c };
          await setGeometry(g);
          const img = await previewImg();
          const f = perspectiveFrameRef(g, plainImg.width, plainImg.height);
          for (let y = 0; y < img.h; y += 2) {
            for (let x = 0; x < img.w; x += 2) {
              const a = anchorOfPixel(f, c, x, y);
              const deep = a && a[0] >= 2 && a[1] >= 2 && a[0] <= f.W - 2 && a[1] <= f.H - 2;
              const out = !a || a[0] < -2 || a[1] < -2 || a[0] > f.W + 2 || a[1] > f.H + 2;
              const m = Math.max(enc(img, x, y, 0), enc(img, x, y, 1), enc(img, x, y, 2));
              if (deep) {
                checked++;
                if (m < 0.3) holes++;
              } else if (out && m > 1 / 255) notBlackVoid++;
            }
          }
        }
      }
      check(`preview V ${V} H ${Hh}: no black hole inside the photo (${checked} px) and black void`, holes === 0 && notBlackVoid === 0 && checked > 1000, { holes, notBlackVoid, checked });
    }
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective (spec 15: 90° turns and flip through the crop-mode buttons):');
  {
    const clickIn = async (testId) => {
      await page.locator('[data-testid="crop-toggle"]').click();
      await page.waitForSelector('[data-testid="crop-overlay"]', { timeout: 5_000 });
      const past = await historyPast();
      const before = await geometryState();
      await page.locator(`[data-testid="${testId}"]`).click();
      await page.waitForTimeout(200);
      const pastAfter = await historyPast();
      await page.locator('[data-testid="crop-done"]').click();
      await page.waitForSelector('[data-testid="crop-overlay"]', { state: 'detached', timeout: 5_000 });
      await page.waitForTimeout(400);
      return { steps: pastAfter - past, before };
    };
    const turnCases = [
      {
        button: 'crop-rotate-left',
        g: geo({ x: 0.18, y: 0.2, w: 0.6, h: 0.58 }, 5, null, { vertical: 40, horizontal: -25 }),
        // quarterTurns + 1 (90° CCW): new(x', y') = old(W − 1 − y', x')
        map: (W, H) => (x, y) => [W - 1 - y, x],
      },
      {
        button: 'crop-rotate-right',
        g: geo({ x: 0.2, y: 0.18, w: 0.55, h: 0.6 }, -3, { quarterTurns: 0, flipH: true }, { vertical: -35, horizontal: 30 }),
        // quarterTurns − 1 (90° CW): new(x', y') = old(y', H − 1 − x')
        map: (W, H) => (x, y) => [y, H - 1 - x],
      },
      {
        button: 'crop-flip',
        g: geo({ x: 0.12, y: 0.2, w: 0.6, h: 0.55 }, 0, null, { vertical: 30, horizontal: 45 }),
        // flipH mirrors the decoded x, so with an even quarterTurns the output mirrors left-right: new(x', y') = old(W − 1 − x', y')
        map: (W) => (x, y) => [W - 1 - x, y],
      },
      {
        button: 'crop-flip',
        g: geo({ x: 0.15, y: 0.1, w: 0.55, h: 0.7 }, 0, { quarterTurns: 1, flipH: false }, { vertical: -40, horizontal: 20 }),
        // flipH is applied BEFORE the turn, so with an odd quarterTurns the output mirrors top-bottom: new(x', y') = old(x', H − 1 − y')
        map: (W, H) => (x, y) => [x, H - 1 - y],
      },
    ];
    for (const { button, g, map } of turnCases) {
      const label = `${button} (quarterTurns ${g.orientation.quarterTurns}, angle ${g.angle})`;
      const ow = g.orientation.quarterTurns % 2 ? plainImg.fullHeight : plainImg.fullWidth;
      const oh = g.orientation.quarterTurns % 2 ? plainImg.fullWidth : plainImg.fullHeight;
      check(`${label}: the starting crop is void-free (case set-up)`, cropValidRef(g, ow, oh, g.crop), g);
      await setGeometry(g);
      const before = await exportImg({ longEdge: 1200 });
      const { steps, before: geoBefore } = await clickIn(button);
      const after = await exportImg({ longEdge: 1200 });
      const geoAfter = await geometryState();
      check(`${label}: one click is one undo step`, steps === 1, steps);
      const dimsOk = button === 'crop-flip' ? after.w === before.w && after.h === before.h : after.w === before.h && after.h === before.w;
      check(`${label}: output size ${button === 'crop-flip' ? 'kept' : 'swapped'}`, dimsOk, { before: [before.w, before.h], after: [after.w, after.h] });
      if (dimsOk) {
        const cmp = compareMapped(after, before, map(before.w, before.h));
        check(
          `${label}: the export is the same photo area turned/mirrored pixel for pixel (max ${fmt(cmp.max * 255)}/255 ≤ 2, mean ${fmt(cmp.mean * 255)}/255 ≤ 0.1)`,
          cmp.max <= 2 / 255 && cmp.mean <= 0.1 / 255,
          { cmp, geoAfter }
        );
      }
      await change(() => page.evaluate(() => window.__debug.undo()));
      const undone = await geometryState();
      check(`${label}: undo restores the geometry exactly`, JSON.stringify(undone) === JSON.stringify(geoBefore), { undone, geoBefore });
    }
  }

  // -------------------------------------------------------------------------
  console.log('verify-perspective (16-bit export agrees with the 8-bit export under perspective):');
  {
    await setGeometry(geo({ x: 0.1, y: 0.1, w: 0.75, h: 0.7 }, 4, { quarterTurns: 1, flipH: true }, { vertical: 55, horizontal: -60 }));
    const e8 = await exportImg({ bits: 8, longEdge: 1500 });
    const e16 = await exportImg({ bits: 16, longEdge: 1500 });
    const cmp = e8.w === e16.w && e8.h === e16.h ? compareMapped(e16, e8, (x, y) => [x, y]) : null;
    check(`renderToPixels16 vs renderToPixels: same size, max ${cmp ? fmt(cmp.max * 255) : '?'}/255 ≤ 1/255`, cmp && cmp.max <= 1 / 255 + 1e-9, cmp ?? { e8: [e8.w, e8.h], e16: [e16.w, e16.h] });
  }

  // =========================================================================
  // C. Straight lines through lens correction + perspective (spec 5)
  // =========================================================================
  await openImage(LINES_JPG);
  const linesImg = await page.evaluate(() => window.__debug.imageState());
  console.log('verify-perspective (spec 5: lens-corrected straight lines stay straight under perspective):');
  {
    /** Per line: measured centre points along the expected projected line, TLS fit residual, and max offset from the expected line. */
    const measureLines = (img, g, srcW, srcH, search) => {
      const sample = (x, y) => {
        const x0 = Math.floor(x - 0.5);
        const y0 = Math.floor(y - 0.5);
        const fx = x - 0.5 - x0;
        const fy = y - 0.5 - y0;
        if (x0 < 0 || y0 < 0 || x0 + 1 >= img.w || y0 + 1 >= img.h) return null;
        const v = (xx, yy) => 1 - enc(img, xx, yy, 1);
        return v(x0, y0) * (1 - fx) * (1 - fy) + v(x0 + 1, y0) * fx * (1 - fy) + v(x0, y0 + 1) * (1 - fx) * fy + v(x0 + 1, y0 + 1) * fx * fy;
      };
      let maxResid = 0;
      let maxOff = 0;
      let lines = 0;
      for (const line of LINES) {
        const [u0, v0, u1, v1] = line;
        const pts = [];
        for (let i = 4; i <= 76; i++) {
          const t = i / 80;
          const su = u0 + (u1 - u0) * t;
          const sv = v0 + (v1 - v0) * t;
          // skip samples near a crossing line: its darkness would pull the centroid along the search
          if (LINES.some((L) => L !== line && (L[0] === L[2] ? Math.abs(su - L[0]) * srcW : Math.abs(sv - L[1]) * srcH) < 30 * (srcW / FIX_W))) continue;
          const p = featurePos(g, srcW, srcH, [su, sv]);
          const p2 = featurePos(g, srcW, srcH, [u0 + (u1 - u0) * (t + 0.001), v0 + (v1 - v0) * (t + 0.001)]);
          if (!p || !p2) continue;
          const len = Math.hypot(p2.x - p.x, p2.y - p.y);
          const nx = -(p2.y - p.y) / len;
          const ny = (p2.x - p.x) / len;
          let s0 = 0;
          let s1 = 0;
          let ok = true;
          for (let s = -search; s <= search; s += 0.25) {
            const d = sample(p.x + nx * s, p.y + ny * s);
            if (d === null) {
              ok = false;
              break;
            }
            if (d > 0.3) {
              s0 += s * d;
              s1 += d;
            }
          }
          if (!ok || s1 === 0) continue;
          const off = s0 / s1;
          maxOff = Math.max(maxOff, Math.abs(off));
          pts.push([p.x + nx * off, p.y + ny * off]);
        }
        if (pts.length < 20) continue;
        lines++;
        const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
        const my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        let sxx = 0;
        let sxy = 0;
        let syy = 0;
        for (const [x, y] of pts) {
          sxx += (x - mx) * (x - mx);
          sxy += (x - mx) * (y - my);
          syy += (y - my) * (y - my);
        }
        const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        const nX = -Math.sin(th);
        const nY = Math.cos(th);
        for (const [x, y] of pts) maxResid = Math.max(maxResid, Math.abs((x - mx) * nX + (y - my) * nY));
      }
      return { maxResid, maxOff, lines };
    };
    const lens = (distortion) => change(() => page.evaluate((d) => window.__debug.setLens({ distortion: d, caRed: 0, caBlue: 0, vignette: 0, profile: { enabled: false } }), distortion));
    const lineCases = [
      { name: 'V +45 H −35', g: geo(null, 0, null, { vertical: 45, horizontal: -35 }) },
      { name: 'V −60 H +50, angle 4°, crop, 90° left', g: geo({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 }, 4, { quarterTurns: 1, flipH: false }, { vertical: -60, horizontal: 50 }) },
    ];
    await lens(LINES_DISTORTION);
    for (const { name, g } of lineCases) {
      await setGeometry(g);
      const prev = await previewImg();
      const exp = await exportImg({ longEdge: FIX_W });
      const mp = measureLines(prev, g, linesImg.width, linesImg.height, 8);
      const me = measureLines(exp, g, FIX_W, FIX_H, 8);
      check(`${name}, lens ${LINES_DISTORTION}: export lines straight (max residual ${fmt(me.maxResid)} px ≤ 0.5, ${me.lines}/8 lines) and on their formula position (${fmt(me.maxOff)} px ≤ 1.5)`, me.maxResid <= 0.5 && me.maxOff <= 1.5 && me.lines === 8, me);
      check(`${name}, lens ${LINES_DISTORTION}: preview lines straight (max residual ${fmt(mp.maxResid)} px ≤ 0.8 — the preview decode downscale alone gives ≈0.45, ${mp.lines}/8 lines) and on their formula position (${fmt(mp.maxOff)} px ≤ 1.5)`, mp.maxResid <= 0.8 && mp.maxOff <= 1.5 && mp.lines === 8, mp);
    }
    // the check can fail: without the lens correction the same lines are bent
    await lens(0);
    const exp0 = await exportImg({ longEdge: FIX_W });
    const m0 = measureLines(exp0, lineCases[1].g, FIX_W, FIX_H, 40);
    check(`control: without the lens correction the lines are measurably bent (max residual ${fmt(m0.maxResid)} px > 3)`, m0.maxResid > 3, m0);
  }

  check('no page errors', pageErrors.length === 0, pageErrors);
  const shaderErrs = await page.evaluate(() => window.__debug.shaderErrors());
  check('no shader compile errors', Object.keys(shaderErrs).length === 0, shaderErrs);
} finally {
  await app.close();
}

// =========================================================================
// D. CLI (spec 18): render the saved look; diff two looks
// =========================================================================
console.log('verify-perspective (spec 18: CLI render equals the app export; --diff lists both values):');
try {
  const cliDir = mkdtempSync(join(tmpdir(), 'silverbox-verify-perspective-cli-'));
  const runCli = (args) =>
    spawnSync(ELECTRON_BIN, [projectRoot, '--render', ...args], { env: appEnv, encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  if (!cliLookText || !appExportJpg) {
    check('CLI fixtures were produced by the app session', false, null);
  } else {
    const img = join(cliDir, 'cli.jpg');
    linkSync(FEAT_JPG, img);
    writeFileSync(img + '.silverbox.json', cliLookText);
    const outDir = join(cliDir, 'out');
    mkdirSync(outDir);
    const r = runCli(['--out', outDir, '--quality', '95', img]);
    check('CLI render exits 0', r.status === 0, { status: r.status, stderr: r.stderr?.slice(-2000) });
    const cliOut = join(outDir, 'cli.jpg');
    if (existsSync(cliOut)) {
      const a = await sharp(appExportJpg).raw().toBuffer({ resolveWithObject: true });
      const b = await sharp(cliOut).raw().toBuffer({ resolveWithObject: true });
      let max = 0;
      if (a.info.width === b.info.width && a.info.height === b.info.height) for (let i = 0; i < a.data.length; i++) max = Math.max(max, Math.abs(a.data[i] - b.data[i]));
      check(
        `CLI render of the look with perspective equals the app export (same size, max ${max}/255 ≤ 1)`,
        a.info.width === b.info.width && a.info.height === b.info.height && max <= 1,
        { app: [a.info.width, a.info.height], cli: [b.info.width, b.info.height], max }
      );
    }

    const docA = JSON.parse(cliLookText);
    const docB = JSON.parse(cliLookText);
    const inB = docB.graph.nodes.find((n) => n.type === 'input');
    inB.perspective = { vertical: 10, horizontal: -6 };
    const pathA = join(cliDir, 'a.json');
    const pathB = join(cliDir, 'b.json');
    writeFileSync(pathA, JSON.stringify(docA, null, 2) + '\n');
    writeFileSync(pathB, JSON.stringify(docB, null, 2) + '\n');
    const d = runCli(['--diff', pathA, pathB, '--image', img, '--json']);
    const line = d.stdout
      .split('\n')
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .find((l) => Array.isArray(l?.lines));
    const lines = line?.lines ?? [];
    const vLine = lines.find((l) => l.includes('perspective.vertical'));
    const hLine = lines.find((l) => l.includes('perspective.horizontal'));
    check('--diff lists perspective.vertical with both values', !!vLine && vLine.includes('22.5') && vLine.includes('10'), { lines, stderr: d.stderr?.slice(-1000) });
    check('--diff lists perspective.horizontal with both values', !!hLine && hLine.includes('31') && hLine.includes('6'), lines);
  }
  rmSync(cliDir, { recursive: true, force: true });
} finally {
  rmSync(FIX_DIR, { recursive: true, force: true });
  if (ownUserData) rmSync(userDataDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
