/**
 * Adobe RGB (1998) compatible export verify (docs/spec/features-next-3.md A1).
 *
 *  1. Uniform patches, linear Rec.2020 in, through the real renderer, IPC and
 *     encoder: the pixels stored in the PNG / TIFF / JPEG are the values this
 *     script computes on its own from the published primaries and gamma. A
 *     second conversion in sharp would move them by tens of codes. The same
 *     patches as sRGB and Display P3 match their own expected values.
 *  2. A photo exported through the store as PNG / JPEG / TIFF: each file's
 *     ICC profile is assets/AdobeCompat-v2.icc byte for byte, and the stored
 *     TIFF / PNG pixels are exactly the renderer's. Read with its profile
 *     applied, the PNG shows the sRGB export's colors.
 *  3. The export dialog offers "Adobe RGB (1998) compatible" and exports it;
 *     an output's override stores it as `colorSpaceExt` in the look file.
 *  4. CLI: --colorspace adobergb for all three formats, the override in a look
 *     file, and an unknown value rejected.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { ensureTestProjectEnv, seedLibraryDir } from './lib/testProject.mjs';
import { chooseSegment, readSegment, setChecked } from './lib/ui.mjs';

process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_SRC = resolve(projectRoot, process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW');
const JPG_SRC = resolve(projectRoot, process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG');
ensureTestProjectEnv();
if (!process.env.SILVERBOX_USER_DATA) {
  process.env.SILVERBOX_USER_DATA = mkdtempSync(join(tmpdir(), 'silverbox-adobergb-verify-'));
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

const ICC = readFileSync(join(projectRoot, 'assets', 'AdobeCompat-v2.icc'));
const LABEL = 'Adobe RGB (1998) compatible';

const work = mkdtempSync(join(tmpdir(), 'silverbox-adobergb-'));
const out = join(work, 'out');
mkdirSync(out);
const photo = (src, name) => {
  const p = join(work, name);
  copyFileSync(src, p, constants.COPYFILE_FICLONE);
  return p;
};
const J1 = photo(JPG_SRC, 'J1.JPG');
const A1 = photo(ARW_SRC, 'A1.ARW');

// --- the expected conversion, independent of the app's code ----------------
const inverse = (m) => {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [
    [e * i - f * h, c * h - b * i, b * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b * g - a * h, a * e - b * d],
  ].map((r) => r.map((x) => x / det));
};
const apply = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const D65 = [0.3127 / 0.329, 1, (1 - 0.3127 - 0.329) / 0.329];
const rgbToXyz = (xy) => {
  const M = [0, 1, 2].map((r) => xy.map(([x, y]) => [x / y, 1, (1 - x - y) / y][r]));
  const s = apply(inverse(M), D65);
  return M.map((r) => r.map((v, j) => v * s[j]));
};
const REC2020 = rgbToXyz([[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]]);
const srgbCurve = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const SPACES = {
  srgb: { toRgb: inverse(rgbToXyz([[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]])), curve: srgbCurve },
  p3: { toRgb: inverse(rgbToXyz([[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]])), curve: srgbCurve },
  adobergb: { toRgb: inverse(rgbToXyz([[0.64, 0.33], [0.21, 0.71], [0.15, 0.06]])), curve: (v) => v ** (256 / 563) },
};
/** The renderer holds linear pixels as half floats (11 significant bits), which can tip a value across a rounding boundary. */
const halfFloat = (v) => {
  if (v === 0) return 0;
  const step = 2 ** (Math.floor(Math.log2(v)) - 10);
  return Math.round(v / step) * step;
};
const expected = (space, rgb) =>
  apply(SPACES[space].toRgb, apply(REC2020, rgb.map(halfFloat))).map((v) => SPACES[space].curve(Math.min(1, Math.max(0, v))));

// Linear Rec.2020. The last two lie outside sRGB; the pure green lies outside AdobeRGB too.
const PATCHES = { grey: [0.18, 0.18, 0.18], white: [1, 1, 1], skin: [0.45, 0.3, 0.2], dark: [0.004, 0.006, 0.01], red: [0.627, 0.069, 0.016], cyan: [0.1, 0.6, 0.55], green: [0, 1, 0] };

const read8 = async (path) => sharp(path, { ignoreIcc: true, limitInputPixels: false }).removeAlpha().raw().toBuffer();
const read16 = async (path) => {
  const b = await sharp(path, { ignoreIcc: true, limitInputPixels: false }).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
  return new Uint16Array(b.buffer, b.byteOffset, b.length / 2);
};
/** Same rolling hash as the page-side one below. */
const hash = (a) => {
  let h = 0;
  for (let i = 0; i < a.length; i++) h = (Math.imul(h, 31) + a[i]) | 0;
  return h;
};
/** Largest distance of any stored sample from the patch's expected value, in codes of `max`. */
const distance = (px, want, max) => {
  let d = 0;
  for (let i = 0; i < px.length; i++) d = Math.max(d, Math.abs(px[i] - want[i % 3] * max));
  return d;
};
const hasIcc = async (path) => !!(await sharp(path).metadata()).icc?.equals(ICC);

const app = await electron.launch({ args: [projectRoot], env: { ...process.env } });
try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 30_000 });
  await page.waitForFunction(() => window.__debug?.settingsState() != null && window.__storeForVerify != null, null, { timeout: 30_000 });
  const openAndWait = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(
      (p) => window.__storeForVerify?.getState().imagePath === p && window.__debug?.imageState()?.status === 'ready',
      path,
      { timeout: 120_000 }
    );
  };
  const exportTo = async (path, opts) => {
    await page.evaluate(
      ([p, o]) => {
        window.__exp = undefined;
        void window.__storeForVerify
          .getState()
          .exportImage(p, o)
          .then(() => {
            const s = window.__storeForVerify.getState();
            window.__exp = { status: s.exportStatus, error: s.exportError };
          });
      },
      [path, opts]
    );
    await page.waitForFunction(() => window.__exp !== undefined, null, { timeout: 300_000 });
    return page.evaluate(() => window.__exp);
  };

  // -------------------------------------------------------------------------
  console.log('verify-adobergb (1. uniform patches match the expected conversion):');
  await openAndWait(J1); // a JPEG's default look is neutral, so the patches reach the exit unchanged
  for (const colorSpace of ['adobergb', 'srgb', 'p3']) {
    const worst = { png: 0, tif: 0, jpg: 0 };
    for (const [name, rgb] of Object.entries(PATCHES)) {
      const path = (ext) => join(out, `${colorSpace}-${name}.${ext}`);
      await page.evaluate(
        async ({ rgb: c, colorSpace: cs, paths }) => {
          const width = 32;
          const height = 16;
          const data = new Float32Array(width * height * 4);
          for (let i = 0; i < data.length; i += 4) data.set([...c, 1], i);
          for (const [ext, outPath] of Object.entries(paths)) {
            const bits = ext === 'tif' ? 16 : 8;
            const r = await window.__debug.exportPixelsForVerify({ bits, colorSpace: cs, image: { data: data.slice(), width, height } }); // the worker takes the buffer
            await window.silverbox.exportEncode({
              data: r.data.buffer,
              pixelFormat: bits === 16 ? 'rgb16' : 'rgba8',
              width: r.width,
              height: r.height,
              outPath,
              quality: 100,
              maxDim: null,
              metadata: 'none',
              colorSpace: cs,
            });
          }
        },
        { rgb, colorSpace, paths: { png: path('png'), tif: path('tif'), jpg: path('jpg') } }
      );
      const want = expected(colorSpace, rgb);
      worst.png = Math.max(worst.png, distance(await read8(path('png')), want, 255));
      worst.jpg = Math.max(worst.jpg, distance(await read8(path('jpg')), want, 255));
      worst.tif = Math.max(worst.tif, distance(await read16(path('tif')), want, 65535));
    }
    info(`${colorSpace}: worst distance png ${worst.png.toFixed(3)}/255, jpg ${worst.jpg.toFixed(3)}/255, tif ${worst.tif.toFixed(1)}/65535`);
    // 8-bit: the rounding (0.5), plus the 4-place sRGB / P3 matrices. JPEG adds
    // its YCbCr rounding. 16-bit: half floats step by 32/65535 near white.
    check(`${colorSpace}: PNG pixels are the expected values, rounded`, worst.png <= (colorSpace === 'adobergb' ? 0.51 : 0.75), worst.png);
    check(`${colorSpace}: JPEG pixels within 2/255`, worst.jpg <= 2, worst.jpg);
    check(`${colorSpace}: 16-bit TIFF pixels within 40/65535`, worst.tif <= 40, worst.tif);
  }

  // -------------------------------------------------------------------------
  console.log('verify-adobergb (2. a photo through the store):');
  await openAndWait(A1);
  const ref = await page.evaluate(async () => {
    const h = {};
    for (const bits of [8, 16]) {
      const { data } = await window.__debug.exportPixelsForVerify({ bits, colorSpace: 'adobergb' });
      let v = 0;
      for (let i = 0; i < data.length; i++) if (bits === 16 || i % 4 !== 3) v = (Math.imul(v, 31) + data[i]) | 0;
      h[bits] = v;
    }
    return h;
  });
  for (const ext of ['png', 'jpg', 'tif']) {
    const r = await exportTo(join(out, `photo.${ext}`), { colorSpace: 'adobergb', metadata: 'all' });
    check(`${ext}: exported with AdobeCompat-v2.icc, byte for byte`, r.status === 'idle' && (await hasIcc(join(out, `photo.${ext}`))), r);
  }
  check('png: stored pixels are the renderer pixels', hash(await read8(join(out, 'photo.png'))) === ref[8], null);
  check('tif: stored pixels are the renderer pixels', hash(await read16(join(out, 'photo.tif'))) === ref[16], null);
  {
    // sharp applies an embedded profile on read: both files must then show the same colors.
    await exportTo(join(out, 'photo-srgb.png'), { colorSpace: 'srgb', metadata: 'none' });
    const shown = async (path) => sharp(path).resize(400).removeAlpha().raw().toBuffer();
    const [a, s, untagged] = [await shown(join(out, 'photo.png')), await shown(join(out, 'photo-srgb.png')), await sharp(join(out, 'photo.png'), { ignoreIcc: true }).resize(400).removeAlpha().raw().toBuffer()];
    const mean = (x, y) => x.reduce((sum, v, i) => sum + Math.abs(v - y[i]), 0) / x.length;
    info(`mean difference from the sRGB export: ${mean(a, s).toFixed(3)}/255 with the profile applied, ${mean(untagged, s).toFixed(3)}/255 without`);
    check('png: with its profile applied it shows the colors of the sRGB export', mean(a, s) < 1 && mean(untagged, s) > mean(a, s), [mean(a, s), mean(untagged, s)]);
  }
  await exportTo(join(out, 'small.jpg'), { colorSpace: 'adobergb', maxDim: 800, sharpen: 'standard', metadata: 'all' });
  const small = await sharp(join(out, 'small.jpg')).metadata();
  check('jpg: resized and sharpened, still tagged, EXIF and XMP kept', small.width === 800 && !!small.icc?.equals(ICC) && !!small.exif && !!small.xmp, { w: small.width, exif: !!small.exif, xmp: !!small.xmp });

  // -------------------------------------------------------------------------
  console.log('verify-adobergb (3. export dialog and output override):');
  const ui = (id) => page.locator(`[data-testid="${id}"]`);
  await ui('export-button').click();
  await ui('export-dialog').waitFor({ timeout: 5_000 });
  const row = ui('export-colorspace');
  check('the color space row offers the three spaces', JSON.stringify(await row.locator('[role="radio"]').allTextContents()) === JSON.stringify(['sRGB', 'Display P3', LABEL]), await row.locator('[role="radio"]').allTextContents());
  await chooseSegment(row, 'adobergb');
  check('it is chosen', (await readSegment(row)) === 'adobergb', await readSegment(row));
  const fits = await row.evaluate((el) => {
    const dialog = el.closest('[data-testid="export-dialog"]').getBoundingClientRect();
    return el.getBoundingClientRect().right <= dialog.right && [...el.querySelectorAll('[role="radio"]')].every((b) => b.scrollWidth <= b.clientWidth + 1);
  });
  check('the row fits in the dialog and no label is cut', fits, fits);
  mkdirSync(join(projectRoot, 'test-artifacts'), { recursive: true });
  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'adobergb-dialog.png') });
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, join(out, 'dialog.jpg'));
  await ui('export-run-button').click();
  await page.waitForFunction(() => window.__debug.exportState().status === 'working', null, { timeout: 10_000 });
  await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
  check('the Export button writes a tagged file', existsSync(join(out, 'dialog.jpg')) && (await hasIcc(join(out, 'dialog.jpg'))), await page.evaluate(() => window.__debug.exportState()));
  if ((await ui('export-dialog').count()) > 0) await ui('export-close-button').click();

  await page.locator('.react-flow__node[data-id="out"]').click();
  await setChecked(ui('export-override-colorspace-enabled'), true);
  await ui('export-override-colorspace').scrollIntoViewIfNeeded();
  await ui('export-override-colorspace').selectOption('adobergb');
  const override = await page.evaluate(() => window.__debug.graphState().nodes.find((n) => n.id === 'out').export);
  check('the output override holds adobergb', override?.colorSpace === 'adobergb', override);
  await page.screenshot({ path: join(projectRoot, 'test-artifacts', 'adobergb-override.png') });
  await exportTo(join(out, 'override.jpg'), { colorSpace: 'srgb', maxDim: 400 });
  check('the override wins over the default', await hasIcc(join(out, 'override.jpg')), null);

  check('no page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
}

// ---------------------------------------------------------------------------
console.log('verify-adobergb (4. CLI):');
{
  const ELECTRON_BIN = join(projectRoot, 'node_modules', '.bin', 'electron');
  const runCli = (args) =>
    spawnSync(ELECTRON_BIN, [projectRoot, '--render', ...args], { env: { ...process.env }, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024 });
  const cliDir = join(work, 'cli');
  mkdirSync(cliDir);
  const C1 = photo(ARW_SRC, 'C1.ARW');
  for (const [format, ext] of [['jpeg', 'jpg'], ['png', 'png'], ['tiff', 'tif']]) {
    const r = runCli(['--out', cliDir, '--format', format, '--colorspace', 'adobergb', '--max-dim', '600', C1]);
    const file = join(cliDir, `C1.${ext}`);
    check(`--colorspace adobergb --format ${format}: tagged with AdobeCompat-v2.icc`, r.status === 0 && existsSync(file) && (await hasIcc(file)), { status: r.status, stderr: r.stderr?.slice(-300) });
  }
  const bad = runCli(['--out', cliDir, '--colorspace', 'prophoto', C1]);
  check('an unknown color space is a usage error (exit 2)', bad.status === 2 && /--colorspace must be srgb\|p3\|adobergb/.test(bad.stderr ?? ''), { status: bad.status, stderr: bad.stderr?.slice(-300) });

  const C2 = photo(ARW_SRC, 'C2.ARW');
  writeFileSync(
    `${C2}.silverbox.json`,
    JSON.stringify({
      schemaVersion: 4,
      graph: {
        nodes: [
          { id: 'in', type: 'input', position: { x: 0, y: 0 } },
          { id: 'out', type: 'output', position: { x: 200, y: 0 }, export: { colorSpaceExt: 'adobergb' } },
        ],
        edges: [{ id: 'e0', from: 'in', to: 'out' }],
      },
    })
  );
  const r2 = runCli(['--out', cliDir, '--max-dim', '600', C2]);
  check("a look's colorSpaceExt override is used without the flag", r2.status === 0 && (await hasIcc(join(cliDir, 'C2.jpg'))), { status: r2.status, stderr: r2.stderr?.slice(-300) });
}

rmSync(work, { recursive: true, force: true });
if (failures > 0) {
  console.log(`verify-adobergb: ${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('verify-adobergb: all checks passed');
