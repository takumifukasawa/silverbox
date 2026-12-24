/**
 * 16-bit TIFF export verify (docs/spec/features-next-2.md G). Drives the
 * store (window.__storeForVerify / window.__debug) and the preload API
 * directly — the format selector for a batch is a later UI task — then
 * reads every file back with sharp in Node.
 *
 *  1. Smooth gradient through the real IPC + main encoder: bitsPerSample
 *     16, deflate + horizontal predictor, > 2000 distinct values per channel,
 *     values that are not multiples of 257, and the file's pixels equal the
 *     renderer's 16-bit pixels.
 *  2. A photo exported as TIFF and PNG (sRGB and Display P3): the TIFF
 *     rounded to 8 bits is within 1/255 of the PNG; the TIFF's stored pixels
 *     equal renderToPixels16 exactly (the ICC changed nothing); the profile
 *     is the same one the PNG carries. `sips -g all` and `tiffinfo` (if
 *     installed) are printed for one file.
 *  3. Long edge: same size as the PNG export at the same setting.
 *  4. Sharpen low/standard/high: luma gradient energy grows in that order
 *     (low ≥ 1.05× none); a uniform colour sharpened 'high' stays within
 *     64/65535 for sRGB and P3.
 *  5. Metadata all/minimal/none: camera information in XMP, never EXIF.
 *  6. Injected failure after the encode and after the ICC append (single
 *     export and batch): the export reports failure, no file and no temp
 *     file is left, an existing file of the same name is untouched.
 *  7. Batch with settings.export.format 'tiff': `.tif` names, an existing
 *     file is never overwritten (numbered name), 16-bit files.
 *  8. 33 MP photo (SILVERBOX_TEST_PORTRAIT_ARW): a single full-resolution
 *     export and a batch of three; time and peak process memory printed.
 *  9. CLI `--format tiff` / `png` / default, and `--format` rejected with
 *     `--check` (run after the app is closed: one Electron at a time).
 *
 * Every photo is a clone of the fixtures in a temp dir, so no look or
 * sidecar is ever written next to the originals; all output is deleted at
 * the end.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { ensureTestProjectEnv, seedLibraryDir } from './lib/testProject.mjs';

process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_SRC = resolve(projectRoot, process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW');
// 33 MP fixture, same fallback verify-readback16 / verify-view use.
const BIG_SRC = resolve(projectRoot, process.env.SILVERBOX_TEST_PORTRAIT_ARW ?? 'test-assets/italy/DSC06787.ARW');
ensureTestProjectEnv();
if (!process.env.SILVERBOX_USER_DATA) {
  process.env.SILVERBOX_USER_DATA = mkdtempSync(join(tmpdir(), 'silverbox-tiff-verify-'));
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

// Fixture photos: copy-on-write clones (instant on APFS) in a scratch tree.
const work = mkdtempSync(join(tmpdir(), 'silverbox-tiff-'));
const photo = (src, name) => {
  const p = join(work, name);
  copyFileSync(src, p, constants.COPYFILE_FICLONE);
  return p;
};
const T1 = photo(ARW_SRC, 'T1.ARW');
const B1 = photo(ARW_SRC, 'B1.ARW');
const B2 = photo(ARW_SRC, 'B2.ARW');
const out = join(work, 'out');
mkdirSync(out);

/** Classic-TIFF IFD0 reader: tag → { type, count, value (first SHORT/LONG, out-of-line SHORTs followed) }. */
function tiffTags(path) {
  const b = readFileSync(path);
  const le = b.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  if (u16(2) !== 42) throw new Error(`${path}: not a classic TIFF`);
  const ifd = u32(4);
  const tags = new Map();
  for (let i = 0, n = u16(ifd); i < n; i++) {
    const e = ifd + 2 + i * 12;
    const type = u16(e + 2);
    const count = u32(e + 4);
    let value = type === 3 ? u16(e + 8) : u32(e + 8);
    if (type === 3 && count > 2) value = u16(u32(e + 8));
    tags.set(u16(e), { type, count, value });
  }
  return tags;
}

/** Stored 16-bit samples, ignoring the embedded profile. */
async function read16(path) {
  const { data, info: i } = await sharp(path, { ignoreIcc: true, limitInputPixels: false })
    .toColourspace('rgb16')
    .raw({ depth: 'ushort' })
    .toBuffer({ resolveWithObject: true });
  return { px: new Uint16Array(data.buffer, data.byteOffset, data.length / 2), width: i.width, height: i.height };
}
async function read8(path) {
  const { data, info: i } = await sharp(path, { ignoreIcc: true, limitInputPixels: false }).raw().toBuffer({ resolveWithObject: true });
  return { px: data, width: i.width, height: i.height, channels: i.channels };
}
/** Same rolling hash as the page-side one below. */
function hash16(a) {
  let h = 0;
  for (let i = 0; i < a.length; i++) h = (Math.imul(h, 31) + a[i]) | 0;
  return h;
}
/** Luma gradient energy (mean squared forward differences, luma 0..1) — the measure spec F6 and verify-exportsettings use. */
function gradientEnergy({ px, width, height }) {
  const L = new Float64Array(width * height);
  for (let i = 0; i < L.length; i++) L[i] = (0.2126 * px[i * 3] + 0.7152 * px[i * 3 + 1] + 0.0722 * px[i * 3 + 2]) / 65535;
  let sum = 0;
  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width - 1; x++) {
      const i = y * width + x;
      sum += (L[i + 1] - L[i]) ** 2 + (L[i + width] - L[i]) ** 2;
    }
  }
  return sum / ((width - 1) * (height - 1));
}
const tempFilesIn = (dir) => readdirSync(dir).filter((n) => n.includes('.silverbox-tmp-'));
const is16BitTiff = (path) => {
  const t = tiffTags(path);
  return t.get(258)?.value === 16 && t.get(277)?.value === 3 && t.get(259)?.value === 8 && t.get(317)?.value === 2;
};

let app = await electron.launch({ args: [projectRoot], env: { ...process.env } });
const memNow = () =>
  app.evaluate(({ app: a }) => {
    let total = 0;
    for (const p of a.getAppMetrics()) total += p.memory.workingSetSize;
    return total / 1024;
  });
/** Run `fn` while polling the summed process working set every 200 ms; returns { result, ms, baseMB, peakMB }. */
async function measured(fn) {
  const baseMB = await memNow();
  let peakMB = baseMB;
  let polling = true;
  const poller = (async () => {
    while (polling) {
      const m = await memNow().catch(() => null);
      if (m !== null && m > peakMB) peakMB = m;
      await new Promise((r) => setTimeout(r, 200));
    }
  })();
  const t0 = Date.now();
  try {
    const result = await fn();
    return { result, ms: Date.now() - t0, baseMB, peakMB };
  } finally {
    polling = false;
    await poller;
  }
}

try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 30_000 });
  await page.waitForFunction(() => window.__debug?.settingsState() != null && window.__storeForVerify != null, null, { timeout: 30_000 });
  const S = (fn, arg) => page.evaluate(fn, arg);
  const openAndWait = async (path) => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(
      (p) => {
        const s = window.__debug?.imageState();
        return window.__storeForVerify?.getState().imagePath === p && (s?.status === 'ready' || s?.status === 'error');
      },
      path,
      { timeout: 120_000 }
    );
  };
  // Fire-and-forget export, then wait for its outcome (exportImage never throws; it sets exportStatus).
  const exportTo = async (path, opts) => {
    await S(
      ([p, o]) => {
        window.__exp = undefined;
        void window.__storeForVerify
          .getState()
          .exportImage(p, o)
          .then(() => {
            const s = window.__storeForVerify.getState();
            window.__exp = { status: s.exportStatus, error: s.exportError, info: s.exportInfo };
          });
      },
      [path, opts]
    );
    await page.waitForFunction(() => window.__exp !== undefined, null, { timeout: 300_000 });
    return S(() => window.__exp);
  };
  const startBatch = async (opts) => {
    await S((o) => {
      window.__batchResult = undefined;
      void window.__storeForVerify
        .getState()
        .startBatchExport(o)
        .then((r) => {
          window.__batchResult = r;
        });
    }, opts);
    await page.waitForFunction(() => window.__batchResult !== undefined, null, { timeout: 600_000 });
    return S(() => window.__batchResult);
  };
  // Encode packed RGB16 straight through the preload API (the same IPC exportOnePath uses).
  const encodeVia = (req) =>
    S(async (r) => {
      const data = Uint16Array.from(r.values);
      try {
        return await window.silverbox.exportEncode({ ...r.req, data: data.buffer, pixelFormat: 'rgb16', width: r.width, height: r.height });
      } catch (err) {
        return { error: String(err) };
      }
    }, req);

  await openAndWait(T1);
  check('fixture photo opened', (await S(() => window.__debug.imageState().status)) === 'ready', await S(() => window.__debug.imageState()));

  // -------------------------------------------------------------------------
  console.log('verify-tiff (1. smooth gradient through IPC and the main encoder):');
  const gradPath = join(out, 'gradient.tif');
  const grad = await S(async (outPath) => {
    // even steps in the ENCODED domain, as verify-readback16 does
    const decode = (t) => (t <= 0.04045 ? t / 12.92 : ((t + 0.055) / 1.055) ** 2.4);
    const width = 8192;
    const height = 4;
    const data = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = decode(x / (width - 1));
        data.set([v, v, v, 1], (y * width + x) * 4);
      }
    }
    const r = await window.__debug.exportPixelsForVerify({ bits: 16, colorSpace: 'srgb', image: { data, width, height } });
    let h = 0;
    for (let i = 0; i < r.data.length; i++) h = (Math.imul(h, 31) + r.data[i]) | 0;
    const res = await window.silverbox.exportEncode({
      data: r.data.buffer,
      pixelFormat: 'rgb16',
      width: r.width,
      height: r.height,
      outPath,
      quality: 90,
      maxDim: null,
      metadata: 'none',
      colorSpace: 'srgb',
    });
    return { hash: h, res };
  }, gradPath);
  const gradTags = tiffTags(gradPath);
  check('bitsPerSample 16, 3 samples, deflate (8), horizontal predictor (2)', is16BitTiff(gradPath), Object.fromEntries(gradTags));
  const gradPx = await read16(gradPath);
  check('file pixels equal the renderer pixels', hash16(gradPx.px) === grad.hash && gradPx.width === 8192, { width: gradPx.width });
  const distinct = [new Set(), new Set(), new Set()];
  const not257 = [0, 0, 0];
  gradPx.px.forEach((v, i) => {
    distinct[i % 3].add(v);
    if (v % 257 !== 0) not257[i % 3]++;
  });
  info(`distinct values per channel ${distinct.map((s) => s.size).join(' / ')}, not multiples of 257 ${not257.join(' / ')}`);
  check('> 2000 distinct values in every channel', distinct.every((s) => s.size > 2000), distinct.map((s) => s.size));
  check('values that are not multiples of 257 in every channel', not257.every((n) => n > 0), not257);
  check('sharp reads it as ushort', (await sharp(gradPath).metadata()).depth === 'ushort', null);

  // -------------------------------------------------------------------------
  console.log('verify-tiff (2. photo: TIFF vs PNG, ICC attach-only):');
  const pageHash16 = (colorSpace) =>
    S(async (cs) => {
      const r = await window.__debug.exportPixelsForVerify({ bits: 16, colorSpace: cs });
      let h = 0;
      for (let i = 0; i < r.data.length; i++) h = (Math.imul(h, 31) + r.data[i]) | 0;
      return { hash: h, width: r.width, height: r.height };
    }, colorSpace);
  let srgbTiff = '';
  for (const colorSpace of ['srgb', 'p3']) {
    const tif = join(out, `T1-${colorSpace}.tif`);
    const png = join(out, `T1-${colorSpace}.png`);
    const rt = await exportTo(tif, { colorSpace, metadata: 'none' });
    const rp = await exportTo(png, { colorSpace, metadata: 'none' });
    check(`${colorSpace}: both exports succeed`, rt.status === 'idle' && rp.status === 'idle', { rt, rp });
    if (colorSpace === 'srgb') srgbTiff = tif;
    check(`${colorSpace}: 16-bit deflate TIFF`, is16BitTiff(tif), Object.fromEntries(tiffTags(tif)));
    const t16 = await read16(tif);
    const p8 = await read8(png);
    let maxD = 0;
    let off1 = 0;
    for (let i = 0, n = t16.width * t16.height; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(Math.round(t16.px[i * 3 + c] / 257) - p8.px[i * p8.channels + c]);
        if (d > maxD) maxD = d;
        if (d === 1) off1++;
      }
    }
    info(`${colorSpace}: ${t16.width}×${t16.height}, max |round(v16/257) − png| = ${maxD}, samples off by 1: ${off1}`);
    check(`${colorSpace}: same size as the PNG`, t16.width === p8.width && t16.height === p8.height, [t16.width, t16.height, p8.width, p8.height]);
    check(`${colorSpace}: TIFF rounded to 8-bit within 1/255 of the PNG`, maxD <= 1, maxD);
    const ref = await pageHash16(colorSpace);
    check(`${colorSpace}: stored pixels equal renderToPixels16 exactly (ICC changed nothing)`, ref.hash === hash16(t16.px) && ref.width === t16.width, ref);
    const [mt, mp] = [await sharp(tif).metadata(), await sharp(png).metadata()];
    check(`${colorSpace}: the TIFF carries the same ICC profile as the PNG`, !!mt.icc && !!mp.icc && Buffer.compare(mt.icc, mp.icc) === 0, [mt.icc?.length, mp.icc?.length]);
    check(`${colorSpace}: metadata 'none' gives no XMP and no EXIF`, !mt.xmp && !mt.exif, [!!mt.xmp, !!mt.exif]);
  }
  try {
    const sips = execFileSync('sips', ['-g', 'all', srgbTiff], { encoding: 'utf8' });
    for (const l of sips.split('\n').slice(1)) if (l.trim()) info(`sips: ${l.trim()}`);
    check('sips: bitsPerSample 16, profile sRGB', /bitsPerSample: 16/.test(sips) && /profile: sRGB/.test(sips), sips);
    // 72 ppi like the JPEG output, not sharp's default 1 px/mm (25.4 ppi).
    check('sips: 72 ppi', /dpiWidth: 72\.0+\b/.test(sips) && /dpiHeight: 72\.0+\b/.test(sips), sips);
  } catch (err) {
    info(`sips not run: ${String(err).slice(0, 120)}`);
  }
  try {
    const ti = execFileSync('tiffinfo', [srgbTiff], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    for (const l of ti.split('\n')) if (l.trim()) info(`tiffinfo: ${l.trim()}`);
  } catch (err) {
    info(`tiffinfo not available (${String(err.code ?? err).slice(0, 40)})`);
  }

  // -------------------------------------------------------------------------
  console.log('verify-tiff (3. long edge):');
  {
    const tif = join(out, 'T1-1200.tif');
    const png = join(out, 'T1-1200.png');
    await exportTo(tif, { maxDim: 1200, metadata: 'none' });
    await exportTo(png, { maxDim: 1200, metadata: 'none' });
    const [mt, mp] = [await sharp(tif).metadata(), await sharp(png).metadata()];
    check('long edge 1200, same size as the PNG', Math.max(mt.width, mt.height) === 1200 && mt.width === mp.width && mt.height === mp.height, [mt.width, mt.height, mp.width, mp.height]);
    check('still 16-bit', is16BitTiff(tif), null);
  }

  // -------------------------------------------------------------------------
  console.log('verify-tiff (4. sharpen in 16-bit):');
  {
    const energy = {};
    for (const sharpen of ['none', 'low', 'standard', 'high']) {
      const tif = join(out, `T1-sh-${sharpen}.tif`);
      const r = await exportTo(tif, { maxDim: 2048, metadata: 'none', sharpen });
      check(`${sharpen}: export succeeds`, r.status === 'idle', r);
      energy[sharpen] = gradientEnergy(await read16(tif));
    }
    const ratio = (k) => energy[k] / energy.none;
    info(`luma gradient energy vs none: low ${ratio('low').toFixed(3)}, standard ${ratio('standard').toFixed(3)}, high ${ratio('high').toFixed(3)}`);
    check('low ≥ 1.05× none, and low < standard < high', ratio('low') >= 1.05 && energy.low < energy.standard && energy.standard < energy.high, energy);
    for (const colorSpace of ['srgb', 'p3']) {
      const W = 96;
      const H = 64;
      const values = [];
      for (let i = 0; i < W * H; i++) values.push(52000, 9000, 30000);
      const path = join(out, `flat-${colorSpace}.tif`);
      const res = await encodeVia({
        values,
        width: W,
        height: H,
        req: { outPath: path, quality: 90, maxDim: null, metadata: 'none', colorSpace, sharpen: 'high' },
      });
      const back = await read16(path);
      let maxD = 0;
      for (let i = 0; i < back.px.length; i++) maxD = Math.max(maxD, Math.abs(back.px[i] - values[i]));
      info(`${colorSpace}: uniform colour after 'high', max deviation ${maxD}/65535`);
      check(`${colorSpace}: uniform colour within 64/65535 after 'high'`, !res.error && maxD <= 64, { res, maxD });
    }
  }

  // -------------------------------------------------------------------------
  console.log('verify-tiff (5. metadata in XMP):');
  {
    const cap = await S(() => window.__debug.captureInfo());
    const xmpFor = async (metadata) => {
      const tif = join(out, `T1-meta-${metadata}.tif`);
      await exportTo(tif, { maxDim: 600, metadata });
      const m = await sharp(tif).metadata();
      return { xmp: m.xmp ? m.xmp.toString('utf8') : null, exif: !!m.exif };
    };
    const all = await xmpFor('all');
    const minimal = await xmpFor('minimal');
    const none = await xmpFor('none');
    info(`camera ${cap?.cameraMake} / ${cap?.cameraModel}`);
    check("'all': tiff:Make, tiff:Model, tiff:Software, exif:ISOSpeedRatings, exif:FNumber in XMP", !!all.xmp && all.xmp.includes(`<tiff:Model>${cap.cameraModel}</tiff:Model>`) && all.xmp.includes('<tiff:Make>') && all.xmp.includes('<tiff:Software>silverbox</tiff:Software>') && all.xmp.includes('<exif:ISOSpeedRatings>') && all.xmp.includes('<exif:FNumber>'), all.xmp);
    check("'minimal': model and exposure only (no Make, Software, dates, focal length)", !!minimal.xmp && minimal.xmp.includes('<tiff:Model>') && !/tiff:Make|tiff:Software|DateTime|FocalLength/.test(minimal.xmp), minimal.xmp);
    check("'none': no XMP", none.xmp === null, none.xmp);
    // Spec H: the reproduction info rides in the SAME packet as the camera
    // properties under 'all', and nowhere under 'minimal'/'none'.
    check("'all': one packet with the camera properties and silverbox:Reproduction", (all.xmp?.match(/<x:xmpmeta/g) ?? []).length === 1 && /<silverbox:Reproduction>\{&quot;appVersion&quot;/.test(all.xmp ?? ''), all.xmp);
    check("'minimal': no reproduction info", !(minimal.xmp ?? '').includes('silverbox:Reproduction'), minimal.xmp);
    check('no EXIF block under any policy', !all.exif && !minimal.exif && !none.exif, [all.exif, minimal.exif, none.exif]);
  }

  // -------------------------------------------------------------------------
  console.log('verify-tiff (6. injected failures leave nothing behind):');
  {
    const failDir = join(work, 'fail');
    mkdirSync(failDir);
    writeFileSync(join(failDir, 'old.tif'), 'old bytes');
    for (const stage of ['encoded', 'icc-attached']) {
      await app.evaluate((_e, s) => {
        process.env.SILVERBOX_TEST_EXPORT_FAULT = s;
      }, stage);
      const r1 = await exportTo(join(failDir, `T1-${stage}.tif`), { maxDim: 800, metadata: 'none' });
      const r2 = await exportTo(join(failDir, 'old.tif'), { maxDim: 800, metadata: 'none' });
      check(`after '${stage}': the single export reports failure`, r1.status === 'error' && /injected export failure/.test(r1.error ?? ''), r1);
      check(`after '${stage}': overwriting an existing file fails without touching it`, r2.status === 'error' && readFileSync(join(failDir, 'old.tif'), 'utf8') === 'old bytes', r2);
      check(`after '${stage}': no file and no temp file`, JSON.stringify(readdirSync(failDir)) === JSON.stringify(['old.tif']), readdirSync(failDir));
    }
    await app.evaluate(() => {
      process.env.SILVERBOX_TEST_EXPORT_FAULT = 'icc-attached';
    });
    await openAndWait(B1);
    await openAndWait(B2);
    await openAndWait(T1);
    await S((paths) => window.__debug.setFilmstripSelection(paths), [B1, B2]);
    const batch = await startBatch({ output: { kind: 'first' }, outDir: failDir, format: 'tiff', overrides: { maxDim: 800, metadata: 'none' } });
    const failed = batch.summary?.results?.filter((r) => r.status === 'failed').length;
    check('batch: every photo reported failed', batch.started && failed === 3, batch.summary?.results);
    check('batch: no file and no temp file', JSON.stringify(readdirSync(failDir)) === JSON.stringify(['old.tif']), readdirSync(failDir));
    await app.evaluate(() => {
      delete process.env.SILVERBOX_TEST_EXPORT_FAULT;
    });
  }

  // -------------------------------------------------------------------------
  console.log('verify-tiff (7. batch with settings.export.format = tiff):');
  {
    const batchDir = join(work, 'batch');
    mkdirSync(batchDir);
    writeFileSync(join(batchDir, 'B1.tif'), 'existing file — must survive');
    await S(() => window.__debug.updateSettings({ export: { ...window.__debug.settingsState().export, format: 'tiff' } }));
    check('settings.export.format is tiff', (await S(() => window.__debug.settingsState().export.format)) === 'tiff', null);
    await S((paths) => window.__debug.setFilmstripSelection(paths), [B1, B2]);
    const batch = await startBatch({ output: { kind: 'first' }, outDir: batchDir, overrides: { maxDim: 1000, metadata: 'minimal' } });
    const names = readdirSync(batchDir).sort();
    check('batch succeeded for all three photos', batch.started && batch.summary.succeeded === 3, batch.summary);
    check('.tif names, the existing B1.tif numbered around', JSON.stringify(names) === JSON.stringify(['B1-2.tif', 'B1.tif', 'B2.tif', 'T1.tif']), names);
    check('the existing file is unchanged', readFileSync(join(batchDir, 'B1.tif'), 'utf8') === 'existing file — must survive', null);
    check('every written file is a 16-bit TIFF, long edge 1000', ['B1-2.tif', 'B2.tif', 'T1.tif'].every((n) => is16BitTiff(join(batchDir, n))), null);
    const m = await sharp(join(batchDir, 'B2.tif')).metadata();
    check('long edge 1000, minimal XMP', Math.max(m.width, m.height) === 1000 && !!m.xmp && !m.xmp.toString().includes('tiff:Make'), [m.width, m.height]);
    check('no temp file left', tempFilesIn(batchDir).length === 0, tempFilesIn(batchDir));
    await S(() => window.__debug.updateSettings({ export: { ...window.__debug.settingsState().export, format: 'jpeg' } }));
  }

  // -------------------------------------------------------------------------
  console.log('verify-tiff (8. 33 MP photo: single export and a batch of three):');
  if (!existsSync(BIG_SRC)) {
    failures++;
    console.log(`  FAIL  33 MP fixture missing (set SILVERBOX_TEST_PORTRAIT_ARW)`);
  } else {
    const bigs = ['G1.ARW', 'G2.ARW', 'G3.ARW'].map((n) => photo(BIG_SRC, n));
    const bigDir = join(work, 'big');
    mkdirSync(bigDir);
    for (const p of bigs) await openAndWait(p);
    await openAndWait(bigs[0]);
    const single = await measured(() => exportTo(join(bigDir, 'single.tif'), { metadata: 'all' }));
    const sm = await sharp(join(bigDir, 'single.tif'), { limitInputPixels: false }).metadata();
    const mb = readFileSync(join(bigDir, 'single.tif')).length / 1e6;
    info(`single: ${sm.width}×${sm.height} (${((sm.width * sm.height) / 1e6).toFixed(1)} MP), ${mb.toFixed(1)} MB, ${(single.ms / 1000).toFixed(2)} s incl. decode, working set ${single.baseMB.toFixed(0)} → peak ${single.peakMB.toFixed(0)} MB`);
    check('single 33 MP export succeeds, full resolution, 16-bit', single.result.status === 'idle' && sm.width * sm.height > 30e6 && is16BitTiff(join(bigDir, 'single.tif')), { r: single.result, w: sm.width, h: sm.height });
    rmSync(join(bigDir, 'single.tif'));
    await S((paths) => window.__debug.setFilmstripSelection(paths), bigs.slice(1));
    const batch = await measured(() => startBatch({ output: { kind: 'first' }, outDir: bigDir, format: 'tiff', overrides: { metadata: 'all' } }));
    const names = readdirSync(bigDir).sort();
    info(`batch of 3: ${(batch.ms / 1000).toFixed(2)} s incl. opens and decodes, working set ${batch.baseMB.toFixed(0)} → peak ${batch.peakMB.toFixed(0)} MB`);
    check('batch of three 33 MP photos succeeds', batch.result.started && batch.result.summary.succeeded === 3, batch.result.summary);
    check('three full-resolution 16-bit TIFFs', JSON.stringify(names) === JSON.stringify(['G1.tif', 'G2.tif', 'G3.tif']) && names.every((n) => is16BitTiff(join(bigDir, n))), names);
    rmSync(bigDir, { recursive: true, force: true });
  }

  check('no page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
  app = null;
}

// ---------------------------------------------------------------------------
console.log('verify-tiff (9. CLI --format):');
{
  const ELECTRON_BIN = join(projectRoot, 'node_modules', '.bin', 'electron');
  const runCli = (args) =>
    spawnSync(ELECTRON_BIN, [projectRoot, '--render', ...args], { env: { ...process.env }, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024 });
  const cliDir = join(work, 'cli');
  mkdirSync(cliDir);
  const C1 = photo(ARW_SRC, 'C1.ARW');
  const rt = runCli(['--out', cliDir, '--format', 'tiff', '--max-dim', '800', '--json', C1]);
  check('--format tiff exits 0', rt.status === 0, { status: rt.status, stderr: rt.stderr?.slice(-400) });
  const line = (rt.stdout ?? '').split('\n').find((l) => l.startsWith('{'));
  const res = line ? JSON.parse(line) : null;
  check('--json reports the .tif path', res?.output === join(cliDir, 'C1.tif'), res);
  const tif = join(cliDir, 'C1.tif');
  if (existsSync(tif)) {
    const m = await sharp(tif).metadata();
    check('C1.tif: 16-bit deflate TIFF, long edge 800, sRGB profile, camera XMP', is16BitTiff(tif) && Math.max(m.width, m.height) === 800 && !!m.icc && !!m.xmp && m.xmp.toString().includes('<tiff:Model>'), [m.width, m.height, !!m.icc, !!m.xmp]);
  } else {
    check('C1.tif exists', false, readdirSync(cliDir));
  }
  const rp = runCli(['--out', cliDir, '--format', 'png', '--max-dim', '400', C1]);
  check('--format png writes C1.png (8-bit)', rp.status === 0 && existsSync(join(cliDir, 'C1.png')) && (await sharp(join(cliDir, 'C1.png')).metadata()).depth === 'uchar', { status: rp.status, stderr: rp.stderr?.slice(-300) });
  const rj = runCli(['--out', cliDir, '--max-dim', '400', C1]);
  check('no --format still writes C1.jpg', rj.status === 0 && existsSync(join(cliDir, 'C1.jpg')) && (await sharp(join(cliDir, 'C1.jpg')).metadata()).format === 'jpeg', { status: rj.status, stderr: rj.stderr?.slice(-300) });
  const rc = runCli(['--check', C1, '--format', 'tiff']);
  check('--format with --check is a usage error (exit 2)', rc.status === 2 && /--format is not valid with --check/.test(rc.stderr ?? ''), { status: rc.status, stderr: rc.stderr?.slice(-300) });
}

rmSync(work, { recursive: true, force: true });
if (failures > 0) {
  console.log(`verify-tiff: ${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('verify-tiff: all checks passed');
