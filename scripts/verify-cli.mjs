/**
 * Headless CLI renderer verify (ROADMAP "Headless CLI renderer" — the batch
 * half of the text-first workflow: `git pull` a photo repo, run the CLI, get
 * JPEGs). Unlike every other verify-*.mjs script, this one does NOT drive the
 * app through Playwright — it spawns the REAL CLI (`electron <projectRoot>
 * --render …`, main/index.ts's `isCliRenderMode`), a genuine windowless app
 * instance per invocation, exactly the way a user's terminal would. Fixture
 * sidecars/presets are hand-written schemaVersion-4 JSON (the wire shape —
 * see graphDoc.ts's serializeGraphDoc/parseGraphDoc: nodes carry `type`, not
 * `kind`; edges carry `from`/`to`, not `source`/`target`) rather than driven
 * through the UI, since nothing here needs the app open first.
 *
 * Isolation: every image the CLI touches is its OWN hardlink of the shared
 * test ARW (never the real file — sidecars land right next to it), and a
 * single userData temp dir (reused across every `--render` call in this
 * script, minted fresh unless the runner already assigned one) isolates
 * `<userData>/presets` for the --preset-by-name check.
 *
 * Checks:
 *  1. No sidecar → the default look (base curve + lens profile) renders:
 *     output exists, full resolution, and its pixels differ measurably from
 *     an explicit-identity-sidecar ("neutral") render of the same source —
 *     proving the defaults actually applied, not a pass-through. A sidecar
 *     (ev=1, written by this script) → output differs from the no-sidecar
 *     render.
 *  2. --preset by path applies on top of IDENTITY geometry (ignoring the
 *     image's own sidecar entirely, crop included) and differs from the
 *     default-look render; --preset by NAME resolves by slug against
 *     <userData>/presets too. --quality 60 is a smaller file than 95;
 *     --max-dim caps the long edge.
 *  3. Two good inputs in one invocation → two outputs, exit 0. One good +
 *     one missing file → the good one still lands, exit 1, the bad one
 *     reported (stderr in human mode; both `--json` NDJSON parses, one
 *     object with `output`, one with `error`).
 *  4. --output all on a two-output sidecar → suffixed files, one per output,
 *     with genuinely different pixels (the second output bypasses Develop).
 *  5b. --sharpen (docs/spec/features-next-2.md F): 'high' changes the
 *     file; an output node's own `export.sharpen` override ('none') beats
 *     --sharpen high (same bytes as a run without the flag); an unknown
 *     strength is bad usage (exit 2).
 *  7. Reproduction info (docs/spec/features-next-2.md H; docs/sidecar-spec.md
 *     §11): look files rendered to JPEG/PNG/TIFF carry one JSON object in
 *     XMP (namespace urn:silverbox:xmp:reproduction:1) whose lookHash equals
 *     `--look-hash` of the same file; two looks differing in one slider
 *     differ; the same look on two photos agrees; --json carries the same
 *     object; --output all (virtual copies) gives every file the photo's
 *     hash; minimal/none carry none; non-ASCII output names and paths never
 *     leak; an injected embedding failure still writes the file with its
 *     EXIF and a warning; `--look-hash` refuses photo-dependent looks; a
 *     TIFF reads back at 72 ppi (sips).
 *  8. Files a look refers to are loaded before the render (a LUT read from a
 *     slow disk is still in the file); a missing .cube and an unreadable
 *     sidecar each render with a warning, exit code unchanged.
 *  5. Windowless: a plain invocation completes cleanly — there is no way to
 *     assert invisibility from a script; this documents that main/index.ts's
 *     `headless` flag reuses the exact SILVERBOX_TEST windowless machinery
 *     the rest of the suite already runs on, just without requiring the env
 *     var.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import sharp from 'sharp';
import { seedLibraryDir } from './lib/testProject.mjs';

process.env.SILVERBOX_TEST = '1';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const SRC_ARW = process.env.SILVERBOX_TEST_ARW ?? 'test-assets/test.ARW';
const SRC_JPG = process.env.SILVERBOX_TEST_JPG ?? 'test-assets/test.JPG';
// round-11 decode-frame fix: 4552×3028 (raw_inset_crops-clamped), not the
// old too-large/off-origin 4624×3080 — see librawDecoder.ts's
// computeCropbox doc comment.
const FULL_WIDTH = 4552;
const FULL_HEIGHT = 3028;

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

const workDir = mkdtempSync(join(tmpdir(), 'silverbox-cli-verify-'));
const ownUserData = !process.env.SILVERBOX_USER_DATA;
const userDataDir = process.env.SILVERBOX_USER_DATA ?? mkdtempSync(join(tmpdir(), 'silverbox-cli-userdata-'));
// The visible library (docs/brief-bank/linked-looks-stage-e.md): the CLI's
// own preset resolution (readCliPresetText) now goes through the same
// dual-location presetsList()/presetRead() the GUI uses — without an
// isolated libraryDir, EVERY spawned --render call below would resolve it
// from the real ~/Silverbox/Library the moment it boots (seedLibraryDir's
// own doc comment). Only needed when this script owns userDataDir — a
// pooled run already has run-verify.mjs's own pre-seed.
if (ownUserData) seedLibraryDir(userDataDir);
const outDir = join(workDir, 'out');
mkdirSync(outDir, { recursive: true });

function link(name, src = SRC_ARW) {
  const dst = join(workDir, name);
  linkSync(src, dst);
  return dst;
}

let jpgLinked = null;
try {
  jpgLinked = link('smoke.JPG', SRC_JPG);
} catch {
  // some environments may lack the JPG fixture — the one check that wants it
  // (below) just skips itself.
}

const nowIso = () => new Date().toISOString();

/** schemaVersion-4 wire wrapper — the exact shape serializeGraphDoc writes. */
function graphWrapper(nodes, edges) {
  return { schemaVersion: 4, createdAt: nowIso(), updatedAt: nowIso(), graph: { nodes, edges } };
}

/** The default input->Develop->output chain, `develop` merged onto identity defaults (mergeDevelopParams fills the rest). */
function simpleLook(develop, inputExtra) {
  return {
    nodes: [
      { id: 'in', type: 'input', position: { x: 20, y: 60 }, ...inputExtra },
      { id: 'dev', type: 'Develop', position: { x: 220, y: 60 }, ...(develop ? { develop } : {}) },
      { id: 'out', type: 'output', position: { x: 420, y: 60 } },
    ],
    edges: [
      { id: 'e0', from: 'in', to: 'dev' },
      { id: 'e1', from: 'dev', to: 'out' },
    ],
  };
}

function writeSidecar(arwPath, { develop, inputExtra } = {}) {
  const { nodes, edges } = simpleLook(develop, inputExtra);
  writeFileSync(arwPath + '.silverbox.json', JSON.stringify(graphWrapper(nodes, edges), null, 2) + '\n');
}

/** A preset FILE: presetDoc.ts's wire shape — `look` embeds a whole schemaVersion-4 wrapper, not a bare graph. */
function writePresetFile(path, name, develop) {
  const { nodes, edges } = simpleLook(develop);
  const wrapper = { presetVersion: 1, name, createdAt: nowIso(), look: graphWrapper(nodes, edges) };
  writeFileSync(path, JSON.stringify(wrapper, null, 2) + '\n');
}

const ELECTRON_BIN = join(projectRoot, 'node_modules', '.bin', 'electron');

/** Spawn the real CLI. Returns {status, stdout, stderr}. */
function runCli(args, extraEnv = {}) {
  const result = spawnSync(ELECTRON_BIN, [projectRoot, '--render', ...args], {
    env: { ...process.env, SILVERBOX_USER_DATA: userDataDir, ...extraEnv },
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return result;
}

function expectedOutPath(inputPath, dir) {
  const stem = basename(inputPath).replace(/\.[^.]+$/, '');
  return join(dir, `${stem}.jpg`);
}

async function meanOf(path) {
  const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  const n = info.width * info.height * info.channels;
  for (let i = 0; i < n; i++) sum += data[i];
  return sum / n / 255;
}

/**
 * Raw decoded bytes — used for "these two renders actually differ" checks
 * instead of a mean-brightness threshold: two quite different looks (e.g. a
 * curve shift vs. a flat +1EV) can coincidentally land within a hair of the
 * same AVERAGE brightness while every pixel is different, so byte inequality
 * is the direct, unambiguous version of "pixels differ" the brief asks for.
 */
async function rawBytesOf(path) {
  return sharp(path).raw().toBuffer();
}

try {
  // =========================================================================
  console.log('verify-cli (1. no sidecar = default look; a sidecar changes the render):');
  const arwNoSidecar = link('nosidecar.ARW');
  const arwNeutral = link('neutral.ARW');
  writeSidecar(arwNeutral); // explicit identity look — a sidecar exists, so the fresh-open defaults never get injected (usedSidecar suppresses them)
  const arwWithSidecar = link('withsidecar.ARW');
  writeSidecar(arwWithSidecar, { develop: { basic: { ev: 1 } } });

  const r1 = runCli(['--out', outDir, arwNoSidecar]);
  check('no-sidecar render exits 0', r1.status === 0, { status: r1.status, stderr: r1.stderr });
  const outNoSidecar = expectedOutPath(arwNoSidecar, outDir);
  check('output file exists', existsSync(outNoSidecar), outNoSidecar);
  const metaNoSidecar = await sharp(outNoSidecar).metadata();
  check(
    `output is full resolution ${FULL_WIDTH}x${FULL_HEIGHT}`,
    metaNoSidecar.width === FULL_WIDTH && metaNoSidecar.height === FULL_HEIGHT,
    metaNoSidecar
  );

  const r1n = runCli(['--out', outDir, arwNeutral]);
  check('neutral (identity sidecar) render exits 0', r1n.status === 0, { status: r1n.status, stderr: r1n.stderr });
  const bytesNoSidecar = await rawBytesOf(outNoSidecar);
  const bytesNeutral = await rawBytesOf(expectedOutPath(arwNeutral, outDir));
  check(
    'default-look render differs from a neutral (identity) render — defaults actually applied',
    !bytesNoSidecar.equals(bytesNeutral),
    { sameBytes: bytesNoSidecar.equals(bytesNeutral) }
  );

  const r1s = runCli(['--out', outDir, arwWithSidecar]);
  check('with-sidecar (ev=1) render exits 0', r1s.status === 0, { status: r1s.status, stderr: r1s.stderr });
  const bytesWithSidecar = await rawBytesOf(expectedOutPath(arwWithSidecar, outDir));
  check(
    'a sidecar changes the render vs. the no-sidecar default-look render',
    !bytesWithSidecar.equals(bytesNoSidecar),
    { sameBytes: bytesWithSidecar.equals(bytesNoSidecar) }
  );

  if (jpgLinked) {
    const rJpg = runCli(['--out', outDir, jpgLinked]);
    check('a plain JPEG input renders too (no RAW-only assumption)', rJpg.status === 0 && existsSync(expectedOutPath(jpgLinked, outDir)), {
      status: rJpg.status,
      stderr: rJpg.stderr,
    });
  }

  // =========================================================================
  console.log('verify-cli (2. --preset by path/name, --quality, --max-dim):');
  const arwPreset = link('presettest.ARW');
  // a non-identity crop in the image's OWN sidecar — --preset must ignore it
  // entirely (identity geometry, per the CLI's documented preset semantics),
  // so a correct full-resolution output here is direct proof the sidecar's
  // geometry was never consulted.
  writeSidecar(arwPreset, {
    inputExtra: { geometry: { crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, angle: 0, orientation: { quarterTurns: 0, flipH: false } } },
  });
  const presetPath = join(workDir, 'cli-preset.json');
  writePresetFile(presetPath, 'CLI preset (by path)', { basic: { ev: -2 } });

  const r2 = runCli(['--out', outDir, '--preset', presetPath, arwPreset]);
  check('--preset by path exits 0', r2.status === 0, { status: r2.status, stderr: r2.stderr });
  const outPreset = expectedOutPath(arwPreset, outDir);
  const metaPreset = await sharp(outPreset).metadata();
  check(
    "--preset ignores the image's own sidecar geometry (full resolution, not the sidecar's crop)",
    metaPreset.width === FULL_WIDTH && metaPreset.height === FULL_HEIGHT,
    metaPreset
  );
  const bytesPreset = await rawBytesOf(outPreset);
  check('--preset render differs from the default-look render', !bytesPreset.equals(bytesNoSidecar), {
    sameBytes: bytesPreset.equals(bytesNoSidecar),
  });

  // --preset by NAME: a preset file living under <userData>/presets, looked
  // up by SLUG (its filename stem) rather than by path — exercises the
  // fallback half of readCliPresetText's two-way lookup (name, then slug).
  mkdirSync(join(userDataDir, 'presets'), { recursive: true });
  writePresetFile(join(userDataDir, 'presets', 'cli-name-preset.json'), 'A Totally Different Display Name', {
    basic: { ev: -2 },
  });
  const arwPresetByName = link('presetbyname.ARW');
  const r2n = runCli(['--out', outDir, '--preset', 'cli-name-preset', arwPresetByName]);
  check('--preset by name (slug fallback) exits 0', r2n.status === 0, { status: r2n.status, stderr: r2n.stderr });
  const meanPreset = await meanOf(outPreset);
  const meanPresetByName = await meanOf(expectedOutPath(arwPresetByName, outDir));
  check('--preset by name applied the same look as by path', Math.abs(meanPresetByName - meanPreset) < 1 / 255, {
    meanPresetByName,
    meanPreset,
  });

  const arwQLow = link('qlow.ARW');
  const arwQHigh = link('qhigh.ARW');
  const rQLow = runCli(['--out', outDir, '--quality', '60', arwQLow]);
  const rQHigh = runCli(['--out', outDir, '--quality', '95', arwQHigh]);
  check('--quality 60 exits 0', rQLow.status === 0, { status: rQLow.status, stderr: rQLow.stderr });
  check('--quality 95 exits 0', rQHigh.status === 0, { status: rQHigh.status, stderr: rQHigh.stderr });
  const sizeLow = statSync(expectedOutPath(arwQLow, outDir)).size;
  const sizeHigh = statSync(expectedOutPath(arwQHigh, outDir)).size;
  check('--quality 60 is a smaller file than --quality 95', sizeLow < sizeHigh, { sizeLow, sizeHigh });

  const arwMaxDim = link('maxdim.ARW');
  const rMaxDim = runCli(['--out', outDir, '--max-dim', '800', arwMaxDim]);
  check('--max-dim exits 0', rMaxDim.status === 0, { status: rMaxDim.status, stderr: rMaxDim.stderr });
  const metaMaxDim = await sharp(expectedOutPath(arwMaxDim, outDir)).metadata();
  check('--max-dim 800 caps the long edge at 800', Math.max(metaMaxDim.width, metaMaxDim.height) === 800, metaMaxDim);

  // =========================================================================
  console.log('verify-cli (3. multiple inputs; continues past a failure):');
  const arwTwoA = link('two-a.ARW');
  const arwTwoB = link('two-b.ARW');
  const r3 = runCli(['--out', outDir, arwTwoA, arwTwoB]);
  check('two good inputs exit 0', r3.status === 0, { status: r3.status, stdout: r3.stdout, stderr: r3.stderr });
  check('both outputs land', existsSync(expectedOutPath(arwTwoA, outDir)) && existsSync(expectedOutPath(arwTwoB, outDir)), {
    a: existsSync(expectedOutPath(arwTwoA, outDir)),
    b: existsSync(expectedOutPath(arwTwoB, outDir)),
  });

  const arwGoodHuman = link('good-human.ARW');
  const missingHuman = join(workDir, 'missing-human.ARW'); // deliberately never linked
  const r3h = runCli(['--out', outDir, arwGoodHuman, missingHuman]);
  check('good + missing exits 1 (not 0, not a hard crash)', r3h.status === 1, { status: r3h.status, stdout: r3h.stdout, stderr: r3h.stderr });
  check('the good file still lands', existsSync(expectedOutPath(arwGoodHuman, outDir)), expectedOutPath(arwGoodHuman, outDir));
  check("the missing file's error is reported on stderr (human mode)", r3h.stderr.includes(missingHuman), r3h.stderr);

  const arwGoodJson = link('good-json.ARW');
  const missingJson = join(workDir, 'missing-json.ARW');
  const r3j = runCli(['--out', outDir, '--json', arwGoodJson, missingJson]);
  check('good + missing under --json also exits 1', r3j.status === 1, { status: r3j.status, stdout: r3j.stdout });
  const jsonLines = r3j.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    });
  check('every non-empty stdout line under --json parses as JSON (NDJSON)', jsonLines.every((l) => l !== null), r3j.stdout);
  const successLine = jsonLines.find((l) => l?.input === arwGoodJson);
  const errorLine = jsonLines.find((l) => l?.input === missingJson);
  check(
    'NDJSON carries a success object ({input,output,width,height,bytes,ms})',
    !!successLine && typeof successLine.output === 'string' && typeof successLine.width === 'number' && typeof successLine.bytes === 'number',
    successLine
  );
  check('NDJSON carries an error object ({input,error}) for the missing file', !!errorLine && typeof errorLine.error === 'string', errorLine);

  // =========================================================================
  console.log("verify-cli (4. --output all: two-output sidecar → suffixed files):");
  const arwAllOutputs = link('alloutputs.ARW');
  // ev=1 on the Develop node is NOT optional here: an all-default Develop
  // node is itself an identity pass-through (engine invariant), which would
  // make 'main' (in->dev->out) bit-identical to 'web' (in->out2, bypassing
  // dev) and defeat the "pixels differ" check below.
  writeSidecar(arwAllOutputs, { develop: { basic: { ev: 1 } } });
  // …then hand-append a second output wired straight off input (bypassing
  // Develop), same trick verify-exportsettings.mjs uses to guarantee the two
  // outputs' pixels actually differ.
  {
    const sidecarPath = arwAllOutputs + '.silverbox.json';
    const doc = JSON.parse(readFileSync(sidecarPath, 'utf8'));
    doc.graph.nodes.push({ id: 'out2', type: 'output', position: { x: 420, y: 160 }, name: 'web' });
    doc.graph.edges.push({ id: 'e2', from: 'in', to: 'out2' });
    writeFileSync(sidecarPath, JSON.stringify(doc, null, 2) + '\n');
  }
  const r4 = runCli(['--out', outDir, '--output', 'all', arwAllOutputs]);
  check('--output all exits 0', r4.status === 0, { status: r4.status, stderr: r4.stderr });
  const outMain = join(outDir, 'alloutputs-main.jpg');
  const outWeb = join(outDir, 'alloutputs-web.jpg');
  check('both suffixed files land (…-main.jpg, …-web.jpg)', existsSync(outMain) && existsSync(outWeb), {
    main: existsSync(outMain),
    web: existsSync(outWeb),
  });
  check('the unsuffixed base path was never written (both outputs got a suffix)', !existsSync(join(outDir, 'alloutputs.jpg')), existsSync(join(outDir, 'alloutputs.jpg')));
  const meanMain = await meanOf(outMain);
  const meanWeb = await meanOf(outWeb);
  check("the two outputs' pixels differ (the second bypasses Develop)", Math.abs(meanMain - meanWeb) > 0.01, { meanMain, meanWeb });

  // =========================================================================
  console.log('verify-cli (5. per-output export overrides: sidecar `export` on an output node wins over CLI flags, field by field):');
  // Same two-output shape as check 4 (main via Develop ev=1, web bypassing
  // it), but 'web' additionally carries an `export` override (q60/1024px) —
  // the exact wire shape graphDoc.ts's serializeGraphDoc writes (see that
  // file's KNOWN_NODE_KEYS/sanitizeExportOverrides).
  const arwOverride = link('exportoverride.ARW');
  writeSidecar(arwOverride, { develop: { basic: { ev: 1 } } });
  {
    const sidecarPath = arwOverride + '.silverbox.json';
    const doc = JSON.parse(readFileSync(sidecarPath, 'utf8'));
    doc.graph.nodes.push({
      id: 'out2',
      type: 'output',
      position: { x: 420, y: 160 },
      name: 'web',
      export: { quality: 60, maxDim: 1024 },
    });
    doc.graph.edges.push({ id: 'e2', from: 'in', to: 'out2' });
    writeFileSync(sidecarPath, JSON.stringify(doc, null, 2) + '\n');
  }
  // --quality 90 --max-dim 2000 is the CLI's fallback for whichever output
  // does NOT override a field; 'web' overrides both, 'main' overrides neither.
  const rOvr = runCli(['--out', outDir, '--output', 'all', '--quality', '90', '--max-dim', '2000', arwOverride]);
  check('--output all with a per-output export override exits 0', rOvr.status === 0, { status: rOvr.status, stderr: rOvr.stderr });
  const outOvrMain = join(outDir, 'exportoverride-main.jpg');
  const outOvrWeb = join(outDir, 'exportoverride-web.jpg');
  check('both suffixed files land', existsSync(outOvrMain) && existsSync(outOvrWeb), {
    main: existsSync(outOvrMain),
    web: existsSync(outOvrWeb),
  });
  const metaOvrMain = await sharp(outOvrMain).metadata();
  const metaOvrWeb = await sharp(outOvrWeb).metadata();
  check(
    "main (no override) honors the CLI's --max-dim 2000 fallback",
    Math.max(metaOvrMain.width, metaOvrMain.height) === 2000,
    metaOvrMain
  );
  check(
    "web's own export.maxDim:1024 override wins over --max-dim 2000",
    Math.max(metaOvrWeb.width, metaOvrWeb.height) === 1024,
    metaOvrWeb
  );

  // Isolate the QUALITY half of the override at matching dims: a baseline
  // sidecar with the identical graph but NO export override on 'web', run
  // with the same --quality 90 --max-dim 1024 (so both land at 1024px,
  // removing the dims confound) — web's override (q60) must be a smaller
  // file than the CLI's own --quality 90 fallback at the same resolution.
  const arwOverrideBaseline = link('exportoverride-baseline.ARW');
  writeSidecar(arwOverrideBaseline, { develop: { basic: { ev: 1 } } });
  {
    const sidecarPath = arwOverrideBaseline + '.silverbox.json';
    const doc = JSON.parse(readFileSync(sidecarPath, 'utf8'));
    doc.graph.nodes.push({ id: 'out2', type: 'output', position: { x: 420, y: 160 }, name: 'web' });
    doc.graph.edges.push({ id: 'e2', from: 'in', to: 'out2' });
    writeFileSync(sidecarPath, JSON.stringify(doc, null, 2) + '\n');
  }
  const rBaseline = runCli(['--out', outDir, '--output', 'all', '--quality', '90', '--max-dim', '1024', arwOverrideBaseline]);
  check('baseline (no override) run exits 0', rBaseline.status === 0, { status: rBaseline.status, stderr: rBaseline.stderr });
  const outBaselineWeb = join(outDir, 'exportoverride-baseline-web.jpg');
  const sizeOverrideQ60 = statSync(outOvrWeb).size;
  const sizeBaselineQ90 = statSync(outBaselineWeb).size;
  check(
    "web's override quality:60 is a smaller file than the CLI's --quality 90 fallback at the SAME 1024px dims",
    sizeOverrideQ60 < sizeBaselineQ90,
    { sizeOverrideQ60, sizeBaselineQ90 }
  );

  // =========================================================================
  console.log('verify-cli (5b. --sharpen, and an output override beating it):');
  {
    const sharpenDoc = (path, exportOverride) => {
      writeSidecar(path, { develop: { basic: { ev: 0.5 } } });
      const sidecarPath = path + '.silverbox.json';
      const doc = JSON.parse(readFileSync(sidecarPath, 'utf8'));
      const out = doc.graph.nodes.find((n) => n.type === 'output');
      if (exportOverride) out.export = exportOverride;
      writeFileSync(sidecarPath, JSON.stringify(doc, null, 2) + '\n');
    };
    const arwPlain = link('sharpen-plain.ARW');
    const arwHigh = link('sharpen-high.ARW');
    const arwOvr = link('sharpen-override.ARW');
    sharpenDoc(arwPlain, null);
    sharpenDoc(arwHigh, null);
    sharpenDoc(arwOvr, { sharpen: 'none' });
    // --metadata minimal: the override's sidecar is a different look (its
    // output node carries `export`), so under 'all' its file would rightly
    // carry a different look hash (spec H) — 'minimal' keeps the whole-file
    // byte comparison about the encode alone.
    const rPlain = runCli(['--out', outDir, '--max-dim', '1024', '--metadata', 'minimal', arwPlain]);
    const rHigh = runCli(['--out', outDir, '--max-dim', '1024', '--metadata', 'minimal', '--sharpen', 'high', arwHigh]);
    const rOvr = runCli(['--out', outDir, '--max-dim', '1024', '--metadata', 'minimal', '--sharpen', 'high', arwOvr]);
    for (const [name, r] of [['no --sharpen', rPlain], ['--sharpen high', rHigh], ["--sharpen high + override 'none'", rOvr]]) {
      check(`${name} exits 0`, r.status === 0, { status: r.status, stderr: r.stderr });
    }
    const bytesPlain = readFileSync(expectedOutPath(arwPlain, outDir));
    const bytesHigh = readFileSync(expectedOutPath(arwHigh, outDir));
    const bytesOvr = readFileSync(expectedOutPath(arwOvr, outDir));
    check('--sharpen high writes a different file than no --sharpen', Buffer.compare(bytesPlain, bytesHigh) !== 0, {
      plain: bytesPlain.length,
      high: bytesHigh.length,
    });
    check("an output override export.sharpen:'none' beats --sharpen high (same bytes as no --sharpen)", Buffer.compare(bytesPlain, bytesOvr) === 0, {
      plain: bytesPlain.length,
      override: bytesOvr.length,
    });
    const rBad = runCli(['--out', outDir, '--sharpen', 'max', arwPlain]);
    check('--sharpen max is bad usage (exit 2)', rBad.status === 2 && /--sharpen must be none\|low\|standard\|high/.test(rBad.stderr), {
      status: rBad.status,
      stderr: rBad.stderr,
    });
  }

  // =========================================================================
  console.log('verify-cli (7. reproduction info in exported files, --look-hash):');
  {
    const projDir = join(workDir, 'ri-proj');
    const looksDir = join(projDir, 'looks');
    mkdirSync(looksDir, { recursive: true });
    const riOut = join(workDir, 'ri-out');
    for (const d of ['ri-out', 'ri-png', 'ri-tif', 'ri-minimal', 'ri-none', 'ri-fault']) mkdirSync(join(workDir, d), { recursive: true });
    for (const n of ['ri-a.ARW', 'ri-b.ARW', 'ri-c.ARW']) linkSync(SRC_ARW, join(projDir, n));
    const OUTPUT_NAME = 'Ünïcödé 出力';
    /** A project look file: explicit white balance (no as-shot placeholder), one exposure slider, a non-ASCII output name. */
    const writeLook = (name, photo, ev) => {
      const look = simpleLook({ basic: { temp: 5200, tint: 3, ev } });
      look.nodes.find((n) => n.id === 'out').name = OUTPUT_NAME;
      const path = join(looksDir, name);
      writeFileSync(path, JSON.stringify({ ...graphWrapper(look.nodes, look.edges), photo }, null, 2) + '\n');
      return path;
    };
    const lookA = writeLook('a.json', 'ri-a.ARW', 0.3);
    const lookB = writeLook('b.json', 'ri-b.ARW', 0.3); // the same look on another photo
    const lookC = writeLook('c.json', 'ri-c.ARW', 0.4); // one slider differs
    const ndjson = (stdout) =>
      stdout
        .split('\n')
        .filter((l) => l.trim().startsWith('{'))
        .map((l) => JSON.parse(l));
    const unescapeXml = (t) => t.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const xmpText = async (path) => (await sharp(path).metadata()).xmp?.toString('utf8') ?? '';
    const reproFromFile = async (path) => {
      const m = /<silverbox:Reproduction>([^<]*)<\/silverbox:Reproduction>/.exec(await xmpText(path));
      return m ? unescapeXml(m[1]) : null;
    };
    const appVersion = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')).version;

    const rHash = runCli(['--look-hash', '--json', lookA, lookB, lookC]);
    check('--look-hash on three looks exits 0', rHash.status === 0, { status: rHash.status, stderr: rHash.stderr });
    const hashes = Object.fromEntries(ndjson(rHash.stdout).map((l) => [l.input, l.lookHash]));
    check('--look-hash gives a 64-hex hash per look', [lookA, lookB, lookC].every((p) => /^[0-9a-f]{64}$/.test(hashes[p] ?? '')), hashes);
    const rHuman = runCli(['--look-hash', lookA]);
    check('--look-hash human output is "<hash>  <file>"', rHuman.status === 0 && rHuman.stdout.trim() === `${hashes[lookA]}  ${lookA}`, rHuman.stdout);

    const rJpeg = runCli(['--json', '--max-dim', '512', '--out', riOut, lookA, lookB, lookC]);
    check('rendering the three look files exits 0', rJpeg.status === 0, { status: rJpeg.status, stderr: rJpeg.stderr });
    const results = Object.fromEntries(ndjson(rJpeg.stdout).map((l) => [l.input, l]));
    const fileJson = {};
    for (const p of [lookA, lookB, lookC]) fileJson[p] = await reproFromFile(results[p]?.output ?? '');
    check(
      'each JPEG carries the reproduction JSON {appVersion,lookHash,baselineExposureEV,outputId}, keys in order',
      [lookA, lookB, lookC].every((p) => {
        const j = fileJson[p] && JSON.parse(fileJson[p]);
        return j && Object.keys(j).join(',') === 'appVersion,lookHash,baselineExposureEV,outputId' && j.outputId === 'out' && j.appVersion === appVersion && typeof j.baselineExposureEV === 'number';
      }),
      fileJson
    );
    check('the JSON is at most 2000 bytes', Object.values(fileJson).every((j) => j && Buffer.byteLength(j, 'utf8') <= 2000), fileJson);
    check(
      "each file's lookHash equals --look-hash of its look file",
      [lookA, lookB, lookC].every((p) => fileJson[p] && JSON.parse(fileJson[p]).lookHash === hashes[p]),
      { fileJson, hashes }
    );
    check('the same look on two photos gives the same hash', hashes[lookA] === hashes[lookB], hashes);
    check('two looks differing in one slider give different hashes', hashes[lookA] !== hashes[lookC], hashes);
    check(
      '--json carries the same object as the file',
      [lookA, lookB, lookC].every((p) => JSON.stringify(results[p]?.reproduction) === fileJson[p]),
      { results, fileJson }
    );
    const xmpA = await xmpText(results[lookA].output);
    check(
      'the XMP carries no output name, photo name or path',
      ![OUTPUT_NAME, 'Ünïcödé', '出力', 'ri-a', 'ri-proj', 'looks', workDir].some((s) => xmpA.includes(s)),
      xmpA
    );
    check('the JPEG still carries its EXIF', !!(await sharp(results[lookA].output).metadata()).exif, null);

    const pngOut = join(workDir, 'ri-png');
    const tifOut = join(workDir, 'ri-tif');
    const rPng = runCli(['--json', '--format', 'png', '--max-dim', '512', '--out', pngOut, lookA]);
    const rTif = runCli(['--json', '--format', 'tiff', '--max-dim', '512', '--out', tifOut, lookA]);
    check('PNG and TIFF renders exit 0', rPng.status === 0 && rTif.status === 0, { png: rPng.stderr, tif: rTif.stderr });
    const pngPath = join(pngOut, 'ri-a.png');
    const tifPath = join(tifOut, 'ri-a.tif');
    const pngRepro = await reproFromFile(pngPath);
    const tifRepro = await reproFromFile(tifPath);
    check('the PNG carries the same lookHash', pngRepro !== null && JSON.parse(pngRepro).lookHash === hashes[lookA], pngRepro);
    check('the TIFF carries the same lookHash', tifRepro !== null && JSON.parse(tifRepro).lookHash === hashes[lookA], tifRepro);
    const tifXmp = await xmpText(tifPath);
    check('the TIFF has it in the same packet as the camera properties', (tifXmp.match(/<x:xmpmeta/g) ?? []).length === 1 && tifXmp.includes('<tiff:Model>'), tifXmp);
    check('--json of PNG/TIFF carries it too', JSON.stringify(ndjson(rPng.stdout)[0]?.reproduction) === pngRepro && JSON.stringify(ndjson(rTif.stdout)[0]?.reproduction) === tifRepro, {
      png: rPng.stdout,
      tif: rTif.stdout,
    });
    const sips = spawnSync('sips', ['-g', 'dpiWidth', '-g', 'dpiHeight', tifPath], { encoding: 'utf8' });
    check('sips reads the TIFF at 72 ppi', /dpiWidth: 72\.0+/.test(sips.stdout) && /dpiHeight: 72\.0+/.test(sips.stdout), sips.stdout);

    for (const policy of ['minimal', 'none']) {
      const dir = join(workDir, `ri-${policy}`);
      const r = runCli(['--json', '--metadata', policy, '--max-dim', '512', '--out', dir, lookA]);
      const line = ndjson(r.stdout)[0];
      check(`--metadata ${policy}: written, no reproduction info in the file or in --json`, r.status === 0 && (await reproFromFile(join(dir, 'ri-a.jpg'))) === null && line && !('reproduction' in line), {
        status: r.status,
        line,
      });
    }

    const faultDir = join(workDir, 'ri-fault');
    const rFault = runCli(['--json', '--max-dim', '512', '--out', faultDir, lookA], { SILVERBOX_TEST_EXPORT_FAULT: 'reproduction' });
    const faultLine = ndjson(rFault.stdout)[0];
    const faultMeta = existsSync(join(faultDir, 'ri-a.jpg')) ? await sharp(join(faultDir, 'ri-a.jpg')).metadata() : null;
    check('an injected embedding failure still writes the file (exit 0)', rFault.status === 0 && faultMeta !== null, { status: rFault.status, stderr: rFault.stderr });
    check('…with its EXIF and without reproduction info', !!faultMeta?.exif && (await reproFromFile(join(faultDir, 'ri-a.jpg'))) === null, faultMeta?.exif?.length);
    check(
      '…and a warning in --json instead of a reproduction object',
      !!faultLine && !('reproduction' in faultLine) && (faultLine.warnings ?? []).some((w) => w.startsWith('reproduction info was not embedded')),
      faultLine
    );

    // --output all (virtual copies): every file carries the photo's one hash.
    const vcMain = await reproFromFile(join(outDir, 'alloutputs-main.jpg'));
    const vcWeb = await reproFromFile(join(outDir, 'alloutputs-web.jpg'));
    const [infoMain, infoWeb] = [vcMain, vcWeb].map((j) => JSON.parse(j ?? '{}'));
    check('--output all: both outputs carry the same lookHash (one document)', !!infoMain.lookHash && infoMain.lookHash === infoWeb.lookHash, { vcMain, vcWeb });
    check('…and each its own outputId, the id in the look file', infoMain.outputId === 'out' && infoWeb.outputId === 'out2', { vcMain, vcWeb });

    // Looks whose hash depends on the photo: an error, never a wrong value.
    const oldLook = join(looksDir, 'old.json');
    writeFileSync(
      oldLook,
      JSON.stringify({
        schemaVersion: 3,
        photo: 'ri-a.ARW',
        graph: {
          nodes: [
            { id: 'in', type: 'input', position: { x: 0, y: 0 }, geometry: { crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 10 } },
            { id: 'm', type: 'mask', position: { x: 1, y: 0 }, mask: { shapes: [{ type: 'radial', mode: 'add', cx: 0.3, cy: 0.6, radius: 0.2, feather: 0.5, invert: false }] } },
            { id: 'out', type: 'output', position: { x: 2, y: 0 } },
          ],
          edges: [
            { id: 'e0', from: 'in', to: 'm' },
            { id: 'e1', from: 'm', to: 'out' },
          ],
        },
      })
    );
    const placeholderLook = join(looksDir, 'asshot.json');
    {
      const look = simpleLook({ basic: { ev: 0.3 } });
      writeFileSync(placeholderLook, JSON.stringify({ ...graphWrapper(look.nodes, look.edges), photo: 'ri-a.ARW' }));
    }
    const rRefuse = runCli(['--look-hash', '--json', oldLook, placeholderLook, lookA]);
    const refuse = Object.fromEntries(ndjson(rRefuse.stdout).map((l) => [l.input, l]));
    check('--look-hash exits 1 when a look cannot be hashed (the rest still reported)', rRefuse.status === 1 && refuse[lookA]?.lookHash === hashes[lookA], {
      status: rRefuse.status,
      stdout: rRefuse.stdout,
    });
    check("a pre-v4 look needing the photo's dimensions is an error, not a hash", /photo's dimensions/.test(refuse[oldLook]?.error ?? ''), refuse[oldLook]);
    check('a look at the as-shot white balance placeholder is an error, not a hash', /as-shot placeholder/.test(refuse[placeholderLook]?.error ?? ''), refuse[placeholderLook]);
  }

  // =========================================================================
  console.log('verify-cli (8. referenced files are loaded before the render; unreadable looks warn):');
  if (!jpgLinked) {
    console.log('  SKIP  no test JPEG');
  } else {
    // A slow disk for .cube files (main's test-mode SILVERBOX_TEST_SLOW_READ):
    // the render must wait for the LUT instead of rendering without it.
    const slow = { SILVERBOX_TEST_SLOW_READ: '.cube:2500' };
    const cliOut = join(workDir, 'refs-out');
    mkdirSync(cliOut, { recursive: true });
    const invertCube = join(workDir, 'invert.cube');
    const rows = [];
    for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) rows.push(`${1 - r} ${1 - g} ${1 - b}`);
    writeFileSync(invertCube, `LUT_3D_SIZE 2\n${rows.join('\n')}\n`);
    /** A JPEG with an adjacent sidecar: the identity develop, then (optionally) a LUT node before the output. */
    const jpegWithLook = (name, lutPath) => {
      const dst = link(name, SRC_JPG);
      const { nodes, edges } = simpleLook({ basic: { temp: 5200, tint: 3 } });
      if (lutPath !== null) {
        nodes.splice(2, 0, { id: 'lut', type: 'lut', position: { x: 320, y: 60 }, lut: { path: lutPath, inputSpace: 'srgb', amount: 1 } });
        edges.splice(1, 1, { id: 'e1', from: 'dev', to: 'lut' }, { id: 'e2', from: 'lut', to: 'out' });
      }
      writeFileSync(dst + '.silverbox.json', JSON.stringify(graphWrapper(nodes, edges), null, 2) + '\n');
      return dst;
    };
    const plain = jpegWithLook('refs-plain.JPG', null);
    const inverted = jpegWithLook('refs-invert.JPG', invertCube);
    const missingLut = jpegWithLook('refs-missing.JPG', join(workDir, 'no-such.cube'));
    const unreadable = link('refs-unreadable.JPG', SRC_JPG);
    writeFileSync(unreadable + '.silverbox.json', '{');
    const r = runCli(['--json', '--max-dim', '400', '--out', cliOut, plain, inverted, missingLut, unreadable], slow);
    check('exit 0 (warnings do not change the exit code)', r.status === 0, { status: r.status, stderr: r.stderr });
    const lines = Object.fromEntries(
      r.stdout
        .split('\n')
        .filter((l) => l.trim().startsWith('{'))
        .map((l) => JSON.parse(l))
        .map((l) => [l.input, l])
    );
    const pix = async (p) => (p ? sharp(p).raw().toBuffer() : null);
    const [pPlain, pInv] = await Promise.all([pix(lines[plain]?.output), pix(lines[inverted]?.output)]);
    let toInverse = Infinity;
    let toPlain = 0;
    if (pPlain && pInv && pPlain.length === pInv.length) {
      let a = 0;
      let b = 0;
      for (let i = 0; i < pPlain.length; i++) {
        a += Math.abs(pInv[i] - (255 - pPlain[i]));
        b += Math.abs(pInv[i] - pPlain[i]);
      }
      toInverse = a / pPlain.length;
      toPlain = b / pPlain.length;
    }
    check('a LUT on a slow disk is in the render (the inverting .cube inverts it)', toInverse < 6 && toPlain > 30, { toInverse, toPlain });
    check('a missing .cube: rendered, with a warning naming the LUT', !!lines[missingLut]?.output && /LUT/.test((lines[missingLut]?.warnings ?? []).join(' ')), lines[missingLut]);
    check(
      'an unreadable sidecar: rendered with the default look, with a warning',
      !!lines[unreadable]?.output && /look file/i.test((lines[unreadable]?.warnings ?? []).join(' ')),
      lines[unreadable]
    );
    check('the plain look renders without warnings', !!lines[plain]?.output && !lines[plain]?.warnings, lines[plain]);
  }

  // =========================================================================
  console.log('verify-cli (6. windowless: completes cleanly, no window ever shown):');
  // There is no way to assert invisibility from an external script (this
  // process never gets a handle on the child's window at all) — main/index.ts
  // forces `show:false` for `isCliRenderMode` unconditionally (the exact same
  // `headless` flag SILVERBOX_TEST already drives for the rest of the verify
  // suite), so a clean, fast exit across every check above IS the evidence:
  // if a window had ever needed to become visible/focused, nothing here would
  // have run unattended in CI.
  const arwWindowless = link('windowless.ARW');
  const r5 = runCli(['--out', outDir, arwWindowless]);
  check('a plain invocation completes with exit 0 and no hang', r5.status === 0, { status: r5.status, stderr: r5.stderr });

  // =========================================================================
  console.log('verify-cli (bad usage: --help and no-images both skip rendering):');
  const rHelp = runCli(['--help']);
  check('--help exits 0 and prints usage', rHelp.status === 0 && /Usage: silverbox-render/.test(rHelp.stdout), rHelp);
  const rNoImages = runCli([]);
  check('no input images is bad usage (exit 2)', rNoImages.status === 2, rNoImages);
} finally {
  rmSync(workDir, { recursive: true, force: true });
  if (ownUserData) rmSync(userDataDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
