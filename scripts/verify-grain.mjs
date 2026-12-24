/**
 * Film-like grain verify (docs/spec/features-next.md §C): value-noise grain,
 * two octaves mixed by `grainRoughness`, midtone-weighted.
 *
 * Runs on the test JPEG (no seeded default look, no lens profile) so the
 * whole chain is input → Develop (fx-pixel only) → exit encode, which lets
 * this script rebuild the CPU side per pixel in plain Node: the engine's
 * own compileDevelop/WORK_TO_SRGB/srgb helpers are bundled from TS source
 * via esbuild (verify-acrlook.mjs's idiom) and run over the decoded linear
 * pixels the GPU renders from (`__debug.imageForVerify`).
 *
 * Checks:
 *  1. alignment: with grain 0 the GPU crop matches the Node-side CPU chain
 *     per pixel (proves the per-pixel comparisons below compare like with
 *     like).
 *  2. (C4) grain 0 is a pass-through whatever grainRoughness is: changing
 *     roughness at grain 0 leaves the GPU crop and mean bit-identical.
 *  3. (C6) GPU vs CPU at grain 60 × roughness 0/50/100: mean within 1/255
 *     (cpuReferenceMean) and every crop pixel within 2/255.
 *  4. energy rises with the amount (grain field RMS, 30 < 60 < 90).
 *  5. (C3) strength: mid-gray, roughness 50 — RMS within ±20% of the
 *     start_commit formula (both computed by the CPU mirror, which check 3
 *     ties to the GPU).
 *  6. band-limited: the GPU grain field's 1-px gradient energy ÷ variance is
 *     lower than the start_commit formula's on the same pixels.
 *  7. roughness changes the octave mix: that ratio rises 0 → 50 → 100.
 *  8. (C7) grainRoughness survives save/reopen; a sidecar without it reads
 *     as 50.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, lookPathFor } from './lib/testProject.mjs';
import { setNumber } from './lib/ui.mjs';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const JPG_PATH = process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG';
ensureTestProjectEnv();
const SIDECAR = lookPathFor(JPG_PATH);
const MEAN_TOLERANCE = 1 / 255;
const PIXEL_TOLERANCE = 2 / 255;
const CROP = 192;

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

const meansMatch = (a, b, tol) =>
  a && b && Math.abs(a.r - b.r) < tol && Math.abs(a.g - b.g) < tol && Math.abs(a.b - b.b) < tol;

// --- the engine's CPU side, bundled from TS source ----------------------------
const bundleDir = mkdtempSync(join(tmpdir(), 'silverbox-grain-bundle-'));
let engine;
try {
  const result = await build({
    stdin: {
      contents: [
        "export { compileDevelop, defaultDevelopParams } from './src/renderer/engine/graph/developNode';",
        "export { WORK_TO_SRGB } from './src/renderer/engine/color/workingSpace';",
        "export { srgbEncode, srgbDecode } from './src/renderer/engine/color/srgb';",
      ].join('\n'),
      resolveDir: projectRoot,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
  });
  const outPath = join(bundleDir, 'engine.bundle.mjs');
  writeFileSync(outPath, result.outputFiles[0].text, 'utf8');
  engine = await import(pathToFileURL(outPath).href);
} finally {
  rmSync(bundleDir, { recursive: true, force: true });
}
const { compileDevelop, defaultDevelopParams, WORK_TO_SRGB, srgbEncode, srgbDecode } = engine;

/** Linear working RGB → exit-encoded sRGB [0..1] (CanvasView's cpuReferenceMean exit, per pixel). */
const exitEncode = (px) =>
  WORK_TO_SRGB.map((row) => srgbEncode(row[0] * px[0] + row[1] * px[1] + row[2] * px[2]));

/**
 * The start_commit (4541d34) grain stage, verbatim, applied to an encoded
 * pixel — the reference the new grain is measured against (checks 5/6).
 */
function pcgHashRef(v) {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const t = ((s >>> ((s >>> 28) + 4)) ^ s) >>> 0;
  const w = Math.imul(t, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}
function oldGrainNoise(x, y, grain, grainSize) {
  const h = pcgHashRef((Math.floor(x / grainSize) + pcgHashRef(Math.floor(y / grainSize))) >>> 0);
  return (h / 4294967295 - 0.5) * 2 * (grain / 100) * 0.25;
}

/** Luma field (encoded output, 0..1) of an RGBA byte crop. */
const lumaOfBytes = (bytes) => {
  const out = new Float64Array(bytes.length / 4);
  for (let i = 0; i < out.length; i++) {
    out[i] = (0.2126 * bytes[i * 4] + 0.7152 * bytes[i * 4 + 1] + 0.0722 * bytes[i * 4 + 2]) / 255;
  }
  return out;
};
const sub = (a, b) => a.map((v, i) => v - b[i]);
const rms = (f) => {
  let mean = 0;
  for (const v of f) mean += v;
  mean /= f.length;
  let s = 0;
  for (const v of f) s += (v - mean) ** 2;
  return Math.sqrt(s / f.length);
};
/** 1-px gradient energy ÷ variance over a w×w field — high for speckle, low for band-limited grain. */
const gradientToVariance = (f, w) => {
  let g = 0;
  let n = 0;
  for (let y = 0; y < w - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const v = f[y * w + x];
      g += (f[y * w + x + 1] - v) ** 2 + (f[(y + 1) * w + x] - v) ** 2;
      n++;
    }
  }
  return g / n / rms(f) ** 2;
};

if (existsSync(SIDECAR)) unlinkSync(SIDECAR);

const app = await electron.launch({ args: [projectRoot] });
try {
  const page = await app.firstWindow();
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  // fire-and-forget so no evaluate stays in flight across the decode (see ms2)
  const openImage = async () => {
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, JPG_PATH);
    await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });
  };
  await openImage();
  await page.waitForFunction(() => window.__debug.histogramState() !== null, null, { timeout: 30_000 });

  const gpuMean = () => page.evaluate(() => window.__debug.readbackMean());
  const cpuMean = () => page.evaluate(() => window.__debug.cpuReferenceMean());
  const setDev = (path, value) =>
    page.evaluate(([p, v]) => window.__debug.updateNodeParam('dev', p, v), [path, value]);
  const devParams = () =>
    page.evaluate(() => window.__debug.graphState().nodes.find((n) => n.id === 'dev')?.develop);

  const size = await page.evaluate(() => window.__debug.outputSize());
  const src = await page.evaluate(([c]) => {
    const im = window.__debug.imageForVerify();
    const x0 = Math.floor((im.width - c) / 2);
    const y0 = Math.floor((im.height - c) / 2);
    const px = [];
    for (let y = y0; y < y0 + c; y++) {
      for (let x = x0; x < x0 + c; x++) {
        const i = (y * im.width + x) * 4;
        px.push(im.data[i], im.data[i + 1], im.data[i + 2]);
      }
    }
    return { width: im.width, height: im.height, x0, y0, px };
  }, [CROP]);
  check('output renders at the decoded size (no geometry between input and output)', size.width === src.width && size.height === src.height, {
    size,
    decoded: { width: src.width, height: src.height },
  });

  const gpuCrop = async () => {
    await gpuMean(); // settles the current render before the crop readback
    const px = await page.evaluate(([x0, y0, c]) => window.__debug.encodedCropForVerify(x0, y0, c, c), [src.x0, src.y0, CROP]);
    return Uint8Array.from(px);
  };
  /** Node-side CPU chain over the crop: Develop mirror (render-target coords) → exit encode, as bytes. */
  const cpuCrop = (develop, grainOverride) => {
    const { cpu } = compileDevelop(develop, [1, 1, 1], 1);
    const out = new Float64Array(CROP * CROP * 4);
    for (let j = 0; j < CROP; j++) {
      for (let i = 0; i < CROP; i++) {
        const k = j * CROP + i;
        const lin = [src.px[k * 3], src.px[k * 3 + 1], src.px[k * 3 + 2]];
        const x = src.x0 + i;
        const y = src.y0 + j;
        let dev = cpu(lin, x, y, src.width, src.height);
        if (grainOverride) {
          const g = oldGrainNoise(x, y, grainOverride.grain, grainOverride.grainSize);
          dev = dev.map((v) => srgbDecode(Math.min(Math.max(srgbEncode(Math.min(Math.max(v, 0), 1)) + g, 0), 1)));
        }
        const e = exitEncode(dev);
        out[k * 4] = e[0] * 255;
        out[k * 4 + 1] = e[1] * 255;
        out[k * 4 + 2] = e[2] * 255;
        out[k * 4 + 3] = 255;
      }
    }
    return out;
  };
  const maxDiff = (gpu, cpu) => {
    let m = 0;
    for (let k = 0; k < CROP * CROP; k++) {
      for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(gpu[k * 4 + c] - cpu[k * 4 + c]) / 255);
    }
    return m;
  };

  console.log('verify-grain (alignment: grain 0, GPU crop vs the CPU chain):');
  const baseDev = await devParams();
  check('test JPEG opens with an untouched Develop (no profile, grain 0)', baseDev.profile.amount === 0 && baseDev.effects.grain === 0, {
    profile: baseDev.profile,
    effects: baseDev.effects,
  });
  const baseGpu = await gpuCrop();
  const baseMean = await gpuMean();
  const alignDiff = maxDiff(baseGpu, cpuCrop(baseDev));
  check(`baseline crop: GPU matches the CPU chain per pixel (max diff ${(alignDiff * 255).toFixed(2)}/255 ≤ 1/255)`, alignDiff <= 1 / 255 + 1e-9, alignDiff * 255);

  console.log('verify-grain (C4: grain 0 is a pass-through whatever grainRoughness is):');
  await setDev('effects.grainRoughness', 10);
  const roughOnlyGpu = await gpuCrop();
  const roughOnlyMean = await gpuMean();
  check('grain 0 + roughness 10: crop bit-identical to the baseline', roughOnlyGpu.every((v, i) => v === baseGpu[i]), null);
  check('grain 0 + roughness 10: mean bit-identical to the baseline', meansMatch(roughOnlyMean, baseMean, 1e-12), {
    baseMean,
    roughOnlyMean,
  });

  console.log('verify-grain (C6: GPU vs CPU, mean and per pixel):');
  const fields = {};
  for (const rough of [0, 50, 100]) {
    await setDev('effects.grainRoughness', rough);
    await setDev('effects.grain', 60);
    const gpu = await gpuCrop();
    const mean = await gpuMean();
    const cpuRefMean = await cpuMean();
    check(`grain 60 / roughness ${rough}: GPU mean matches the CPU reference (within 1/255)`, meansMatch(mean, cpuRefMean, MEAN_TOLERANCE), {
      mean,
      cpuRefMean,
    });
    const d = maxDiff(gpu, cpuCrop(await devParams()));
    check(`grain 60 / roughness ${rough}: every crop pixel within 2/255 of the CPU mirror (max ${(d * 255).toFixed(2)}/255)`, d <= PIXEL_TOLERANCE + 1e-9, d * 255);
    fields[rough] = sub(lumaOfBytes(gpu), lumaOfBytes(baseGpu));
  }

  console.log('verify-grain (energy rises with the amount):');
  await setDev('effects.grainRoughness', 50);
  const energy = [];
  for (const g of [30, 60, 90]) {
    await setDev('effects.grain', g);
    energy.push(rms(sub(lumaOfBytes(await gpuCrop()), lumaOfBytes(baseGpu))));
  }
  check(`grain field RMS rises 30 → 60 → 90 (${energy.map((e) => e.toFixed(4)).join(' → ')})`, energy[0] < energy[1] && energy[1] < energy[2], energy);

  console.log('verify-grain (C3: strength vs the start_commit formula, mid-gray, roughness 50):');
  {
    const N = 256;
    const level = 0.5;
    const lin = srgbDecode(level);
    const p = defaultDevelopParams();
    p.effects = { ...p.effects, grain: 50, grainRoughness: 50 };
    const { cpu } = compileDevelop(p, [1, 1, 1], 1);
    const newField = new Float64Array(N * N);
    const oldField = new Float64Array(N * N);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        newField[y * N + x] = srgbEncode(cpu([lin, lin, lin], x, y, N, N)[1]) - level;
        oldField[y * N + x] = oldGrainNoise(x, y, 50, p.effects.grainSize);
      }
    }
    const ratio = rms(newField) / rms(oldField);
    check(`mid-gray grain 50 RMS within ±20% of the old formula (old ${rms(oldField).toFixed(5)}, new ${rms(newField).toFixed(5)}, ratio ${ratio.toFixed(3)})`, ratio > 0.8 && ratio < 1.2, ratio);
  }

  console.log('verify-grain (band-limited, and roughness changes the octave mix):');
  {
    const dev = await devParams();
    const oldCpu = cpuCrop({ ...dev, effects: { ...dev.effects, grain: 0 } }, { grain: 60, grainSize: dev.effects.grainSize });
    const oldField = sub(lumaOfBytes(Uint8Array.from(oldCpu, (v) => Math.round(v))), lumaOfBytes(baseGpu));
    const oldRatio = gradientToVariance(oldField, CROP);
    const ratios = [0, 50, 100].map((r) => gradientToVariance(fields[r], CROP));
    check(
      `1-px gradient energy ÷ variance below the old speckle's at every roughness (old ${oldRatio.toFixed(3)}; new ${ratios.map((r) => r.toFixed(3)).join(' / ')})`,
      ratios.every((r) => r < oldRatio),
      { oldRatio, ratios }
    );
    check(
      'roughness 0 → 50 → 100 raises that ratio by >10% each step (fine octave takes over)',
      ratios[1] > ratios[0] * 1.1 && ratios[2] > ratios[1] * 1.1,
      ratios
    );
  }

  console.log('verify-grain (C7: grainRoughness survives the sidecar):');
  await setDev('effects.grain', 35);
  // through the Inspector's row, as a user would (spec C1)
  await page.evaluate(() => window.__debug.selectNode('dev'));
  await setNumber(page.locator('.param-row', { has: page.locator('.param-label', { hasText: /^Roughness$/ }) }), 20);
  const edited = await gpuMean();
  await page.keyboard.press('Meta+s');
  await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
  const savedRoughness = /"grainRoughness"\s*:\s*(-?[\d.]+)/.exec(readFileSync(SIDECAR, 'utf8'))?.[1];
  check('saved sidecar stores effects.grainRoughness', savedRoughness === '20', savedRoughness);
  await openImage();
  const restored = (await devParams()).effects;
  check('reopen restores grain 35 / roughness 20', restored.grain === 35 && restored.grainRoughness === 20, restored);
  check('restored grain renders like before the save', meansMatch(await gpuMean(), edited, 1e-6), { edited });

  // a pre-F1 sidecar (no grainRoughness key anywhere) reads as 50
  const stripRoughness = (v) => {
    if (Array.isArray(v)) v.forEach(stripRoughness);
    else if (v && typeof v === 'object') {
      delete v.grainRoughness;
      Object.values(v).forEach(stripRoughness);
    }
  };
  const legacy = JSON.parse(readFileSync(SIDECAR, 'utf8'));
  stripRoughness(legacy);
  writeFileSync(SIDECAR, JSON.stringify(legacy, null, 2));
  await openImage();
  const legacyEffects = (await devParams()).effects;
  check('a sidecar without grainRoughness reads as 50 (grain kept)', legacyEffects.grainRoughness === 50 && legacyEffects.grain === 35, legacyEffects);
} finally {
  await app.close();
  if (existsSync(SIDECAR)) unlinkSync(SIDECAR);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
