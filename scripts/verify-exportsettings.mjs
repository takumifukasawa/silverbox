/**
 * settings.json + sidecar autosave + export metadata/color-space/presets
 * verify:
 *  1. settings.json is created with defaults on first run; an unknown extra
 *     field survives a settingsUpdate round-trip (DESIGN.md §9).
 *  2. Sidecar autosave: an edit (no ⌘S) writes the sidecar ~1s later and
 *     clears graphDirty; turning autosaveSidecar off stops it.
 *  3. Metadata policy: 'all' carries EXIF, 'none' carries none; both carry
 *     an ICC profile regardless (color-space correctness, not metadata).
 *  4. Color space: sRGB vs Display P3 exports differ in ICC profile and
 *     pixel bytes, with a sane (not garbage) P3 mean. The ICC profile is
 *     attached, never applied (S0, docs/decisions/0007): a P3 PNG's stored
 *     pixels equal the renderer's P3 encode, which this script recomputes
 *     independently from the sRGB PNG's in-gamut pixels.
 *  3b. Reproduction info (docs/spec/features-next-2.md H, docs/sidecar-spec.md
 *     §11): the 'all' JPEG's XMP carries {appVersion,lookHash,
 *     baselineExposureEV,outputId}; lookHash equals an independent recomputation
 *     from the app-saved look file with node:crypto alone (the documented
 *     procedure); 'none' carries none; both outputs of an "All outputs"
 *     export (virtual copies) carry the same hash and their own outputId.
 *  5. Export presets: saving one via the UI persists to settings.json;
 *     re-selecting it restores the toolbar controls.
 *  7c. Output sharpening (docs/spec/features-next-2.md F): 'none' and an
 *     absent value write the same bytes; 'high' raises the luma gradient
 *     energy; an output's own `sharpen` override beats the dialog value in
 *     both directions; settings.export.sharpen and an unknown override key
 *     survive their round trips.
 *  10. The dialog shows what each output really uses (docs/spec/features-next.md
 *     B): the rows edit the defaults, an override shows its effective value
 *     and a button that removes it (one undo entry, every other key kept),
 *     "All outputs" lists the values per output, and the files the Export
 *     button writes match them. Sharpen as a default, a preset value and an
 *     Inspector override; warnings of a single export shown in full. An
 *     undo that removes the chosen output leaves a target that exports;
 *     while an export runs, Esc, undo and save do nothing.
 *  11. The dialog starts from the values of the last export, also after a
 *     restart; values changed without exporting (closed, save dialog
 *     cancelled, LUT export) are not kept. An output's overrides are not
 *     stored as defaults, and keys this build does not know stay.
 *
 * Isolation: points Electron's userData dir at a fresh temp directory via
 * SILVERBOX_USER_DATA (see testUserData handling in src/main/index.ts;
 * confirmed via app.evaluate(app.getPath('userData')) to actually take
 * effect), so this run never touches the real installed settings.json. If
 * the runner already assigned SILVERBOX_USER_DATA (parallel suite run), that
 * directory is reused and left for the runner to clean up; standalone runs
 * create and clean up their own.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { ensureTestProjectEnv, lookPathFor } from './lib/testProject.mjs';
import { chooseSegment, isChecked, readNumber, readNumberText, readSegment, setChecked, setNumber } from './lib/ui.mjs';
import sharp from 'sharp';

// never steal focus while the suite runs (see testMode in src/main/index.ts)
process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const ARW_PATH = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
ensureTestProjectEnv();
const SIDECAR = lookPathFor(ARW_PATH);
const OUT_ALL = join(projectRoot, 'test-artifacts', 'exportsettings-metadata-all.jpg');
const OUT_NONE = join(projectRoot, 'test-artifacts', 'exportsettings-metadata-none.jpg');
const OUT_SRGB = join(projectRoot, 'test-artifacts', 'exportsettings-srgb.jpg');
const OUT_P3 = join(projectRoot, 'test-artifacts', 'exportsettings-p3.jpg');
const OUT_SRGB_PNG = join(projectRoot, 'test-artifacts', 'exportsettings-srgb.png');
const OUT_P3_PNG = join(projectRoot, 'test-artifacts', 'exportsettings-p3.png');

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

/** The reproduction JSON (spec H) out of a file's XMP buffer, or null. */
function reproductionOf(xmp) {
  const m = /<silverbox:Reproduction>([^<]*)<\/silverbox:Reproduction>/.exec(xmp?.toString('utf8') ?? '');
  if (!m) return null;
  return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
}

// --- S0 expectation helpers (independent of the app's color code) ---------
const SRGB_PRIMARIES = [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]];
const P3_PRIMARIES = [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]];
const D65 = [0.3127, 0.329];
const inv3 = (m) => {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
};
const mul3 = (m, n) => m.map((row) => [0, 1, 2].map((j) => row[0] * n[0][j] + row[1] * n[1][j] + row[2] * n[2][j]));
/** RGB → XYZ from xy primaries and the white point (white maps to Y = 1). */
const rgbToXyz = (prim) => {
  const P = [0, 1, 2].map((r) => prim.map(([x, y]) => [x / y, 1, (1 - x - y) / y][r]));
  const w = [D65[0] / D65[1], 1, (1 - D65[0] - D65[1]) / D65[1]];
  const Pi = inv3(P);
  const S = Pi.map((row) => row[0] * w[0] + row[1] * w[1] + row[2] * w[2]);
  return P.map((row) => row.map((v, j) => v * S[j]));
};
const SRGB_TO_P3 = mul3(inv3(rgbToXyz(P3_PRIMARIES)), rgbToXyz(SRGB_PRIMARIES));
const eotf = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const oetf = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const EOTF_LUT = Float64Array.from({ length: 256 }, (_, i) => eotf(i / 255));
/**
 * Compare a P3 file's stored pixels with oetf(SRGB_TO_P3 * eotf(sRGB file))
 * over the pixels whose sRGB value is clipped on no channel (in sRGB gamut).
 */
function expectedP3Stats(srgb, p3) {
  const { width, height, channels } = srgb.info;
  if (width !== p3.info.width || height !== p3.info.height || channels !== p3.info.channels) {
    return { error: 'size mismatch', srgb: srgb.info, p3: p3.info };
  }
  let compared = 0;
  let exact = 0;
  let maxDiff = 0;
  const M = SRGB_TO_P3;
  for (let i = 0; i < width * height * channels; i += channels) {
    const r8 = srgb.data[i];
    const g8 = srgb.data[i + 1];
    const b8 = srgb.data[i + 2];
    if (r8 === 0 || r8 === 255 || g8 === 0 || g8 === 255 || b8 === 0 || b8 === 255) continue;
    const r = EOTF_LUT[r8];
    const g = EOTF_LUT[g8];
    const b = EOTF_LUT[b8];
    let d = 0;
    for (let c = 0; c < 3; c++) {
      const lin = Math.min(1, Math.max(0, M[c][0] * r + M[c][1] * g + M[c][2] * b));
      d = Math.max(d, Math.abs(Math.round(oetf(lin) * 255) - p3.data[i + c]));
    }
    compared++;
    if (d === 0) exact++;
    if (d > maxDiff) maxDiff = d;
  }
  return { compared, maxDiff, exactFraction: compared ? exact / compared : 0 };
}

for (const p of [OUT_ALL, OUT_NONE, OUT_SRGB, OUT_P3, OUT_SRGB_PNG, OUT_P3_PNG]) if (existsSync(p)) unlinkSync(p);
mkdirSync(join(projectRoot, 'test-artifacts'), { recursive: true });
if (existsSync(SIDECAR)) unlinkSync(SIDECAR);

// reuse the runner's assignment when present (parallel run); otherwise mint
// our own, standalone-run temp dir and own its cleanup
const ownUserData = !process.env.SILVERBOX_USER_DATA;
const userDataDir = process.env.SILVERBOX_USER_DATA ?? mkdtempSync(join(tmpdir(), 'silverbox-settings-verify-'));
process.env.SILVERBOX_USER_DATA = userDataDir;

const app = await electron.launch({ args: [projectRoot] });
const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.waitForSelector('.app-layout', { timeout: 15_000 });

  // Confirm the isolation switch actually took effect before trusting
  // anything below — a silent fallback to the real userData dir would mean
  // this run pollutes the user's actual settings.json.
  const realUserData = await app.evaluate(({ app }) => app.getPath('userData'));
  // macOS resolves /var/folders/... through its /private symlink, so compare
  // by mkdtemp's own unique suffix rather than requiring an exact string
  // match — this is still specific enough to catch a silent fallback to the
  // real (non-isolated) userData directory.
  check(
    'Electron actually honored SILVERBOX_USER_DATA (isolated from the real settings.json)',
    basename(realUserData) === basename(userDataDir),
    { realUserData, userDataDir }
  );
  const settingsPath = join(realUserData, 'settings.json');

  const openAndWait = async (path) => {
    // fire-and-forget so no evaluate stays in flight across the decode (see ms2)
    await page.evaluate((p) => {
      void window.__openImageByPath(p);
    }, path);
    await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });
  };

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (1. settings.json defaults + unknown-field round-trip):');
  await page.waitForFunction(() => window.__debug?.settingsState() != null, null, { timeout: 30_000 });
  const onDiskFirstRun = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : null;
  check('settings.json exists on disk after first run', onDiskFirstRun !== null, onDiskFirstRun);
  check(
    'defaults match spec (autosaveSidecar/previewLongEdge/export/exportPresets)',
    onDiskFirstRun?.settingsVersion === 1 &&
      onDiskFirstRun?.autosaveSidecar === true &&
      onDiskFirstRun?.previewLongEdge === 2560 &&
      onDiskFirstRun?.export?.quality === 90 &&
      onDiskFirstRun?.export?.maxDim === null &&
      onDiskFirstRun?.export?.metadata === 'all' &&
      onDiskFirstRun?.export?.colorSpace === 'srgb' &&
      onDiskFirstRun?.export?.sharpen === 'none' &&
      Array.isArray(onDiskFirstRun?.exportPresets) &&
      onDiskFirstRun.exportPresets.length === 0,
    onDiskFirstRun
  );

  const settingsAfterUnknown = await page.evaluate(async () => {
    await window.__debug.updateSettings({ futureFeature: { some: 'newer-build-only data' } });
    return window.__debug.settingsState();
  });
  check(
    'settingsUpdate resolves with the unknown field echoed back',
    JSON.stringify(settingsAfterUnknown.futureFeature) === JSON.stringify({ some: 'newer-build-only data' }),
    settingsAfterUnknown
  );
  const onDiskAfterUnknown = JSON.parse(readFileSync(settingsPath, 'utf8'));
  check(
    'unknown top-level field survives the on-disk round-trip (DESIGN.md §9)',
    JSON.stringify(onDiskAfterUnknown.futureFeature) === JSON.stringify({ some: 'newer-build-only data' }),
    onDiskAfterUnknown
  );
  // a second settingsUpdate touching unrelated fields must not drop it
  await page.evaluate(() => window.__debug.updateSettings({ previewLongEdge: 3000 }));
  const onDiskAfterSecondUpdate = JSON.parse(readFileSync(settingsPath, 'utf8'));
  check(
    'unknown field still present after an unrelated settingsUpdate',
    JSON.stringify(onDiskAfterSecondUpdate.futureFeature) === JSON.stringify({ some: 'newer-build-only data' }),
    onDiskAfterSecondUpdate
  );
  check('the unrelated field itself did update', onDiskAfterSecondUpdate.previewLongEdge === 3000, onDiskAfterSecondUpdate);
  // restore previewLongEdge for the rest of the run (2560 keeps the preview
  // dims other checks may implicitly rely on unchanged)
  await page.evaluate(() => window.__debug.updateSettings({ previewLongEdge: 2560 }));

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (2. sidecar autosave):');
  await openAndWait(ARW_PATH);
  check('autosaveSidecar defaults to true', (await page.evaluate(() => window.__debug.settingsState().autosaveSidecar)) === true, true);
  check('freshly opened image is not dirty', !(await page.evaluate(() => window.__debug.graphDirty())), true);
  check('no sidecar on disk yet', !existsSync(SIDECAR), existsSync(SIDECAR));

  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.7));
  check('editing marks the graph dirty', await page.evaluate(() => window.__debug.graphDirty()), true);
  await page.waitForTimeout(1_800); // debounce is 1000ms after the LAST change
  check('graphDirty cleared itself (autosave fired without ⌘S)', !(await page.evaluate(() => window.__debug.graphDirty())), true);
  check('sidecar file exists on disk after the debounce', existsSync(SIDECAR), existsSync(SIDECAR));
  const sidecarEv = JSON.parse(readFileSync(SIDECAR, 'utf8')).graph.nodes.find((n) => n.id === 'dev')?.develop?.basic?.ev;
  check('sidecar on disk contains the exposure change', sidecarEv === 0.7, sidecarEv);

  console.log('verify-exportsettings (2. autosaveSidecar=false disables it):');
  await page.evaluate(() => window.__debug.updateSettings({ autosaveSidecar: false }));
  const sidecarBeforeSecondEdit = readFileSync(SIDECAR, 'utf8');
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 1.3));
  check('editing still marks the graph dirty', await page.evaluate(() => window.__debug.graphDirty()), true);
  await page.waitForTimeout(1_800);
  check(
    'graphDirty stays true (no autosave while the setting is off)',
    await page.evaluate(() => window.__debug.graphDirty()),
    true
  );
  const sidecarAfterSecondEdit = readFileSync(SIDECAR, 'utf8');
  check('sidecar file is byte-for-byte unchanged with autosave off', sidecarAfterSecondEdit === sidecarBeforeSecondEdit, {
    sidecarBeforeSecondEdit,
    sidecarAfterSecondEdit,
  });
  // re-enable for the rest of the run and clean the sidecar back up
  await page.evaluate(() => window.__debug.updateSettings({ autosaveSidecar: true }));
  await page.keyboard.press('Meta+s');
  await page.waitForTimeout(300);
  unlinkSync(SIDECAR);

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (autosave must never fire while sidecarUnreadable):');
  writeFileSync(SIDECAR, JSON.stringify({ schemaVersion: 999 }));
  const garbageBefore = readFileSync(SIDECAR, 'utf8');
  await openAndWait(ARW_PATH);
  const sidecarStateAfterGarbageOpen = await page.evaluate(() => window.__debug.sidecarState());
  check(
    'sidecarUnreadable guard is up for the unparseable sidecar',
    sidecarStateAfterGarbageOpen.unreadable,
    sidecarStateAfterGarbageOpen
  );
  // this edit must not schedule an autosave that overwrites the garbage sidecar
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.9));
  await page.waitForTimeout(1_800);
  const garbageAfter = readFileSync(SIDECAR, 'utf8');
  check('autosave left the unreadable sidecar untouched', garbageAfter === garbageBefore, { garbageBefore, garbageAfter });
  unlinkSync(SIDECAR);
  await openAndWait(ARW_PATH); // clean re-open (no sidecar) resets the guard for later checks

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (3. metadata policy):');
  await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.5));
  const exportAndWait = async (outPath, opts) => {
    await page.evaluate(([p, o]) => window.__debug.exportImageTo(p, o), [outPath, opts]);
    await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
    return page.evaluate(() => window.__debug.exportState());
  };

  const allState = await exportAndWait(OUT_ALL, { metadata: 'all', colorSpace: 'srgb' });
  check('metadata=all export completes', allState.status === 'idle', allState);
  const noneState = await exportAndWait(OUT_NONE, { metadata: 'none', colorSpace: 'srgb' });
  check('metadata=none export completes', noneState.status === 'idle', noneState);

  const metaAll = await sharp(OUT_ALL).metadata();
  const metaNone = await sharp(OUT_NONE).metadata();
  check('metadata=all: EXIF is present', !!metaAll.exif, { hasExif: !!metaAll.exif });
  check('metadata=all: carries an ICC profile', !!metaAll.icc, { hasIcc: !!metaAll.icc });
  check('metadata=none: EXIF is absent', !metaNone.exif, { hasExif: !!metaNone.exif });
  check('metadata=none: still carries an ICC profile (correctness, not metadata)', !!metaNone.icc, {
    hasIcc: !!metaNone.icc,
  });
  if (metaAll.exif) {
    const exifText = metaAll.exif.toString('latin1');
    check("metadata=all EXIF carries the camera model ('ILCE-7CM2')", exifText.includes('ILCE-7CM2'), {
      snippet: exifText.slice(0, 200),
    });
  }

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (3b. reproduction info, recomputed from the saved look):');
  await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
  {
    const allRepro = reproductionOf((await sharp(OUT_ALL).metadata()).xmp);
    check('metadata=all: XMP carries the reproduction JSON', allRepro !== null, allRepro);
    check('metadata=none: no reproduction info', reproductionOf(metaNone.xmp) === null, metaNone.xmp?.toString('utf8'));
    // docs/sidecar-spec.md §11.1 by hand: the app wrote this file with
    // serializeGraphDoc (step 1 is a no-op), so keep schemaVersion + graph,
    // stringify without indentation, SHA-256 the UTF-8 bytes.
    const saved = JSON.parse(readFileSync(SIDECAR, 'utf8'));
    const recomputed = createHash('sha256').update(JSON.stringify({ schemaVersion: saved.schemaVersion, graph: saved.graph }), 'utf8').digest('hex');
    check('lookHash equals the node:crypto recomputation from the saved look file', allRepro?.lookHash === recomputed, { allRepro, recomputed });
    const baseline = await page.evaluate(() => window.__debug.settingsState().baselineExposureEV);
    check('baselineExposureEV is the setting the photo was decoded with', allRepro?.baselineExposureEV === baseline, { allRepro, baseline });
    const appVersion = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')).version;
    check('outputId is the output node', allRepro?.outputId === 'out', allRepro);
    check('appVersion is the app version', allRepro?.appVersion === appVersion, allRepro);
  }

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (4. color space):');
  const srgbState = await exportAndWait(OUT_SRGB, { metadata: 'all', colorSpace: 'srgb' });
  check('sRGB export completes', srgbState.status === 'idle', srgbState);
  const p3State = await exportAndWait(OUT_P3, { metadata: 'all', colorSpace: 'p3' });
  check('P3 export completes', p3State.status === 'idle', p3State);

  const metaSrgb = await sharp(OUT_SRGB).metadata();
  const metaP3 = await sharp(OUT_P3).metadata();
  check('both exports carry an ICC profile', !!metaSrgb.icc && !!metaP3.icc, {
    srgbIcc: !!metaSrgb.icc,
    p3Icc: !!metaP3.icc,
  });
  const iccDiffers = !!metaSrgb.icc && !!metaP3.icc && !metaSrgb.icc.equals(metaP3.icc);
  check("sRGB and P3 files' ICC profiles differ", iccDiffers, {
    srgbIccLength: metaSrgb.icc?.length,
    p3IccLength: metaP3.icc?.length,
  });

  // ignoreIcc: read the bytes as stored — without it sharp converts a tagged
  // file to sRGB on read, which would hide what the encoder wrote
  const rawMeanAndSample = async (path) => {
    const { data, info } = await sharp(path, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true });
    let r = 0;
    let g = 0;
    let b = 0;
    const n = info.width * info.height;
    for (let i = 0; i < n; i++) {
      r += data[i * info.channels];
      g += data[i * info.channels + 1];
      b += data[i * info.channels + 2];
    }
    return { mean: (r / n + g / n + b / n) / 3 / 255, bytes: data };
  };
  const srgbPixels = await rawMeanAndSample(OUT_SRGB);
  const p3Pixels = await rawMeanAndSample(OUT_P3);
  check('sRGB and P3 exports have different pixel bytes', !srgbPixels.bytes.equals(p3Pixels.bytes), {
    same: srgbPixels.bytes.equals(p3Pixels.bytes),
  });
  check(
    'P3 mean is a sane (non-garbage) value within 0.1 of the sRGB mean',
    Math.abs(p3Pixels.mean - srgbPixels.mean) < 0.1,
    { srgbMean: srgbPixels.mean, p3Mean: p3Pixels.mean }
  );

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (4b. the ICC profile is attached, not applied — S0):');
  // The renderer's export exit is clamp(M * linear) then the sRGB OETF, with
  // M = WORK_TO_SRGB or WORK_TO_P3 (graphRenderer.ts buildEncodeShader). For
  // a pixel whose sRGB encode is not clipped on any channel, the linear color
  // is inside the sRGB gamut, so the P3 encode equals
  // oetf(SRGB_TO_P3 * eotf(srgb)) up to the 8-bit rounding of the sRGB file.
  // SRGB_TO_P3 is rebuilt here from the published primaries (not the app's
  // matrices), so this expectation is independent of both the app and sharp.
  // The sRGB file's own rounding (±0.5/255) leaves about half the pixels
  // 1/255 off (measured: 49% exact, max 1); the pre-S0 double conversion
  // moved them by up to tens of /255.
  // PNG, full resolution: no JPEG loss and no resize in between.
  const srgbPngState = await exportAndWait(OUT_SRGB_PNG, { metadata: 'none', colorSpace: 'srgb', maxDim: null });
  const p3PngState = await exportAndWait(OUT_P3_PNG, { metadata: 'none', colorSpace: 'p3', maxDim: null });
  check('sRGB and P3 PNG exports complete', srgbPngState.status === 'idle' && p3PngState.status === 'idle', {
    srgbPngState,
    p3PngState,
  });
  const p3PngMeta = await sharp(OUT_P3_PNG).metadata();
  check('the P3 PNG carries the P3 profile', !!p3PngMeta.icc && metaP3.icc && p3PngMeta.icc.equals(metaP3.icc), {
    p3PngIccLength: p3PngMeta.icc?.length,
  });
  const stored = async (path) => sharp(path, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true });
  const srgbPng = await stored(OUT_SRGB_PNG);
  const p3Png = await stored(OUT_P3_PNG);
  const p3Expect = expectedP3Stats(srgbPng, p3Png);
  check(
    'P3 PNG stored pixels match the independently computed P3 encode (in-gamut pixels: max |diff| <= 1/255)',
    p3Expect.compared > 100_000 && p3Expect.maxDiff <= 1,
    p3Expect
  );

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (export controls moved into a dialog, off the persistent toolbar):');
  check(
    'the toolbar itself carries none of the export option controls (only the Export… button)',
    (await page.locator('.toolbar [data-testid="export-quality"]').count()) === 0 &&
      (await page.locator('.toolbar [data-testid="export-maxdim"]').count()) === 0 &&
      (await page.locator('.toolbar [data-testid="export-metadata"]').count()) === 0 &&
      (await page.locator('.toolbar [data-testid="export-colorspace"]').count()) === 0,
    {
      quality: await page.locator('.toolbar [data-testid="export-quality"]').count(),
      maxdim: await page.locator('.toolbar [data-testid="export-maxdim"]').count(),
      metadata: await page.locator('.toolbar [data-testid="export-metadata"]').count(),
      colorspace: await page.locator('.toolbar [data-testid="export-colorspace"]').count(),
    }
  );
  check(
    'the export controls do not exist anywhere before the dialog is opened',
    (await page.locator('[data-testid="export-quality"]').count()) === 0,
    await page.locator('[data-testid="export-quality"]').count()
  );
  await page.locator('[data-testid="export-button"]').click();
  await page.waitForSelector('[data-testid="export-dialog"]', { timeout: 5_000 });
  check(
    'clicking Export… opens the dialog with the option controls inside it',
    (await page.locator('[data-testid="export-dialog"] [data-testid="export-quality"]').count()) === 1,
    await page.locator('[data-testid="export-dialog"] [data-testid="export-quality"]').count()
  );

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (5. export presets, via the UI, inside the dialog):');
  await setNumber(page.locator('[data-testid="export-quality"]'), 72);
  await page.locator('[data-testid="export-maxdim"]').fill('1600');
  await chooseSegment(page.locator('[data-testid="export-metadata"]'), 'minimal');
  await chooseSegment(page.locator('[data-testid="export-colorspace"]'), 'p3');
  await page.locator('[data-testid="export-preset-name"]').fill('web-share');
  await page.locator('[data-testid="export-save-preset"]').click();
  await page.waitForFunction(
    () => window.__debug.settingsState().exportPresets.some((p) => p.name === 'web-share'),
    null, { timeout: 30_000 }
  );

  const onDiskPresets = JSON.parse(readFileSync(settingsPath, 'utf8')).exportPresets;
  const savedPreset = onDiskPresets.find((p) => p.name === 'web-share');
  check('preset lands in settings.json with the exact snapshotted values', !!savedPreset, onDiskPresets);
  check(
    'saved preset values match the controls at save time',
    savedPreset?.quality === 72 && savedPreset?.maxDim === 1600 && savedPreset?.metadata === 'minimal' && savedPreset?.colorSpace === 'p3',
    savedPreset
  );

  // change the controls away from the preset, then re-select it
  await setNumber(page.locator('[data-testid="export-quality"]'), 40);
  await page.locator('[data-testid="export-maxdim"]').fill('');
  await chooseSegment(page.locator('[data-testid="export-metadata"]'), 'all');
  await chooseSegment(page.locator('[data-testid="export-colorspace"]'), 'srgb');
  await page.locator('[data-testid="export-preset"]').selectOption('web-share');
  const restoredQuality = await readNumberText(page.locator('[data-testid="export-quality"]'));
  const restoredMaxDim = await page.locator('[data-testid="export-maxdim"]').inputValue();
  const restoredMetadata = await readSegment(page.locator('[data-testid="export-metadata"]'));
  const restoredColorSpace = await readSegment(page.locator('[data-testid="export-colorspace"]'));
  check(
    're-selecting the preset restores quality/maxDim/metadata/colorSpace on the controls',
    restoredQuality === '72' && restoredMaxDim === '1600' && restoredMetadata === 'minimal' && restoredColorSpace === 'p3',
    { restoredQuality, restoredMaxDim, restoredMetadata, restoredColorSpace }
  );

  await page.locator('[data-testid="export-close-button"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="export-dialog"]') === null, null, { timeout: 30_000 });

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (autosaveSidecar checkbox moved to the Settings dialog, UX pack C §4):');
  check(
    'the export dialog no longer carries the autosave checkbox',
    (await page.locator('[data-testid="export-autosave-checkbox"]').count()) === 0,
    await page.locator('[data-testid="export-autosave-checkbox"]').count()
  );
  await page.locator('[data-testid="settings-button"]').click();
  await page.waitForSelector('[data-testid="settings-dialog"]', { timeout: 5_000 });
  const autosaveCheckbox = page.locator('[data-testid="settings-autosave-checkbox"]');
  check('settings dialog autosave checkbox reflects the current (default true) setting', await isChecked(autosaveCheckbox), true);
  await autosaveCheckbox.click();
  await page.waitForFunction(() => window.__debug.settingsState().autosaveSidecar === false, null, { timeout: 30_000 });
  check('unchecking it turns settings.autosaveSidecar off', !(await page.evaluate(() => window.__debug.settingsState().autosaveSidecar)), true);
  await autosaveCheckbox.click();
  await page.waitForFunction(() => window.__debug.settingsState().autosaveSidecar === true, null, { timeout: 30_000 });
  // Escape closes the settings dialog (App.tsx chain)
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('[data-testid="settings-dialog"]') === null, null, { timeout: 30_000 });

  // ---------------------------------------------------------------------
  console.log(
    'verify-exportsettings (7. baselineExposureEV reaches the OPEN image live, round-10 fix pack item 3 — "変えたけど反映されてないかも？"):'
  );
  // Deliberately reuse whatever image/graph state section "2"'s edits left
  // behind (dev.basic.ev = 0.5, autosaved, not dirty) rather than forcing a
  // clean re-open here: a clean re-open would run under this suite's
  // isTest-suppressed seedDefaultLook (no base curve/profile/sharpen — see
  // appStore.ts's seedDefaultLook doc comment), leaving the Develop node
  // truly at identity and silently breaking section 6 below (whose "main
  // differs from the Develop-bypassing second output" check relies on SOME
  // upstream section having left a non-identity edit on 'dev'). This is also
  // more faithful to the real scenario item 3 fixes: a user with edits
  // already made changes a setting — those edits must survive untouched.
  const beforeReload = await page.evaluate(() => ({
    graph: window.__debug.graphState(),
    history: window.__debug.historyState(),
    dirty: window.__debug.graphDirty(),
    baselineExposureEV: window.__debug.settingsState().baselineExposureEV,
  }));
  const meanBeforeReload = await page.evaluate(() => window.__debug.readbackMean());

  await page.locator('[data-testid="settings-button"]').click();
  await page.waitForSelector('[data-testid="settings-dialog"]', { timeout: 5_000 });
  const baselineInput = page.locator('[data-testid="settings-baseline-ev"]');
  check(
    'settings dialog shows the current baselineExposureEV before editing',
    (await readNumber(baselineInput)) === beforeReload.baselineExposureEV,
    { fieldValue: await readNumber(baselineInput), storeValue: beforeReload.baselineExposureEV }
  );
  await setNumber(baselineInput, beforeReload.baselineExposureEV + 1);
  await page.keyboard.press('Escape'); // closes the dialog; the change itself was committed by Enter
  await page.waitForFunction(() => document.querySelector('[data-testid="settings-dialog"]') === null, null, {
    timeout: 30_000,
  });

  // Round-12 fix pack item 3 ("設定変更が反映されるまで無反応に見える"): the
  // re-decode below is a real RAW read+decode (~1s) that used to have no
  // feedback of its own. settingsReloading flips true synchronously with the
  // reload's start (appStore.ts), so the chip's DOM element (data-testid)
  // attaches immediately — poll tightly for it rather than a single
  // waitForSelector, since it's also the FIRST thing that could plausibly
  // race a very fast decode in a test environment.
  let chipSeenDuringReload = false;
  const chipDeadline = Date.now() + 2_000;
  while (Date.now() < chipDeadline) {
    if ((await page.locator('[data-testid="canvas-loading-chip"]').count()) > 0) {
      chipSeenDuringReload = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  check('settings re-decode shows the canvas loading chip while it runs', chipSeenDuringReload, chipSeenDuringReload);

  // The re-decode is async (readFile IPC + worker decode) — unlike a plain
  // updateNodeParam, readbackMean() right after resolving updateSettings()
  // isn't guaranteed to have observed the swapped `image` yet (React's own
  // effect that pushes it to the render worker hasn't necessarily committed
  // by then), so poll instead of a single read. A manual loop, not
  // page.waitForFunction(async (...) => ...) — Playwright's polling checks
  // the RETURNED PROMISE for truthiness on some versions/paths, not its
  // resolved value, which would pass on the very first tick regardless of
  // whether the mean actually changed.
  let meanAfterReload = meanBeforeReload;
  const reloadDeadline = Date.now() + 20_000;
  while (Date.now() < reloadDeadline) {
    meanAfterReload = await page.evaluate(() => window.__debug.readbackMean());
    if (meanAfterReload && Math.abs(meanAfterReload.g - meanBeforeReload.g) > 0.02) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check('+1 EV baseline exposure brightens the ALREADY-OPEN image, with no reopen', meanAfterReload.g > meanBeforeReload.g + 0.02, {
    meanBeforeReload,
    meanAfterReload,
  });
  check(
    'the canvas loading chip is gone by the time the re-decode has settled',
    (await page.locator('[data-testid="canvas-loading-chip"]').count()) === 0,
    await page.locator('[data-testid="canvas-loading-chip"]').count()
  );
  const afterReload = await page.evaluate(() => ({
    graph: window.__debug.graphState(),
    history: window.__debug.historyState(),
    dirty: window.__debug.graphDirty(),
  }));
  check('graph is untouched by the live re-decode', JSON.stringify(afterReload.graph) === JSON.stringify(beforeReload.graph), {
    before: beforeReload.graph,
    after: afterReload.graph,
  });
  check(
    'undo history is untouched by the live re-decode',
    JSON.stringify(afterReload.history) === JSON.stringify(beforeReload.history),
    { before: beforeReload.history, after: afterReload.history }
  );
  check('graphDirty is untouched by the live re-decode', afterReload.dirty === beforeReload.dirty, {
    before: beforeReload.dirty,
    after: afterReload.dirty,
  });
  // restore the default for the rest of the run
  await page.evaluate((v) => window.__debug.updateSettings({ baselineExposureEV: v }), beforeReload.baselineExposureEV);

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (6. All outputs: two named outputs, both files written with the output-name suffix):');
  await page.locator('[data-testid="add-node-button"]').click();
  await page.locator('[data-testid="add-node-output"]').click();
  const gWithSecondOutput = await page.evaluate(() => window.__debug.graphState());
  const secondOutputId = gWithSecondOutput.nodes.find((n) => n.kind === 'output' && n.id !== 'out').id;
  await page.locator(`.react-flow__node[data-id="${secondOutputId}"]`).click();
  await page.locator('[data-testid="output-name"]').fill('web');
  // wire the second output straight off the input node (bypassing Develop) so
  // it visibly differs from 'main' — via the store-level debug hook: a mouse
  // drag-to-wire here flaked under parallel-suite CPU contention (the drag
  // silently missed and the later export failed with "needs exactly one
  // input"), and the drag gesture itself is ms13's coverage, not this
  // script's concern.
  await page.evaluate((target) => window.__debug.connectEdge('in', target), secondOutputId);
  const gWired = await page.evaluate(() => window.__debug.graphState());
  check(
    'the second output is wired off the input node (setup)',
    gWired.edges.some((e) => e.source === 'in' && e.target === secondOutputId),
    gWired.edges.map((e) => `${e.source}->${e.target}`)
  );

  await page.locator('[data-testid="export-button"]').click();
  await page.waitForSelector('[data-testid="export-dialog"]', { timeout: 5_000 });
  const outputTargetOptions = await page.locator('[data-testid="export-output-target"]').locator('option').allTextContents();
  check(
    'the output-target selector appears once a second output exists, offering both names + "All outputs"',
    outputTargetOptions.includes('web') && outputTargetOptions.includes('All outputs'),
    outputTargetOptions
  );
  await page.locator('[data-testid="export-output-target"]').selectOption('all');
  await setNumber(page.locator('[data-testid="export-quality"]'), 81);
  await chooseSegment(page.locator('[data-testid="export-colorspace"]'), 'srgb');

  const OUT_ALL_BASE = join(projectRoot, 'test-artifacts', 'exportsettings-alloutputs.jpg');
  const OUT_ALL_MAIN = join(projectRoot, 'test-artifacts', 'exportsettings-alloutputs-main.jpg');
  const OUT_ALL_WEB = join(projectRoot, 'test-artifacts', 'exportsettings-alloutputs-web.jpg');
  for (const p of [OUT_ALL_BASE, OUT_ALL_MAIN, OUT_ALL_WEB]) if (existsSync(p)) unlinkSync(p);
  // the dialog's real "Export" button goes through the native save dialog
  // (untestable headless) — exportOutputsTo mirrors exportImageTo's existing
  // convention of supplying the path directly to bypass it, while the UI
  // interaction above still proves the selector/controls work.
  await page.evaluate(
    ([base, opts]) => window.__debug.exportOutputsTo('all', base, opts),
    [OUT_ALL_BASE, { quality: 81, colorSpace: 'srgb' }]
  );
  await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
  const allOutputsState = await page.evaluate(() => window.__debug.exportState());
  check('All-outputs export completes without error', allOutputsState.status === 'idle', allOutputsState);
  const batchInfo = await page.evaluate(() => window.__debug.exportBatchState());
  check('exportBatchState reports 2 files written', batchInfo?.count === 2, batchInfo);
  check('neither file is the unsuffixed base path (both outputs got a suffix)', !existsSync(OUT_ALL_BASE), existsSync(OUT_ALL_BASE));
  check('main output file exists (…-main.jpg)', existsSync(OUT_ALL_MAIN), existsSync(OUT_ALL_MAIN));
  check('second output file exists (…-web.jpg)', existsSync(OUT_ALL_WEB), existsSync(OUT_ALL_WEB));

  const metaMain = await sharp(OUT_ALL_MAIN).metadata();
  const metaWeb = await sharp(OUT_ALL_WEB).metadata();
  check('both files honor the chosen quality/colorspace (JPEG, sRGB ICC present)', metaMain.format === 'jpeg' && metaWeb.format === 'jpeg' && !!metaMain.icc && !!metaWeb.icc, {
    mainFormat: metaMain.format,
    webFormat: metaWeb.format,
    mainIcc: !!metaMain.icc,
    webIcc: !!metaWeb.icc,
  });
  {
    const mainRepro = reproductionOf(metaMain.xmp);
    const webRepro = reproductionOf(metaWeb.xmp);
    check('both outputs carry the same lookHash (one document, spec H2)', !!mainRepro && mainRepro.lookHash === webRepro?.lookHash, { mainRepro, webRepro });
    check('…and each its own outputId', mainRepro?.outputId === 'out' && webRepro?.outputId === secondOutputId, { mainRepro, webRepro });
  }
  const mainMean = (await rawMeanAndSample(OUT_ALL_MAIN)).mean;
  const webMean = (await rawMeanAndSample(OUT_ALL_WEB)).mean;
  check("the two outputs' pixels differ (second output bypasses Develop)", Math.abs(mainMean - webMean) > 0.01, {
    mainMean,
    webMean,
  });

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (7. per-output export overrides: node.export wins per field, dialog fills the rest):');
  // 'web' (secondOutputId) gets q60/1024px overrides; 'main' (out) stays
  // fully inherited — it must honor whatever the dialog says below.
  await page.evaluate((id) => window.__debug.setExportOverrides(id, { quality: 60, maxDim: 1024 }), secondOutputId);
  const overrideNode = await page.evaluate(
    (id) => window.__debug.graphState().nodes.find((n) => n.id === id)?.export,
    secondOutputId
  );
  check('setExportOverrides lands the overrides on the node (q60/1024px)', overrideNode?.quality === 60 && overrideNode?.maxDim === 1024, overrideNode);

  const OUT_OVR_BASE = join(projectRoot, 'test-artifacts', 'exportsettings-overrides.jpg');
  const OUT_OVR_MAIN = join(projectRoot, 'test-artifacts', 'exportsettings-overrides-main.jpg');
  const OUT_OVR_WEB = join(projectRoot, 'test-artifacts', 'exportsettings-overrides-web.jpg');
  for (const p of [OUT_OVR_BASE, OUT_OVR_MAIN, OUT_OVR_WEB]) if (existsSync(p)) unlinkSync(p);
  // Dialog values stand in for the "defaults" the design note describes:
  // q95, no maxDim (full resolution) — only 'web' should deviate from these.
  await page.evaluate(
    ([base, opts]) => window.__debug.exportOutputsTo('all', base, opts),
    [OUT_OVR_BASE, { quality: 95, maxDim: null, metadata: 'all', colorSpace: 'srgb' }]
  );
  await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
  const ovrState = await page.evaluate(() => window.__debug.exportState());
  check('all-outputs export with a per-output override completes', ovrState.status === 'idle', ovrState);

  const metaOvrMain = await sharp(OUT_OVR_MAIN).metadata();
  const metaOvrWeb = await sharp(OUT_OVR_WEB).metadata();
  check(
    "main (no override) honors the dialog's own full-resolution default",
    metaOvrMain.width === metaAll.width && metaOvrMain.height === metaAll.height,
    { metaOvrMain: { width: metaOvrMain.width, height: metaOvrMain.height }, expected: { width: metaAll.width, height: metaAll.height } }
  );
  check(
    "web's own maxDim:1024 override wins over the dialog's full-resolution default",
    Math.max(metaOvrWeb.width, metaOvrWeb.height) === 1024,
    metaOvrWeb
  );

  // Isolate the QUALITY half of the override at matching dims: re-export
  // 'web' with its overrides cleared, but the dialog opts pinned to the SAME
  // 1024px long edge (so only quality differs from the run above) — the
  // override's q60 must be a smaller file than the dialog's own q95.
  await page.evaluate((id) => window.__debug.setExportOverrides(id, {}), secondOutputId);
  const OUT_OVR_WEB_NOOVERRIDE = join(projectRoot, 'test-artifacts', 'exportsettings-overrides-web-nooverride.jpg');
  if (existsSync(OUT_OVR_WEB_NOOVERRIDE)) unlinkSync(OUT_OVR_WEB_NOOVERRIDE);
  await page.evaluate(
    ([id, path, opts]) => window.__debug.exportOutputsTo(id, path, opts),
    [secondOutputId, OUT_OVR_WEB_NOOVERRIDE, { quality: 95, maxDim: 1024, metadata: 'all', colorSpace: 'srgb' }]
  );
  await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
  const sizeOverrideQ60 = statSync(OUT_OVR_WEB).size;
  const sizeDialogQ95 = statSync(OUT_OVR_WEB_NOOVERRIDE).size;
  check(
    "web's override quality:60 is a smaller file than the dialog's own q95 fallback at the SAME 1024px dims",
    sizeOverrideQ60 < sizeDialogQ95,
    { sizeOverrideQ60, sizeDialogQ95 }
  );
  // restore the overrides for the sidecar round-trip check below
  await page.evaluate((id) => window.__debug.setExportOverrides(id, { quality: 60, maxDim: 1024 }), secondOutputId);

  console.log('verify-exportsettings (7b. export overrides round-trip through save + reload):');
  await page.keyboard.press('Meta+s');
  await page.waitForTimeout(300);
  const sidecarAfterOverrideSave = JSON.parse(readFileSync(SIDECAR, 'utf8'));
  const savedOverrideNode = sidecarAfterOverrideSave.graph.nodes.find((n) => n.id === secondOutputId);
  check(
    'sidecar on disk carries the export overrides on the correct output node',
    savedOverrideNode?.export?.quality === 60 && savedOverrideNode?.export?.maxDim === 1024,
    savedOverrideNode?.export
  );

  await openAndWait(ARW_PATH); // fresh reload from disk — proves parseGraphDoc round-trips the field
  const reloadedOverrideNode = await page.evaluate(
    (id) => window.__debug.graphState().nodes.find((n) => n.id === id)?.export,
    secondOutputId
  );
  check(
    'reloading the sidecar keeps the export overrides on the node (parseGraphDoc/sanitizeExportOverrides round-trip)',
    reloadedOverrideNode?.quality === 60 && reloadedOverrideNode?.maxDim === 1024,
    reloadedOverrideNode
  );

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (7c. output sharpening: none is a no-op, the output override beats the dialog):');
  {
    // 'out' (main) carries no override yet. PNG so the pixel comparisons are
    // exact; 1024 px keeps the encode cheap (the render is full-res anyway).
    const sharpenOut = (name) => join(projectRoot, 'test-artifacts', `exportsettings-sharpen-${name}.png`);
    const exportMain = async (name, opts) => {
      const path = sharpenOut(name);
      if (existsSync(path)) unlinkSync(path);
      await page.evaluate(([p, o]) => window.__debug.exportOutputsTo('out', p, o), [
        path,
        { quality: 90, maxDim: 1024, metadata: 'none', colorSpace: 'srgb', ...opts },
      ]);
      await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
      const state = await page.evaluate(() => window.__debug.exportState());
      check(`sharpen export '${name}' completes`, state.status === 'idle' && existsSync(path), state);
      return path;
    };
    const lumaEnergy = async (path) => {
      const { data, info } = await sharp(path, { ignoreIcc: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const { width, height } = info;
      const luma = (i) => 0.2126 * data[i * 3] + 0.7152 * data[i * 3 + 1] + 0.0722 * data[i * 3 + 2];
      let e = 0;
      for (let y = 0; y < height - 1; y++) {
        for (let x = 0; x < width - 1; x++) {
          const i = y * width + x;
          const l = luma(i);
          e += (luma(i + 1) - l) ** 2 + (luma(i + width) - l) ** 2;
        }
      }
      return e;
    };
    const sameBytes = (a, b) => Buffer.compare(readFileSync(a), readFileSync(b)) === 0;

    const pAbsent = await exportMain('absent', {});
    const pNone = await exportMain('none', { sharpen: 'none' });
    const pHigh = await exportMain('high', { sharpen: 'high' });
    check("dialog sharpen 'none' writes the same bytes as no sharpen value at all", sameBytes(pAbsent, pNone), {
      absent: statSync(pAbsent).size,
      none: statSync(pNone).size,
    });
    const eNone = await lumaEnergy(pNone);
    const eHigh = await lumaEnergy(pHigh);
    check("dialog sharpen 'high' raises the luma gradient energy (>= 1.05x of 'none')", eHigh >= eNone * 1.05, { eNone, eHigh });

    await page.evaluate(() => window.__debug.setExportOverrides('out', { sharpen: 'none' }));
    const pOvrNone = await exportMain('override-none', { sharpen: 'high' });
    check("output override sharpen:'none' beats the dialog's 'high' (same bytes as a plain 'none' export)", sameBytes(pOvrNone, pNone), {
      overrideNone: statSync(pOvrNone).size,
      none: statSync(pNone).size,
    });
    await page.evaluate(() => window.__debug.setExportOverrides('out', { sharpen: 'high' }));
    const pOvrHigh = await exportMain('override-high', { sharpen: 'none' });
    check("output override sharpen:'high' beats the dialog's 'none' (same bytes as a plain 'high' export)", sameBytes(pOvrHigh, pHigh), {
      overrideHigh: statSync(pOvrHigh).size,
      high: statSync(pHigh).size,
    });

    // Spec F4: an override key this build does not know survives save +
    // reload next to sharpen, and does not disturb the export.
    await page.evaluate(() => window.__debug.setExportOverrides('out', { sharpen: 'low', futureKey: { v: 1 } }));
    await page.keyboard.press('Meta+s');
    await page.waitForTimeout(300);
    const savedMain = JSON.parse(readFileSync(SIDECAR, 'utf8')).graph.nodes.find((n) => n.id === 'out');
    check(
      'sidecar on disk carries sharpen and the unknown override key',
      savedMain?.export?.sharpen === 'low' && JSON.stringify(savedMain?.export?.futureKey) === JSON.stringify({ v: 1 }),
      savedMain?.export
    );
    await openAndWait(ARW_PATH);
    const reloadedMain = await page.evaluate(() => window.__debug.graphState().nodes.find((n) => n.id === 'out')?.export);
    check(
      'reloading keeps sharpen and the unknown override key on the node',
      reloadedMain?.sharpen === 'low' && JSON.stringify(reloadedMain?.futureKey) === JSON.stringify({ v: 1 }),
      reloadedMain
    );
    const pLow = await exportMain('override-low', { sharpen: 'none' });
    check("the reloaded override (sharpen:'low') still applies", !sameBytes(pLow, pNone), statSync(pLow).size);
    await page.evaluate(() => window.__debug.setExportOverrides('out', {}));

    await page.evaluate(() =>
      window.__debug.updateSettings({ export: { quality: 90, maxDim: null, metadata: 'all', colorSpace: 'srgb', sharpen: 'standard' } })
    );
    const onDiskSharpen = JSON.parse(readFileSync(settingsPath, 'utf8')).export?.sharpen;
    check("settings.export.sharpen persists to settings.json ('standard')", onDiskSharpen === 'standard', onDiskSharpen);
    await page.evaluate(() => window.__debug.updateSettings({ export: { sharpen: 'none' } }));
  }

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (8. All outputs with COLLIDING names still writes distinct files):');
  // Two unnamed outputs both fall back to 'main' (graphDoc.ts's outputName)
  // — the user's original report ("two outputs, only one file written") is
  // exactly this shape, so the suffixes must disambiguate (-main, -main-2).
  // Section 6 left the dialog open (its export ran via the debug hook); the
  // backdrop would swallow the node click below.
  await page.locator('[data-testid="export-close-button"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="export-dialog"]') === null, null, { timeout: 30_000 });
  await page.locator(`.react-flow__node[data-id="${secondOutputId}"]`).click();
  await page.locator('[data-testid="output-name"]').fill('');
  const OUT_DUP_BASE = join(projectRoot, 'test-artifacts', 'exportsettings-dupnames.jpg');
  const OUT_DUP_1 = join(projectRoot, 'test-artifacts', 'exportsettings-dupnames-main.jpg');
  const OUT_DUP_2 = join(projectRoot, 'test-artifacts', 'exportsettings-dupnames-main-2.jpg');
  for (const p of [OUT_DUP_BASE, OUT_DUP_1, OUT_DUP_2]) if (existsSync(p)) unlinkSync(p);
  await page.evaluate(
    ([base, opts]) => window.__debug.exportOutputsTo('all', base, opts),
    [OUT_DUP_BASE, { quality: 81, colorSpace: 'srgb' }]
  );
  await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
  const dupBatch = await page.evaluate(() => window.__debug.exportBatchState());
  check(
    'colliding output names export 2 files at 2 DISTINCT paths',
    dupBatch?.count === 2 && new Set(dupBatch.paths).size === 2,
    dupBatch
  );
  check('first colliding output file exists (…-main.jpg)', existsSync(OUT_DUP_1), existsSync(OUT_DUP_1));
  check('second colliding output file exists (…-main-2.jpg)', existsSync(OUT_DUP_2), existsSync(OUT_DUP_2));

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (9. output nodes are deletable while another remains, never the last):');
  await page.locator(`.react-flow__node[data-id="${secondOutputId}"]`).click();
  const deleteButton = page.locator('[data-testid="delete-node-button"]');
  check('a second output is deletable (button enabled)', await deleteButton.isEnabled(), await deleteButton.isEnabled());
  await deleteButton.click();
  const gAfterOutputDelete = await page.evaluate(() => window.__debug.graphState());
  check(
    'deleting the second output removes it and its feeding edge',
    !gAfterOutputDelete.nodes.some((n) => n.id === secondOutputId) &&
      !gAfterOutputDelete.edges.some((e) => e.target === secondOutputId),
    gAfterOutputDelete.nodes.filter((n) => n.kind === 'output').map((n) => n.id)
  );
  await page.locator('.react-flow__node[data-id="out"]').click();
  check('the LAST output is not deletable (button disabled)', !(await deleteButton.isEnabled()), await deleteButton.isEnabled());
  await page.keyboard.press('Backspace');
  const gAfterLastDelete = await page.evaluate(() => window.__debug.graphState());
  check(
    'Backspace on the last output is a no-op too (removeOpNode guard)',
    gAfterLastDelete.nodes.some((n) => n.id === 'out'),
    gAfterLastDelete.nodes.filter((n) => n.kind === 'output').map((n) => n.id)
  );

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (10. the dialog shows the values each output really uses):');
  {
    const ui = (id) => page.locator(`[data-testid="${id}"]`);
    const artifact = (name) => join(projectRoot, 'test-artifacts', `exportsettings-effective-${name}.jpg`);
    const KEYS = ['quality', 'maxdim', 'metadata', 'colorspace', 'sharpen'];
    const notes = async () =>
      Object.fromEntries(
        await Promise.all(KEYS.map(async (k) => [k, (await ui(`export-effective-${k}`).allTextContents())[0] ?? null]))
      );
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const none = { quality: null, maxdim: null, metadata: null, colorspace: null, sharpen: null };
    const exportOf = (id) => page.evaluate((n) => window.__debug.graphState().nodes.find((x) => x.id === n)?.export ?? null, id);
    const undoDepth = () => page.evaluate(() => window.__debug.historyState().past);
    const openDialog = async () => {
      await ui('export-button').click();
      await ui('export-dialog').waitFor({ timeout: 5_000 });
    };
    const closeDialog = async () => {
      await ui('export-close-button').click();
      await ui('export-dialog').waitFor({ state: 'detached', timeout: 5_000 });
    };
    /** Presses the dialog's own Export button; only the native save dialog is replaced. */
    const pressExport = async (path) => {
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, path);
      await ui('export-run-button').click();
      await page.waitForFunction(() => window.__debug.exportState().status === 'working', null, { timeout: 30_000 });
      await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
      return page.evaluate(() => window.__debug.exportState());
    };
    const exportWith = async (target, path, opts) => {
      await page.evaluate(([t, p, o]) => window.__debug.exportOutputsTo(t, p, o), [target, path, opts]);
      await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
    };
    const equalFiles = (a, b) => existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));
    const outFiles = ['all', 'all-main', 'all-web', 'ref-main', 'ref-main-none', 'web', 'ref-web', 'web-default', 'ref-web-default', 'warn', 'warn-all', 'warn-all-main', 'warn-all-web', 'clean', 'orphan', 'orphan-main', 'orphan-web'];
    for (const n of outFiles) if (existsSync(artifact(n))) unlinkSync(artifact(n));

    await ui('add-node-button').click();
    await ui('add-node-output').click();
    const webId = await page.evaluate(() => window.__debug.graphState().nodes.find((n) => n.kind === 'output' && n.id !== 'out').id);
    await page.locator(`.react-flow__node[data-id="${webId}"]`).click();
    await ui('output-name').fill('web');
    await page.evaluate((id) => window.__debug.connectEdge('in', id), webId);
    const webOverrides = { futureKey: { v: 1 }, quality: 40, maxDim: 640, metadata: 'none', colorSpace: 'p3', sharpen: 'high' };
    await page.evaluate(([id, o]) => window.__debug.setExportOverrides(id, o), [webId, webOverrides]);
    const webBefore = await exportOf(webId);

    await openDialog();
    await ui('export-output-target').selectOption('out');
    check('an output without overrides shows no effective value and no remove button', same(await notes(), none) && (await page.locator('[data-testid^="export-clear-override-"]').count()) === 0, await notes());
    await setNumber(ui('export-quality'), 95);
    await ui('export-maxdim').fill('900');
    await chooseSegment(ui('export-metadata'), 'all');
    await chooseSegment(ui('export-colorspace'), 'srgb');
    await chooseSegment(ui('export-sharpen'), 'low');

    await ui('export-output-target').selectOption(webId);
    const expectedNotes = {
      quality: '→ 40 (output setting)',
      maxdim: '→ 640 px (output setting)',
      metadata: '→ none (output setting)',
      colorspace: '→ Display P3 (output setting)',
      sharpen: '→ high (output setting)',
    };
    check('every overridden row shows the value the output really uses', same(await notes(), expectedNotes), await notes());
    const defaultsShown = async () => ({
      quality: await readNumberText(ui('export-quality')),
      maxDim: await ui('export-maxdim').inputValue(),
      metadata: await readSegment(ui('export-metadata')),
      colorSpace: await readSegment(ui('export-colorspace')),
      sharpen: await readSegment(ui('export-sharpen')),
    });
    check(
      'the fields still show the defaults, not the overrides',
      same(await defaultsShown(), { quality: '95', maxDim: '900', metadata: 'all', colorSpace: 'srgb', sharpen: 'low' }),
      await defaultsShown()
    );
    const depthBeforeDefaults = await undoDepth();
    await setNumber(ui('export-quality'), 77);
    await chooseSegment(ui('export-sharpen'), 'standard');
    check(
      'changing a default leaves the overrides, the shown effective values and the undo history alone',
      same(await notes(), expectedNotes) && same(await exportOf(webId), webBefore) && (await undoDepth()) === depthBeforeDefaults,
      { notes: await notes(), node: await exportOf(webId) }
    );
    await setNumber(ui('export-quality'), 95);
    await chooseSegment(ui('export-sharpen'), 'low');

    await ui('export-output-target').selectOption('all');
    const row = async (id) => page.locator(`[data-testid="export-effective-row-${id}"] :is(th, td)`).allTextContents();
    check(
      '"All outputs" lists the effective values of each output, marking the overridden ones',
      same(await row('out'), ['main', '95', '900 px', 'all', 'sRGB', 'low']) &&
        same(await row(webId), ['web', '→ 40', '→ 640 px', '→ none', '→ Display P3', '→ high']),
      { main: await row('out'), web: await row(webId) }
    );
    check('"All outputs" shows no per-row override note', same(await notes(), none), await notes());

    // The files the Export button writes. The references name every value explicitly, so equal
    // bytes mean the dialog's values (sharpen included) and the overrides both reached the encoder.
    const allState = await pressExport(artifact('all'));
    const mainDefaults = { quality: 95, maxDim: 900, metadata: 'all', colorSpace: 'srgb', sharpen: 'low' };
    await exportWith('out', artifact('ref-main'), mainDefaults);
    await exportWith('out', artifact('ref-main-none'), { ...mainDefaults, sharpen: 'none' });
    check('the Export button writes both outputs', allState.status === 'idle' && existsSync(artifact('all-main')) && existsSync(artifact('all-web')), allState);
    check(
      "main's file uses the dialog's defaults, sharpen included",
      equalFiles(artifact('all-main'), artifact('ref-main')) && !equalFiles(artifact('all-main'), artifact('ref-main-none')),
      { main: statSync(artifact('all-main')).size, ref: statSync(artifact('ref-main')).size, unsharpened: statSync(artifact('ref-main-none')).size }
    );
    const webMetaAll = await sharp(artifact('all-web')).metadata();
    check(
      "web's file uses its effective long edge, metadata and color space",
      Math.max(webMetaAll.width, webMetaAll.height) === 640 && !webMetaAll.exif && !!webMetaAll.icc?.equals(metaP3.icc),
      { width: webMetaAll.width, height: webMetaAll.height, exif: !!webMetaAll.exif }
    );

    // --- removing an override ---
    await ui('export-output-target').selectOption(webId);
    const { quality: _quality, ...withoutQuality } = webBefore;
    const depthBeforeClear = await undoDepth();
    await ui('export-clear-override-quality').click();
    check(
      'removing the quality override keeps every other key, the unknown one included',
      same(await exportOf(webId), withoutQuality) && same(await notes(), { ...expectedNotes, quality: null }),
      { node: await exportOf(webId), notes: await notes() }
    );
    check('removing it is one undo entry', (await undoDepth()) === depthBeforeClear + 1, await undoDepth());
    const webDefaultState = await pressExport(artifact('web-default'));
    // the reference: no overrides at all, the values the dialog showed given explicitly
    await page.evaluate((id) => window.__debug.setExportOverrides(id, {}), webId);
    const webValues = { maxDim: 640, metadata: 'none', colorSpace: 'p3', sharpen: 'high' };
    await exportWith(webId, artifact('ref-web-default'), { ...webValues, quality: 95 });
    await exportWith(webId, artifact('ref-web'), { ...webValues, quality: 40 });
    check(
      "after the removal the file uses the default quality (95), before it web's own (40)",
      webDefaultState.status === 'idle' &&
        equalFiles(artifact('web-default'), artifact('ref-web-default')) &&
        equalFiles(artifact('all-web'), artifact('ref-web')) &&
        !equalFiles(artifact('ref-web'), artifact('ref-web-default')),
      { state: webDefaultState, removed: statSync(artifact('web-default')).size, own: statSync(artifact('all-web')).size }
    );
    await page.keyboard.press('Meta+z'); // the reference's setExportOverrides
    await page.waitForFunction(([id, d]) => window.__debug.historyState().past === d && window.__debug.graphState().nodes.some((n) => n.id === id && n.export), [webId, depthBeforeClear + 1], { timeout: 5_000 });
    await page.keyboard.press('Meta+z');
    await page.waitForFunction((d) => window.__debug.historyState().past === d, depthBeforeClear, { timeout: 5_000 });
    check('one undo brings the override back, with the dialog open', same(await exportOf(webId), webBefore) && same(await notes(), expectedNotes), {
      node: await exportOf(webId),
      notes: await notes(),
    });
    for (const [name, key] of [['maxdim', 'maxDim'], ['metadata', 'metadata'], ['colorspace', 'colorSpace'], ['sharpen', 'sharpen']]) {
      await ui(`export-clear-override-${name}`).click();
      const { [key]: _removed, ...rest } = webBefore;
      const removed = await exportOf(webId);
      await page.keyboard.press('Meta+z');
      await page.waitForFunction((d) => window.__debug.historyState().past === d, depthBeforeClear, { timeout: 5_000 }).catch(() => {});
      check(`removing the ${key} override drops only that key, and one undo restores it`, same(removed, rest) && same(await exportOf(webId), webBefore), {
        removed,
        restored: await exportOf(webId),
      });
    }

    // --- sharpen in presets, unknown preset keys ---
    await ui('export-preset-name').fill('sharp-web');
    await ui('export-save-preset').click();
    await page.waitForFunction(() => window.__debug.settingsState().exportPresets.some((p) => p.name === 'sharp-web'), null, { timeout: 30_000 });
    const presetOnDisk = (name) => JSON.parse(readFileSync(settingsPath, 'utf8')).exportPresets.find((p) => p.name === name);
    check("a preset saves the default sharpen ('low'), not the chosen output's override ('high')", presetOnDisk('sharp-web')?.sharpen === 'low' && presetOnDisk('sharp-web')?.quality === 95, presetOnDisk('sharp-web'));
    await page.evaluate(async () => {
      const presets = window.__debug.settingsState().exportPresets;
      await window.__debug.updateSettings({
        exportPresets: [...presets, { name: 'old', quality: 60, maxDim: null, metadata: 'all', colorSpace: 'srgb', futureKey: 7 }],
      });
    });
    await chooseSegment(ui('export-sharpen'), 'high');
    await ui('export-preset').selectOption('old');
    check("applying an old preset without sharpen sets 'none'", (await readSegment(ui('export-sharpen'))) === 'none', await readSegment(ui('export-sharpen')));
    await ui('export-preset').selectOption('sharp-web');
    check("applying a preset restores its sharpen ('low')", (await readSegment(ui('export-sharpen'))) === 'low', await readSegment(ui('export-sharpen')));
    await ui('export-preset-name').fill('old');
    await ui('export-save-preset').click();
    await page.waitForFunction(() => window.__debug.settingsState().exportPresets.find((p) => p.name === 'old')?.sharpen === 'low', null, { timeout: 30_000 });
    check('saving over a preset keeps the key this build does not know', presetOnDisk('old')?.futureKey === 7 && presetOnDisk('old')?.quality === 95, presetOnDisk('old'));
    await closeDialog();

    // --- the Inspector's Sharpen override ---
    await page.evaluate(([id, o]) => window.__debug.setExportOverrides(id, o), [webId, { quality: 40, futureKey: { v: 1 } }]);
    await page.locator(`.react-flow__node[data-id="${webId}"]`).click();
    const sharpenToggle = ui('export-override-sharpen-enabled');
    check('the Inspector has a Sharpen override, off while the output inherits', !(await isChecked(sharpenToggle)) && (await ui('export-override-sharpen').count()) === 0, null);
    await setChecked(sharpenToggle, true);
    const pinned = await exportOf(webId);
    // 'low': what the dialog's last export above used
    check('turning it on pins the default (low) and keeps the other keys', pinned?.sharpen === 'low' && pinned?.quality === 40 && pinned?.futureKey?.v === 1, pinned);
    await ui('export-override-sharpen').scrollIntoViewIfNeeded();
    await ui('export-override-sharpen').selectOption('standard');
    check("choosing 'standard' lands on the node", (await exportOf(webId))?.sharpen === 'standard' && (await exportOf(webId))?.futureKey?.v === 1, await exportOf(webId));
    await openDialog();
    await ui('export-output-target').selectOption(webId);
    check('the dialog shows the Inspector override', (await notes()).sharpen === '→ standard (output setting)', await notes());
    await closeDialog();
    await setChecked(sharpenToggle, false);
    const afterOff = await exportOf(webId);
    check('turning it off removes only sharpen', afterOff && !('sharpen' in afterOff) && afterOff.quality === 40 && afterOff.futureKey?.v === 1, afterOff);

    // --- warnings of a single export ---
    await page.locator('.react-flow__node[data-id="out"]').click();
    await ui('add-node-button').click();
    await ui('add-node-denoise').click();
    const denoiseId = await page.evaluate(() => window.__debug.graphState().nodes.at(-1).id);
    // no consent and no model in this run's userData: the export leaves the node out and says so
    await page.evaluate((id) => window.__debug.setDenoiseStrength(id, 100), denoiseId);
    const WARNING = 'denoise node bypassed — model not downloaded (grant consent in the Inspector, then export again)';
    await openDialog();
    await ui('export-output-target').selectOption('out');
    await ui('export-maxdim').fill('640');
    const warnState = await pressExport(artifact('warn'));
    const warningTexts = () => page.locator('[data-testid="export-warnings"] li').allTextContents();
    check('a single export shows its warning in the dialog', warnState.status === 'idle' && existsSync(artifact('warn')) && same(await warningTexts(), [WARNING]), { warnState, warnings: await warningTexts() });
    const readable = await page.locator('[data-testid="export-warnings"]').evaluate((el) => {
      const dialog = el.closest('[role="dialog"]').getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return { clipped: [el, ...el.querySelectorAll('li')].some((n) => n.scrollWidth > n.clientWidth + 1), inView: box.top >= dialog.top - 1 && box.bottom <= dialog.bottom + 1 };
    });
    check('the warning is readable in full: not clipped, inside the dialog', !readable.clipped && readable.inView, readable);
    await ui('export-output-target').selectOption('all');
    await pressExport(artifact('warn-all'));
    check('with several outputs each warning names its output', (await warningTexts()).length > 0 && (await warningTexts()).includes(`main: ${WARNING}`) && (await warningTexts()).every((w) => /^(main|web): /.test(w)), await warningTexts());
    await page.evaluate((id) => window.__debug.setDenoiseStrength(id, 0), denoiseId);
    await ui('export-output-target').selectOption('out');
    await pressExport(artifact('clean'));
    check('the next export without a warning clears the list', (await ui('export-warnings').count()) === 0, await warningTexts());
    await closeDialog();

    // --- the chosen output disappears under the open dialog ---
    await page.evaluate(() => window.__storeForVerify.getState().duplicateOutput());
    const copyId = await page.evaluate(() => window.__storeForVerify.getState().activeOutputId);
    await openDialog();
    check('the dialog starts at the new copy', (await ui('export-output-target').inputValue()) === copyId && copyId !== 'out' && copyId !== webId, copyId);
    await page.keyboard.press('Meta+z');
    await page.waitForFunction((id) => !window.__debug.graphState().nodes.some((n) => n.id === id), copyId, { timeout: 5_000 });
    const shown = await ui('export-output-target').inputValue();
    await ui('export-maxdim').fill('640');
    const orphanState = await pressExport(artifact('orphan')).catch((err) => String(err));
    check('undoing the chosen output: the row shows one that exists, and Export writes a file', ['out', webId].includes(shown) && orphanState.status === 'idle' && existsSync(artifact('orphan')), { shown, orphanState });

    // --- the keyboard while an export runs ---
    await page.evaluate(() => window.__debug.updateSettings({ autosaveSidecar: false }));
    await page.evaluate(() => window.__debug.updateNodeParam('dev', 'basic.ev', 0.61));
    const running = () =>
      page.evaluate(() => {
        const s = window.__storeForVerify.getState();
        return { status: s.exportStatus, dialog: document.querySelector('[data-testid="export-dialog"]') !== null, undo: s.undoStack.undo.length, dirty: s.graphDirty };
      });
    const beforeKeys = await running();
    await ui('export-output-target').selectOption('all');
    await ui('export-maxdim').fill('');
    await ui('export-run-button').click(); // the save dialog still answers with the last path
    await page.waitForFunction(() => window.__debug.exportState().status === 'working', null, { timeout: 10_000 });
    for (const key of ['Escape', 'Meta+z', 'Meta+s']) await page.keyboard.press(key);
    await page.waitForTimeout(200);
    const duringKeys = await running();
    check('during an export Esc, ⌘Z and ⌘S do nothing', duringKeys.status === 'working' && same(duringKeys, { ...beforeKeys, status: 'working' }), { beforeKeys, duringKeys });
    await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
    if ((await ui('export-dialog').count()) === 1) {
      await page.keyboard.press('Meta+s');
      await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 10_000 }).catch(() => {});
      await page.keyboard.press('Meta+z');
      await page.waitForFunction((n) => window.__storeForVerify.getState().undoStack.undo.length === n, beforeKeys.undo - 1, { timeout: 5_000 }).catch(() => {});
      const afterKeys = await running();
      check('after it ⌘S and ⌘Z act again', afterKeys.undo === beforeKeys.undo - 1, afterKeys);
      await page.keyboard.press('Escape');
    }
    check('…and Esc closes the dialog', (await ui('export-dialog').count()) === 0, null);
    await page.evaluate(() => window.__debug.updateSettings({ autosaveSidecar: true }));
  }

  // ---------------------------------------------------------------------
  console.log('verify-exportsettings (11. the defaults of the last export are kept, unexported changes are not):');
  {
    const artifact = (name) => join(projectRoot, 'test-artifacts', `exportsettings-kept-${name}`);
    for (const f of ['a.jpg', 'b.jpg', 'lut.cube']) if (existsSync(artifact(f))) unlinkSync(artifact(f));
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const stored = () => JSON.parse(readFileSync(settingsPath, 'utf8'));
    /** The dialog of `win`, with the values its rows show. */
    const dialogOf = (win) => {
      const ui = (id) => win.locator(`[data-testid="${id}"]`);
      return {
        ui,
        open: async () => {
          await ui('export-button').click();
          await ui('export-dialog').waitFor({ timeout: 5_000 });
        },
        close: async () => {
          await ui('export-close-button').click();
          await ui('export-dialog').waitFor({ state: 'detached', timeout: 5_000 });
        },
        set: async ([quality, maxDim, metadata, colorSpace, sharpen]) => {
          await setNumber(ui('export-quality'), Number(quality));
          await ui('export-maxdim').fill(maxDim);
          await chooseSegment(ui('export-metadata'), metadata);
          await chooseSegment(ui('export-colorspace'), colorSpace);
          await chooseSegment(ui('export-sharpen'), sharpen);
        },
        shown: async () => [
          await readNumberText(ui('export-quality')),
          await ui('export-maxdim').inputValue(),
          await readSegment(ui('export-metadata')),
          await readSegment(ui('export-colorspace')),
          await readSegment(ui('export-sharpen')),
        ],
      };
    };
    const saveDialogAnswers = (filePath) =>
      app.evaluate(({ dialog }, p) => {
        dialog.showSaveDialog = async () => (p === null ? { canceled: true, filePath: '' } : { canceled: false, filePath: p });
      }, filePath);
    const pressExport = async (path) => {
      await saveDialogAnswers(path);
      await page.locator('[data-testid="export-run-button"]').click();
      await page.waitForFunction(() => window.__debug.exportState().status === 'working', null, { timeout: 30_000 });
      await page.waitForFunction(() => window.__debug.exportState().status !== 'working', null, { timeout: 300_000 });
    };
    const d = dialogOf(page);

    // the chosen output overrides the quality: 33 must never become the default
    await page.evaluate(() => window.__debug.setExportOverrides('out', { quality: 33 }));
    const START = ['88', '1200', 'minimal', 'srgb', 'none'];
    await page.evaluate(() =>
      window.__debug.updateSettings({ export: { quality: 88, maxDim: 1200, metadata: 'minimal', colorSpace: 'srgb', sharpen: 'none', futureKey: { a: 1 } } })
    );
    const before = stored();
    const OTHER = ['52', '700', 'none', 'p3', 'high'];

    await d.open();
    check('the dialog starts from the stored defaults', same(await d.shown(), START), await d.shown());
    await d.set(OTHER);
    await d.close();
    await d.open();
    check('changed and closed without exporting: the next open shows the old values', same(await d.shown(), START) && same(stored(), before), await d.shown());

    await d.set(OTHER);
    await saveDialogAnswers(null);
    await d.ui('export-run-button').click();
    await page.waitForTimeout(500);
    check('the save dialog cancelled: nothing is stored', same(stored(), before) && (await page.evaluate(() => window.__debug.exportState().status)) === 'idle', stored().export);
    await saveDialogAnswers(artifact('lut.cube'));
    await d.ui('export-lut-button').click();
    await d.ui('export-lut-info').waitFor({ timeout: 60_000 });
    check('a LUT export stores nothing', same(stored(), before), stored().export);
    await d.close();

    await d.open();
    await d.ui('export-output-target').selectOption('out');
    await d.set(OTHER);
    await pressExport(artifact('a.jpg'));
    await d.close();
    await d.open();
    check('exported, closed, opened: the values of that export', same(await d.shown(), OTHER), await d.shown());
    check(
      "settings.json: the defaults, not the output's own quality; the format, the unknown keys and everything else as before",
      same(stored(), { ...before, export: { ...before.export, quality: 52, maxDim: 700, metadata: 'none', colorSpace: 'p3', sharpen: 'high' } }),
      { before: before.export, after: stored().export }
    );

    await page.evaluate(async () => {
      const presets = window.__debug.settingsState().exportPresets;
      await window.__debug.updateSettings({ exportPresets: [...presets, { name: 'kept', quality: 64, maxDim: 800, metadata: 'all', colorSpace: 'adobergb', sharpen: 'low' }] });
    });
    const PRESET = ['64', '800', 'all', 'adobergb', 'low'];
    await d.ui('export-preset').selectOption('kept');
    await pressExport(artifact('b.jpg'));
    await d.close();
    await d.open();
    check('exported with a preset chosen: its values stay', same(await d.shown(), PRESET), await d.shown());
    await d.set(OTHER);
    await d.close();

    await page.waitForFunction(() => !window.__debug.graphDirty(), null, { timeout: 30_000 });
    await app.close();
    const app2 = await electron.launch({ args: [projectRoot] });
    try {
      const page2 = await app2.firstWindow();
      page2.on('pageerror', (err) => pageErrors.push(String(err)));
      await page2.waitForSelector('.app-layout', { timeout: 15_000 });
      await page2.evaluate((p) => {
        void window.__openImageByPath(p);
      }, ARW_PATH);
      await page2.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });
      const d2 = dialogOf(page2);
      await d2.open();
      check('after a restart the dialog starts from the last export', same(await d2.shown(), PRESET), await d2.shown());
    } finally {
      await app2.close();
    }
  }

  check('no page errors across the exportsettings checks', pageErrors.length === 0, pageErrors);
} finally {
  await app.close().catch(() => {}); // section 11 closes it itself
  if (existsSync(SIDECAR)) unlinkSync(SIDECAR);
  if (ownUserData) rmSync(userDataDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
