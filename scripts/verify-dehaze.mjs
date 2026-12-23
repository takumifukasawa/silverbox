/**
 * Scene-adaptive dehaze verify (docs/spec/features-next-3.md Q4). The haze
 * statistic itself is unit-tested in dehazeAdaptation.test.ts; this drives the
 * app over two generated photos: the same scene, clear and behind a veil of
 * haze (I = J·t + A·(1 − t)), each carrying the SAME mid-grey reference patch.
 * Whatever Dehaze does to that patch is the effect of the slider alone, so the
 * two photos compare directly.
 *
 *  1. Dehaze 0 = the untouched render, byte for byte, also after a round trip.
 *  2. The same value moves the patch more in the hazy photo, both directions.
 *     GPU matches the CPU reference in both photos.
 *  3. The full-size export has the preview's strength (the statistic must not
 *     depend on resolution).
 *  4. LUT export: dehaze is still baked in, nothing is reported as skipped,
 *     and the .cube maps the patch to what the canvas shows.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { ensureTestProjectEnv, rmLook } from './lib/testProject.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
ensureTestProjectEnv();
const GPU_CPU_TOLERANCE = 1 / 255;
const ARTIFACTS = join(projectRoot, 'test-artifacts');
const LUT_SUFFIXES = ['.cube', '-unity.png', '-ue.png', '-webgl.txt'];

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

// --- the two photos ----------------------------------------------------------

// Larger than the preview's long edge (2560), so preview and export measure different pixels.
const WIDTH = 3072;
const HEIGHT = 2048;
const PATCH_LEVEL = 128;
/** The grey reference patch, as fractions of the frame. */
const PATCH = { x: 0.45, y: 0.45, w: 0.1, h: 0.1 };
const AIRLIGHT = 0.8;

const encode = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** Coloured blocks, each with one nearly black channel, under a band of sky; transmission t = 1 is clear air. */
async function writeScene(path, t) {
  const blocks = [
    [0.3, 0.06, 0.005],
    [0.05, 0.22, 0.008],
    [0.006, 0.08, 0.3],
    [0.2, 0.18, 0.007],
  ];
  const toByte = (j) => Math.round(255 * encode(j * t + AIRLIGHT * (1 - t)));
  const blockBytes = blocks.map((b) => b.map(toByte));
  const skyBytes = [0.8, 0.8, 0.8].map(toByte);
  const patchBytes = [PATCH_LEVEL, PATCH_LEVEL, PATCH_LEVEL];
  const px = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    const v = y / HEIGHT;
    for (let x = 0; x < WIDTH; x++) {
      const u = x / WIDTH;
      const inPatch = u >= PATCH.x && u < PATCH.x + PATCH.w && v >= PATCH.y && v < PATCH.y + PATCH.h;
      const color = inPatch ? patchBytes : v < 0.125 ? skyBytes : blockBytes[(Math.floor(x / 384) + Math.floor(y / 256)) % 4];
      px.set(color, (y * WIDTH + x) * 3);
    }
  }
  await sharp(px, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
    .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
    .toFile(path);
}

/** Trilinear isn't needed on the grey axis: interpolate between the two nearest r = g = b entries. */
function cubeGrey(text, level) {
  const lines = text.split('\n').map((l) => l.trim());
  const n = Number(lines.find((l) => l.startsWith('LUT_3D_SIZE')).split(/\s+/)[1]);
  const data = lines.filter((l) => /^[-\d.]/.test(l)).map((l) => l.split(/\s+/).map(Number));
  const at = (i) => data[i * (1 + n + n * n)][1];
  const f = level * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  return at(i) + (at(i + 1) - at(i)) * (f - i);
}

const workDir = mkdtempSync(join(tmpdir(), 'silverbox-dehaze-'));
const PHOTOS = { clear: join(workDir, 'clear.jpg'), hazy: join(workDir, 'hazy.jpg') };
await writeScene(PHOTOS.clear, 1);
await writeScene(PHOTOS.hazy, 0.6);
mkdirSync(ARTIFACTS, { recursive: true });
const lutBase = (name) => join(ARTIFACTS, `dehaze-lut-${name}`);
const removeLuts = () => {
  for (const name of Object.keys(PHOTOS)) for (const suffix of LUT_SUFFIXES) rmSync(lutBase(name) + suffix, { force: true });
};
for (const p of Object.values(PHOTOS)) rmLook(p);
removeLuts();

const app = await electron.launch({ args: [projectRoot] });
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  const gpuMean = () => page.evaluate(() => window.__debug.readbackMean());
  const cpuMean = () => page.evaluate(() => window.__debug.cpuReferenceMean());
  const setDehaze = (v) => page.evaluate((value) => window.__debug.updateNodeParam('dev', 'effects.dehaze', value), v);
  const dims = () => page.evaluate(() => { const i = window.__debug.imageForVerify(); return { width: i.width, height: i.height }; });
  /** Crop of the canvas around the patch: enough for both the patch mean and an exact before/after comparison. */
  const canvasCrop = async () => {
    const { width, height } = await dims();
    // readbackMean first: it waits for the render of the latest edit
    await gpuMean();
    const rect = [0.4 * width, 0.4 * height, 0.2 * width, 0.2 * height].map(Math.round);
    return { data: await page.evaluate((r) => window.__debug.encodedCropForVerify(...r), rect), width: rect[2], height: rect[3] };
  };
  const cropPatch = ({ data, width, height }) => {
    // the patch is the crop's central half; read the central quarter
    let sum = 0;
    let n = 0;
    for (let y = Math.round(0.375 * height); y < 0.625 * height; y++) {
      for (let x = Math.round(0.375 * width); x < 0.625 * width; x++) {
        for (let c = 0; c < 3; c++) sum += data[(y * width + x) * 4 + c];
        n += 3;
      }
    }
    return sum / (n * 255);
  };
  const sameBytes = (a, b) => a.data.length === b.data.length && a.data.every((v, i) => v === b.data[i]);
  const exportPatch = () =>
    page.evaluate(async (p) => {
      const out = await window.__debug.exportPixelsForVerify({ bits: 8, colorSpace: 'srgb' });
      const x0 = Math.round((p.x + p.w / 4) * out.width);
      const x1 = Math.round((p.x + (3 * p.w) / 4) * out.width);
      const y0 = Math.round((p.y + p.h / 4) * out.height);
      const y1 = Math.round((p.y + (3 * p.h) / 4) * out.height);
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 3; c++) sum += out.data[(y * out.width + x) * 4 + c];
      return { mean: sum / ((x1 - x0) * (y1 - y0) * 3 * 255), width: out.width };
    }, PATCH);

  const shift = {};
  for (const [name, path] of Object.entries(PHOTOS)) {
    console.log(`verify-dehaze (${name} photo):`);
    await page.evaluate((p) => void window.__openImageByPath(p), path);
    await page.waitForFunction((p) => window.__debug?.folderState().currentPath === p && window.__debug.imageState().status === 'ready', path, {
      timeout: 120_000,
    });
    const neutral = await canvasCrop();
    const neutralPatch = cropPatch(neutral);
    check('the reference patch opens as the same mid-grey', Math.abs(neutralPatch - PATCH_LEVEL / 255) < 1 / 255, neutralPatch);

    await setDehaze(50);
    const plus = cropPatch(await canvasCrop());
    const [gpu, cpu] = [await gpuMean(), await cpuMean()];
    check('dehaze +50: GPU matches CPU reference (within 1/255)', meansMatch(gpu, cpu), { gpu, cpu });

    const exported = await exportPatch();
    check('dehaze +50: full-size export has the preview strength (within 1/255)', exported.width === WIDTH && Math.abs(exported.mean - plus) < 1 / 255, {
      exported,
      preview: plus,
    });

    await page.evaluate((p) => window.__debug.exportLutTo(p), lutBase(name));
    await page.waitForFunction(() => window.__debug.exportState().status !== 'working', undefined, { timeout: 120_000 });
    const lut = await page.evaluate(() => window.__debug.exportLutState());
    check('LUT export reports nothing skipped', lut?.skipped.length === 0, lut);
    const cube = existsSync(`${lutBase(name)}.cube`) ? cubeGrey(readFileSync(`${lutBase(name)}.cube`, 'utf8'), PATCH_LEVEL / 255) : null;
    check('the .cube maps the patch to what the canvas shows (within 1/255)', cube !== null && Math.abs(cube - plus) < 1 / 255, { cube, canvas: plus });

    await setDehaze(-50);
    const minus = cropPatch(await canvasCrop());
    await setDehaze(0);
    check('dehaze back at 0 is the untouched render, byte for byte', sameBytes(await canvasCrop(), neutral), null);
    shift[name] = { plus: neutralPatch - plus, minus: minus - neutralPatch };
    check('+50 darkens and -50 lifts the patch', shift[name].plus > 0 && shift[name].minus > 0, shift[name]);
  }

  console.log('verify-dehaze (clear vs hazy):');
  console.log(`  patch shift at +50: clear ${shift.clear.plus.toFixed(4)}, hazy ${shift.hazy.plus.toFixed(4)}`);
  check('+50 acts more strongly on the hazy photo (at least 1.5×)', shift.hazy.plus > 1.5 * shift.clear.plus, shift);
  check('-50 acts more strongly on the hazy photo (at least 1.5×)', shift.hazy.minus > 1.5 * shift.clear.minus, shift);
} finally {
  await app.close();
  for (const p of Object.values(PHOTOS)) rmLook(p);
  rmSync(workDir, { recursive: true, force: true });
  removeLuts();
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
