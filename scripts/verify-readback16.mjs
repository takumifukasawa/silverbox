/**
 * 16-bit export readback verify (docs/spec/features-next-2.md §G 2–5,
 * GraphRenderer.renderToPixels16 via window.__debug.exportPixelsForVerify):
 *  1. A smooth 0..1 ramp rendered at 16 bits gives > 2000 distinct
 *     values per channel, some of them not multiples of 257 (not an
 *     expanded 8-bit result).
 *  2. For sRGB and Display P3, on a non-trivial graph (develop edits + crop
 *     with angle), the 16-bit result rounded to 8 bits matches the 8-bit
 *     renderToPixels export within 1/255 per channel, at the same size.
 *  3. A forced small band size (many bands, short last band) gives bytes
 *     identical to the default band size.
 *  4. Failures reject and free every temporary GPU texture/buffer: an
 *     injected fault mid-readback and a band cap smaller than one row.
 *  5. A full-resolution render of a 33 MP photo succeeds (its rgba16float
 *     frame is ~97.6% of WebGPU's default 256 MiB maxBufferSize, so it is
 *     read back in several 64 MiB bands); time and peak process memory are
 *     printed.
 *
 * All pixel comparisons run inside the page (the arrays never cross to
 * Node); only summaries come back.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, lookPathFor } from './lib/testProject.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
// 33 MP photo for check 5 — the same portrait fixture verify-view /
// verify-preview use (7168×5120). Decoded through the hook's `path` (never
// opened), so no sidecar is ever written next to it.
const BIG_ARW_PATH = resolve(projectRoot, process.env.SILVERBOX_TEST_PORTRAIT_ARW ?? 'test-assets/italy/DSC06787.ARW');
ensureTestProjectEnv();
const SIDECAR = lookPathFor(ARW_PATH);
/** Long edge of the 8-vs-16 comparison renders (full res is covered by check 5). */
const COMPARE_LONG_EDGE = 2048;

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

if (existsSync(SIDECAR)) unlinkSync(SIDECAR);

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
  await page.waitForFunction(() => window.__debug.histogramState() !== null, null, { timeout: 30_000 });

  // ---------------------------------------------------------------------
  console.log('verify-readback16 (1. smooth gradient keeps 16-bit precision):');
  const gradient = await page.evaluate(async () => {
    // even steps in the ENCODED domain (linear = sRGB decode of the ramp), so
    // the input's own half-float quantization doesn't bunch the bright end
    const decode = (t) => (t <= 0.04045 ? t / 12.92 : ((t + 0.055) / 1.055) ** 2.4);
    const width = 8192;
    const height = 4;
    const data = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = decode(x / (width - 1));
        const i = (y * width + x) * 4;
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
        data[i + 3] = 1;
      }
    }
    const r = await window.__debug.exportPixelsForVerify({ bits: 16, colorSpace: 'srgb', image: { data, width, height } });
    const distinct = [new Set(), new Set(), new Set()];
    const not257 = [0, 0, 0];
    let min = 65535;
    let max = 0;
    for (let i = 0; i < r.data.length; i++) {
      const v = r.data[i];
      distinct[i % 3].add(v);
      if (v % 257 !== 0) not257[i % 3]++;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return {
      isU16: r.data instanceof Uint16Array,
      length: r.data.length,
      width: r.width,
      height: r.height,
      distinct: distinct.map((s) => s.size),
      not257,
      min,
      max,
    };
  });
  check(
    'result is a packed RGB Uint16Array of width×height×3',
    gradient.isU16 && gradient.length === gradient.width * gradient.height * 3 && gradient.width === 8192,
    gradient
  );
  console.log(`  info  distinct values per channel ${gradient.distinct.join(' / ')}, not multiples of 257 ${gradient.not257.join(' / ')}`);
  check('> 2000 distinct values in every channel', gradient.distinct.every((n) => n > 2000), gradient.distinct);
  check('some values are not multiples of 257 in every channel', gradient.not257.every((n) => n > 0), gradient.not257);
  check('the ramp spans most of 0..65535', gradient.min < 2000 && gradient.max > 60000, gradient);

  // ---------------------------------------------------------------------
  // Non-trivial graph: develop edits + crop with angle.
  await page.evaluate(() => {
    window.__debug.updateNodeParam('dev', 'basic.ev', 0.4);
    window.__debug.updateNodeParam('dev', 'basic.contrast', 30);
    window.__debug.updateNodeParam('dev', 'basic.saturation', 40);
    window.__debug.setGeometry({ crop: { x: 0.1, y: 0.08, w: 0.8, h: 0.85 }, angle: 7 });
  });

  const compare = (colorSpace) =>
    page.evaluate(
      async ({ colorSpace, longEdge }) => {
        const r8 = await window.__debug.exportPixelsForVerify({ bits: 8, colorSpace, longEdge });
        const r16 = await window.__debug.exportPixelsForVerify({ bits: 16, colorSpace, longEdge });
        const n = r8.width * r8.height;
        let maxDiff = 0;
        let over1 = 0;
        let not257 = 0;
        let sum = 0;
        if (r16.width === r8.width && r16.height === r8.height) {
          for (let i = 0; i < n; i++) {
            for (let c = 0; c < 3; c++) {
              const v16 = r16.data[i * 3 + c];
              const d = Math.abs(Math.round(v16 / 257) - r8.data[i * 4 + c]);
              if (d > maxDiff) maxDiff = d;
              if (d > 1) over1++;
              if (v16 % 257 !== 0) not257++;
              sum += v16;
            }
          }
        }
        // keep the 16-bit result for the band-size check below
        window.__readback16Ref = { colorSpace, data: r16.data };
        return {
          w8: r8.width,
          h8: r8.height,
          w16: r16.width,
          h16: r16.height,
          maxDiff,
          over1,
          not257,
          mean: sum / (n * 3) / 65535,
        };
      },
      { colorSpace, longEdge: COMPARE_LONG_EDGE }
    );

  const means = {};
  for (const cs of ['srgb', 'p3']) {
    console.log(`verify-readback16 (2. ${cs}: 16-bit rounded to 8-bit matches renderToPixels):`);
    const r = await compare(cs);
    means[cs] = r.mean;
    console.log(`  info  ${r.w16}x${r.h16}, max |round(v16/257) - v8| = ${r.maxDiff}, values not multiples of 257: ${r.not257}`);
    check(`${cs}: same size as the 8-bit export (crop applied)`, r.w16 === r.w8 && r.h16 === r.h8 && r.w8 > 0, r);
    check(`${cs}: every channel within 1/255 of the 8-bit export`, r.maxDiff <= 1 && r.over1 === 0, r);
    check(`${cs}: result is not an expanded 8-bit image`, r.not257 > 0, r);
    check(`${cs}: sane mean`, r.mean > 0.02 && r.mean < 0.98, r);
  }
  check('sRGB and P3 16-bit results differ', Math.abs(means.srgb - means.p3) > 1e-4, means);

  // ---------------------------------------------------------------------
  console.log('verify-readback16 (3. forced small bands give identical bytes):');
  const bands = await page.evaluate(async (longEdge) => {
    const ref = window.__readback16Ref;
    const r = await window.__debug.exportPixelsForVerify({
      bits: 16,
      colorSpace: ref.colorSpace,
      longEdge,
      maxBandBytes: 100_000,
    });
    const bytesPerRow = Math.ceil((r.width * 8) / 256) * 256;
    const rowsPerBand = Math.floor(100_000 / bytesPerRow);
    let diff = 0;
    if (r.data.length === ref.data.length) {
      for (let i = 0; i < r.data.length; i++) if (r.data[i] !== ref.data[i]) diff++;
    } else diff = -1;
    delete window.__readback16Ref;
    return {
      bytesPerRow,
      rowsPerBand,
      bandCount: Math.ceil(r.height / rowsPerBand),
      lastBandRows: r.height % rowsPerBand,
      diff,
    };
  }, COMPARE_LONG_EDGE);
  check('forced band size yields many bands', bands.bandCount > 10 && bands.rowsPerBand >= 1, bands);
  check('bytes identical to the default band size', bands.diff === 0, bands);

  // ---------------------------------------------------------------------
  console.log('verify-readback16 (4. failures reject and free every temporary):');
  const stats = () => page.evaluate(() => window.__debug.rendererStats());
  // let the preview settle so its own allocations don't move the counters
  await page.waitForTimeout(1500);
  const before = await stats();
  const fault = await page.evaluate(async (longEdge) => {
    try {
      await window.__debug.exportPixelsForVerify({
        bits: 16,
        colorSpace: 'srgb',
        longEdge,
        maxBandBytes: 100_000,
        faultAtBand: 3,
      });
      return { rejected: false };
    } catch (e) {
      return { rejected: true, message: String(e?.message ?? e) };
    }
  }, COMPARE_LONG_EDGE);
  const afterFault = await stats();
  check('an injected fault mid-readback rejects', fault.rejected && /injected fault/.test(fault.message), fault);
  check(
    'no texture or buffer survives the fault',
    afterFault.liveTextures === before.liveTextures &&
      afterFault.liveBuffers === before.liveBuffers &&
      afterFault.texturesCreated > before.texturesCreated,
    { before, afterFault }
  );
  const tooSmall = await page.evaluate(async (longEdge) => {
    try {
      await window.__debug.exportPixelsForVerify({ bits: 16, colorSpace: 'srgb', longEdge, maxBandBytes: 1000 });
      return { rejected: false };
    } catch (e) {
      return { rejected: true, message: String(e?.message ?? e) };
    }
  }, COMPARE_LONG_EDGE);
  const afterSmall = await stats();
  check('a band cap below one row rejects', tooSmall.rejected && /exceeds/.test(tooSmall.message), tooSmall);
  check(
    'nothing leaks on that rejection either',
    afterSmall.liveTextures === before.liveTextures && afterSmall.liveBuffers === before.liveBuffers,
    { before, afterSmall }
  );

  // ---------------------------------------------------------------------
  console.log('verify-readback16 (5. full-resolution render of a 33 MP photo):');
  await page.evaluate(() => window.__debug.setGeometry({ crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0 }));
  const memNow = () =>
    app.evaluate(({ app }) => {
      const m = app.getAppMetrics();
      const byType = {};
      let total = 0;
      for (const p of m) {
        const kb = p.memory.workingSetSize;
        total += kb;
        byType[p.type] = (byType[p.type] ?? 0) + kb;
      }
      return { totalMB: total / 1024, byTypeMB: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, v / 1024])) };
    });
  const runFull = async (bits) => {
    const baseline = await memNow();
    let peak = baseline;
    let polling = true;
    const poller = (async () => {
      while (polling) {
        const m = await memNow().catch(() => null);
        if (m && m.totalMB > peak.totalMB) peak = m;
        await new Promise((r) => setTimeout(r, 200));
      }
    })();
    const result = await page.evaluate(async ({ bits, path }) => {
      const t0 = performance.now();
      const r = await window.__debug.exportPixelsForVerify({ bits, colorSpace: 'srgb', path });
      const ms = performance.now() - t0;
      let sum = 0;
      const ch = bits === 16 ? 3 : 4;
      const step = 997; // sparse mean, enough for a sanity check
      let count = 0;
      for (let i = 0; i < r.width * r.height; i += step) {
        sum += r.data[i * ch] + r.data[i * ch + 1] + r.data[i * ch + 2];
        count += 3;
      }
      return { width: r.width, height: r.height, ms, mean: sum / count / (bits === 16 ? 65535 : 255) };
    }, { bits, path: BIG_ARW_PATH });
    polling = false;
    await poller;
    return { ...result, baselineMB: baseline.totalMB, peakMB: peak.totalMB, peakByTypeMB: peak.byTypeMB };
  };
  const full16 = await runFull(16);
  const full8 = await runFull(8);
  const fmt = (r) =>
    `${r.width}x${r.height} (${((r.width * r.height) / 1e6).toFixed(1)} MP) in ${(r.ms / 1000).toFixed(2)} s, ` +
    `process memory ${r.baselineMB.toFixed(0)} MB -> peak ${r.peakMB.toFixed(0)} MB ` +
    `(${Object.entries(r.peakByTypeMB)
      .map(([k, v]) => `${k} ${v.toFixed(0)}`)
      .join(', ')})`;
  console.log(`  info  16-bit: ${fmt(full16)}`);
  console.log(`  info   8-bit: ${fmt(full8)}`);
  // Sony's "33 MP" sensor decodes to 7008×4672 = 32.7 MP (spec §G 4's 97.6%)
  check('full-resolution 16-bit render is a 33 MP frame', full16.width * full16.height >= 32.5e6, full16);
  check(
    'its rgba16float frame needs more than one 64 MiB band',
    full16.width * full16.height * 8 > 3 * 64 * 1024 * 1024,
    full16
  );
  check('same size as the full-resolution 8-bit render', full16.width === full8.width && full16.height === full8.height, {
    full16,
    full8,
  });
  check('full-resolution means agree within 1/255', Math.abs(full16.mean - full8.mean) < 1 / 255, { full16, full8 });

  check('no uncaught page errors', pageErrors.length === 0, pageErrors);
} finally {
  await app.close();
  if (existsSync(SIDECAR)) unlinkSync(SIDECAR);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
