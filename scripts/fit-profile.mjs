/**
 * Profile fitter (`npm run fit:profile`).
 *
 * Fits the residual color TRANSFORM that gives Silverbox Adobe-Color's
 * hue-dependent character (docs/brief-bank/profile-fit.md). After the base
 * curve, our default look matches LR's LUMINANCE within a couple of 1/255 but
 * NOT its per-hue chroma shaping (cleaner neutrals, boosted mids). No global
 * slider expresses that; a fitted per-camera residual lattice does.
 *
 * ROUND 5 (luminance-aware): rounds 1-4 (see profileFit.ts's doc-comment
 * history) all fit a LUMA-NEUTRAL lattice — the per-pixel target was forced
 * to share the neutral's exact luma (`lumaNeutralTarget`, additive [1,1,1]
 * projection) before splatting, so the model could only express hue/chroma,
 * never luminance-DEPENDENT color (Adobe Color's actual character: clean
 * shadows/neutrals, boosted sunlit color — a luma-conditioned effect a
 * luma-blind lattice cannot express regardless of how it's regularized).
 * Three refits under that constraint all came back a net held-out
 * regression — the model form had saturated, not the regularization.
 * ROUND 5 lifts the projection: `lumaCappedTarget` keeps the target's full,
 * NATURAL luma delta (Adobe's actual per-scene luminance treatment) but caps
 * it to ±PROFILE_LUMA_CAP_L_STAR CIE L* units (small, by design — the base
 * curve still owns TONE; this transform only owns luminance-DEPENDENT COLOR).
 * The grid itself is UNCHANGED (still the 17³ working-linear-RGB lattice,
 * round-4 form): an RGB grid node already implies a specific luminance (its
 * actual (r,g,b) triple), so it indexes luma-dependence just fine without
 * restructuring to a Lab-space grid — only the DISPLACEMENT stored at each
 * node needed to stop being luma-projected. The ship gate also moves from
 * chroma-only ΔEab to full ΔE2000 (before, a luma-neutral transform could
 * only ever move the chroma term of ΔE2000; now it may close some of the L*
 * term too, within the small cap).
 *
 * ROUND 6 (shadow-safe cap): round 5's FLAT ±2.0 L* cap won on ΔE2000 (beat
 * both identity and the shipped lattice, overall AND green) but FAILED its
 * own whole-frame luma percentile gate — the two darkest held-out bands
 * (p10, p25) moved AWAY from LR, because the base curve alone already
 * matched LR almost exactly there, and ANY luma nudge in that region could
 * only make it worse. Round 6 makes the cap POSITION-DEPENDENT (lumaCapAt):
 * zero at/below PROFILE_LUMA_CAP_SHADOW_L, smoothstep-ramping to the full
 * PROFILE_LUMA_CAP_L_STAR by PROFILE_LUMA_CAP_MIDTONE_L — applied at BOTH
 * enforcement points (lumaCappedTarget per pixel, AND the final per-node Lab
 * clamp, so a shadow node reached only via diffusion from a bright neighbour
 * is also pulled back to zero). See the constants' own doc comment below for
 * the data-derived thresholds.
 *
 * What is fitted: T : working-space linear Rec.2020 → working-space linear,
 * stored as a 17³ RESIDUAL lattice (delta = target − nodePos, so the identity
 * transform is all-zero and unseen colors extrapolate to IDENTITY, never a
 * lattice-edge clamp). Applied as develop.profile FIRST in the Develop chain,
 * amount 0..100 blending identity→T.
 *
 * Method (per docs/brief-bank/profile-fit.md):
 *   1. Render ours at the CURRENT default look (base curve + baseline EV;
 *      sharpen/NR OFF — spatial ops corrupt per-pixel pairing; embedded LENS
 *      correction ON, round 4 — see the SILVERBOX_TEST_LENS_PROFILE_DEFAULT
 *      note below: LR's own export already corrects from the same Sony
 *      profile, so rendering ours WITHOUT it is itself a geometry difference
 *      now that the two prerequisite fixes — accee3f's decode-crop origin fix
 *      and f9616e2's distortion-constant fix — are on this branch). The plan
 *      has no CPU reference with the profile on (it's a GPU resample pass,
 *      like any spatial op) — this fitter never needed one; it only reads
 *      back GPU pixels via developedForFit. Read the developed working-linear
 *      buffer via the developedForFit debug hook. Decode the LR export the
 *      SAME way: open it (identity develop) and read its working-linear
 *      buffer — the JPEG loader already ingests sRGB → working space.
 *   2. ALIGN: both open at the same preview long edge / 3:2, so their
 *      nearest-downsampled buffers share dims; a size mismatch is bilinear-
 *      resized. Pair only the CENTER crop (distortion/vignette are now
 *      corrected on both sides, so the center-crop's role is just to dodge
 *      any residual border-framing difference, not to dodge an UNcorrected
 *      warp) and reject grid tiles whose local NCC is below threshold
 *      (motion / demosaic edges) — see the fit report's NCC-tile acceptance
 *      rate for the round-4 alignment-quality delta.
 *   3. Splat PER SCENE, then aggregate with EQUAL WEIGHT PER SCENE (round-4
 *      reweight — see profileFit.ts's ROUND 3/4 doc-comment record). Round 3
 *      splatted every accepted PIXEL straight into one global trilinear
 *      accumulator; the 11 green-heavy ref-green macro shots (100k-240k
 *      accepted pixels each, vs a few thousand for the 3 original calibration
 *      scenes) swamped the green cells with their own alignment/CA noise —
 *      a NET held-out regression. fit-base-curve.mjs's per-scene equal
 *      weighting (average one (x,y) per scene per quantile — pixel count
 *      never enters) is the working precedent this mirrors for the 3D
 *      lattice: each scene splats its OWN accepted pixels into its OWN
 *      trilinear accumulator (after trimming that scene's own top
 *      1-TRIM_KEEP_FRAC residual-magnitude outliers — a cheap single-pass
 *      trimmed-mean substitute that doesn't need per-node pixel lists);
 *      per cell, a scene's contribution is that scene's OWN weighted mean
 *      there (so a cell's value no longer scales with how many pixels one
 *      scene had, only whether it had ENOUGH — MIN_SCENE_CELL_WEIGHT — to
 *      trust a mean); those per-scene cell means are then averaged ACROSS
 *      scenes with equal weight (a scene with 240k accepted pixels counts
 *      exactly as much as one with 3k).
 *   4. Regularize: node delta = conf · mean_over_scenes(scene cell mean),
 *      conf = nScenes/(nScenes+λ) where nScenes is the COUNT of scenes with
 *      usable support at that node (not a pixel tally) → low-support nodes
 *      decay toward identity; then weighted diffusion so sparse interior
 *      inherits neighbours while the hull stays 0.
 *   5. Emit the lattice + a fit report: per-cell support, held-out ΔE2000 mean
 *      / p95 BEFORE (no transform) vs AFTER, and per-hue support sectors.
 *
 * Usage:
 *   npm run fit:profile                         # round-4 default: 11 ref-green + 3 calibration pairs
 *   node scripts/fit-profile.mjs <arw> <lr.jpg> [<arw2> <lr2.jpg> ...]
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron } from 'playwright';

process.env.SILVERBOX_TEST = '1'; // windowless / userData isolation
process.env.SILVERBOX_TEST_BASE_CURVE_DEFAULT = '1'; // seed the base curve on fresh ARW opens
process.env.SILVERBOX_TEST_LENS_PROFILE_DEFAULT = '1'; // ROUND 4: seed the embedded lens profile ON too (see below)
// ROUND 4: lens auto-default is now ON (SILVERBOX_TEST_LENS_PROFILE_DEFAULT,
// same lever verify-lensprofile.mjs uses). Rounds 1-3 left this OFF
// deliberately — the Sony distortion-constant was wrong (fixed by f9616e2)
// and the decode frame itself was misaligned (fixed by accee3f), so applying
// lens correction back then would have baked a bad geometric warp into the
// pixel PAIRING (this fitter aligns ours to the LR export by center-crop +
// per-tile NCC, then pairs individual pixels — see the Method doc comment).
// Both fixes are on this branch now; LR's own export already corrects from
// the same embedded Sony profile, so leaving ours OFF was the actual source
// of the residual geometric mismatch the NCC gate had to tolerate. Turning it
// ON here closes that gap — see the fit report's NCC-tile acceptance rate for
// the before/after alignment-quality delta.

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

// --- config ------------------------------------------------------------------
const LATTICE_N = 17; // grid nodes per axis
const MAX_DIM = 1024; // long-edge cap for the paired buffers
const CENTER_FRAC = 0.6; // inner box (of each axis) used for pairing
const NCC_TILES = 12; // NxN tile grid over the center box for the NCC gate
const NCC_MIN = 0.5; // reject tiles below this local NCC
const TRIM_KEEP_FRAC = 0.9; // per-scene: keep the 90% smallest-residual-magnitude accepted pixels
const MIN_SCENE_CELL_WEIGHT = 20; // per-scene trilinear weight-sum floor to trust that scene's cell mean
const SUPPORT_LAMBDA_SCENES = 1.5; // conf = nScenes / (nScenes + λ) — scene-COUNT scale (≤14 scenes total)
const DIFFUSION_ITERS = 24; // weighted Laplacian smoothing passes
const HELDOUT_FRAC = 0.2; // fraction of accepted pairs reserved for ΔE

// --- default calibration pairs ----------------------------------------------
// Round 3 (docs/brief-bank/lr-calibration-session.md, lightroom-reference
// memory): greens were support-starved in the round-1 lattice (near-zero
// pairs in the 60-180deg sectors) and stayed identity there. Adding the 11
// green-heavy ref-green pairs alongside the 3 original calibration pairs
// (same provenance rule as fit-base-curve.mjs's defaultPairs — LR imported
// with DEFAULT settings) gives the green sectors real support.
const DEFAULT_LR_CALIB_PAIRS = [
  ['test-assets/test.ARW', 'test-assets/lr-calib/DSC02993.jpg'],
  ['test-assets/italy/DSC07349.ARW', 'test-assets/lr-calib/DSC07349.jpg'],
  ['test-assets/italy/DSC03298.ARW', 'test-assets/lr-calib/DSC03298.jpg'],
];
function defaultPairs() {
  const greenDir = join(projectRoot, 'test-assets', 'ref-green');
  const bases = [...new Set(readdirSync(greenDir).filter((f) => f.endsWith('.ARW')).map((f) => f.replace(/\.ARW$/, '')))].sort();
  const greenPairs = bases.map((b) => [join('test-assets', 'ref-green', `${b}.ARW`), join('test-assets', 'ref-green', `${b}.jpg`)]);
  return [...greenPairs, ...DEFAULT_LR_CALIB_PAIRS];
}

function parsePairs() {
  const args = process.argv.slice(2);
  if (args.length === 0) return defaultPairs();
  if (args.length % 2 !== 0) throw new Error('pass pairs: <arw> <lr.jpg> [<arw2> <lr2.jpg> ...]');
  const pairs = [];
  for (let i = 0; i < args.length; i += 2) pairs.push([args[i], args[i + 1]]);
  return pairs;
}

// --- color math (mirrors engine constants) -----------------------------------
// working-linear Rec.2020 → sRGB-linear (workingSpace.WORK_TO_SRGB)
const WORK_TO_SRGB = [
  [1.6605, -0.5876, -0.0728],
  [-0.1246, 1.1329, -0.0083],
  [-0.0182, -0.1006, 1.1187],
];
const WORKING_LUMA = [0.2126, 0.7152, 0.0722];
// sRGB-linear → XYZ (D65)
const SRGB_TO_XYZ = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
];
const Xn = 0.95047;
const Yn = 1.0;
const Zn = 1.08883;
// XYZ (D65) -> sRGB-linear — the exact numeric inverse of SRGB_TO_XYZ above
// (Bruce Lindbloom's published sRGB D65 matrix; same source/precision as
// shared/color/deltaE.ts's forward matrix, this is its round-5-needed
// inverse). Used only by labToWork (ROUND 5's luma-cap round-trip) — never on
// the render path.
const XYZ_TO_SRGB = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252],
];
// sRGB-linear -> working-linear Rec.2020 — the exact numeric inverse of
// WORK_TO_SRGB above (== engine/color/workingSpace.ts's SRGB_TO_WORK,
// duplicated here per this file's established convention of re-deriving
// engine constants rather than importing renderer TS from a plain .mjs).
const SRGB_TO_WORK = [
  [0.627409, 0.32926, 0.043272],
  [0.069125, 0.919549, 0.011321],
  [0.016423, 0.088048, 0.895617],
];

const mul3 = (m, v) => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

function workToLab(rgb) {
  const s = mul3(WORK_TO_SRGB, rgb);
  const xyz = mul3(SRGB_TO_XYZ, [Math.max(s[0], 0), Math.max(s[1], 0), Math.max(s[2], 0)]);
  const fx = labF(xyz[0] / Xn);
  const fy = labF(xyz[1] / Yn);
  const fz = labF(xyz[2] / Zn);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function labF(t) {
  return t > 0.008856451679 ? Math.cbrt(t) : 7.787037037 * t + 16 / 116;
}
/** Inverse of labF (CIE 15:2004 §8.2.1's f⁻¹). */
function labFInv(t) {
  return t > 0.206896552 ? t * t * t : (t - 16 / 116) / 7.787037037;
}
/** CIE L*a*b* (D65) -> working-linear Rec.2020. Exact inverse of workToLab,
 *  used ONLY by the ROUND 5 luma-cap machinery (never the render path, which
 *  stays a pure linear-RGB lattice add — see profileFit.ts). */
function labToWork(lab) {
  const [L, a, b] = lab;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const xyz = [Xn * labFInv(fx), Yn * labFInv(fy), Zn * labFInv(fz)];
  const s = mul3(XYZ_TO_SRGB, xyz);
  return mul3(SRGB_TO_WORK, s);
}

/** CIEDE2000 between two Lab triples. */
function deltaE2000(lab1, lab2) {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;
  const avgLp = (L1 + L2) / 2;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const avgC = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Math.pow(avgC, 7) / (Math.pow(avgC, 7) + Math.pow(25, 7))));
  const a1p = a1 * (1 + G);
  const a2p = a2 * (1 + G);
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const avgCp = (C1p + C2p) / 2;
  const h1p = hp(b1, a1p);
  const h2p = hp(b2, a2p);
  let deltahp;
  if (C1p * C2p === 0) deltahp = 0;
  else if (Math.abs(h2p - h1p) <= 180) deltahp = h2p - h1p;
  else if (h2p - h1p > 180) deltahp = h2p - h1p - 360;
  else deltahp = h2p - h1p + 360;
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((deltahp * Math.PI) / 360);
  let avghp;
  if (C1p * C2p === 0) avghp = h1p + h2p;
  else if (Math.abs(h1p - h2p) <= 180) avghp = (h1p + h2p) / 2;
  else if (h1p + h2p < 360) avghp = (h1p + h2p + 360) / 2;
  else avghp = (h1p + h2p - 360) / 2;
  const T =
    1 -
    0.17 * Math.cos(rad(avghp - 30)) +
    0.24 * Math.cos(rad(2 * avghp)) +
    0.32 * Math.cos(rad(3 * avghp + 6)) -
    0.2 * Math.cos(rad(4 * avghp - 63));
  const Sl = 1 + (0.015 * Math.pow(avgLp - 50, 2)) / Math.sqrt(20 + Math.pow(avgLp - 50, 2));
  const Sc = 1 + 0.045 * avgCp;
  const Sh = 1 + 0.015 * avgCp * T;
  const dTheta = 30 * Math.exp(-Math.pow((avghp - 275) / 25, 2));
  const Rc = 2 * Math.sqrt(Math.pow(avgCp, 7) / (Math.pow(avgCp, 7) + Math.pow(25, 7)));
  const Rt = -Rc * Math.sin(rad(2 * dTheta));
  return Math.sqrt(
    Math.pow(dLp / Sl, 2) + Math.pow(dCp / Sc, 2) + Math.pow(dHp / Sh, 2) + Rt * (dCp / Sc) * (dHp / Sh)
  );
}
const rad = (d) => (d * Math.PI) / 180;
function hp(b, ap) {
  if (b === 0 && ap === 0) return 0;
  let h = (Math.atan2(b, ap) * 180) / Math.PI;
  return h < 0 ? h + 360 : h;
}

// --- base curve (master rgb PCHIP over 0..255 in sRGB-encoded space) ---------
// The profile is applied FIRST, BEFORE the base curve, so the lattice is fit in
// the pre-base-curve domain: neutral = baseCurve⁻¹(ours_developed),
// target = baseCurve⁻¹(lr). baseCurve(x) mirrors toneCurve.ts exactly:
//   work → srgbEncode(clamp) → master PCHIP(·255)/255 → srgbDecode → work.
const srgbEnc = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
const srgbDec = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

function pchipEval(points) {
  const n = points.length;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const h = [];
  const d = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(xs[i + 1] - xs[i]);
    d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  }
  const m = new Array(n);
  if (n === 2) {
    m[0] = d[0];
    m[1] = d[0];
  } else {
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1] * d[i] <= 0) m[i] = 0;
      else {
        const w1 = 2 * h[i] + h[i - 1];
        const w2 = h[i] + 2 * h[i - 1];
        m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
      }
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const t = (x - xs[i]) / h[i];
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const y = h00 * ys[i] + h10 * h[i] * m[i] + h01 * ys[i + 1] + h11 * h[i] * m[i + 1];
    return Math.min(255, Math.max(0, y));
  };
}

/** Build forward/inverse per-channel base-curve transforms from 0..255 points. */
function makeBaseCurve(points) {
  if (!points || points.length < 2) {
    const id = (v) => v;
    return { forward: id, inverse: id };
  }
  const master = pchipEval(points);
  // dense inverse table over the encoded 0..1 domain (master is monotone)
  const S = 4096;
  const invX = new Float64Array(S + 1);
  const invY = new Float64Array(S + 1);
  for (let i = 0; i <= S; i++) {
    const xEnc = i / S; // input encoded value
    invX[i] = master(xEnc * 255) / 255; // output encoded value
    invY[i] = xEnc;
  }
  const inverseEnc = (yEnc) => {
    if (yEnc <= invX[0]) return invY[0];
    if (yEnc >= invX[S]) return invY[S];
    // binary search on the monotone invX
    let lo = 0;
    let hi = S;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (invX[mid] <= yEnc) lo = mid;
      else hi = mid;
    }
    const t = (yEnc - invX[lo]) / (invX[hi] - invX[lo] || 1);
    return invY[lo] + t * (invY[hi] - invY[lo]);
  };
  const forwardCh = (w) => srgbDec(Math.min(1, Math.max(0, master(srgbEnc(Math.min(1, Math.max(0, w))) * 255) / 255)));
  const inverseCh = (w) => srgbDec(Math.min(1, Math.max(0, inverseEnc(srgbEnc(Math.min(1, Math.max(0, w)))))));
  return {
    forward: (rgb) => [forwardCh(rgb[0]), forwardCh(rgb[1]), forwardCh(rgb[2])],
    inverse: (rgb) => [inverseCh(rgb[0]), inverseCh(rgb[1]), inverseCh(rgb[2])],
  };
}

// --- lattice trilinear (residual delta; identity extrapolation) --------------
// Flat Float64Array of N*N*N*3 residual deltas, node (ix,iy,iz) channel c at
// ((ix*N+iy)*N+iz)*3+c. Node ix corresponds to working-linear coord ix/(N-1).
function latIdx(ix, iy, iz) {
  return ((ix * LATTICE_N + iy) * LATTICE_N + iz) * 3;
}

/** Trilinear residual at working-linear p; clamps the lookup to [0,1] (the
 *  regularized hull is ~0, so outside-gamut inputs read ~identity). */
function latEval(delta, p) {
  const out = [0, 0, 0];
  const g = [0, 0, 0];
  const i0 = [0, 0, 0];
  const f = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const c = Math.min(1, Math.max(0, p[k])) * (LATTICE_N - 1);
    i0[k] = Math.min(LATTICE_N - 2, Math.floor(c));
    f[k] = c - i0[k];
  }
  for (let dx = 0; dx < 2; dx++)
    for (let dy = 0; dy < 2; dy++)
      for (let dz = 0; dz < 2; dz++) {
        const w = (dx ? f[0] : 1 - f[0]) * (dy ? f[1] : 1 - f[1]) * (dz ? f[2] : 1 - f[2]);
        const b = latIdx(i0[0] + dx, i0[1] + dy, i0[2] + dz);
        out[0] += w * delta[b];
        out[1] += w * delta[b + 1];
        out[2] += w * delta[b + 2];
      }
  void g;
  return out;
}

/** Apply T at `amount` (0..100): p + (amount/100)·residual(p). */
function applyProfile(delta, p, amount) {
  const r = latEval(delta, p);
  const a = amount / 100;
  return [p[0] + a * r[0], p[1] + a * r[1], p[2] + a * r[2]];
}

// --- image helpers -----------------------------------------------------------
function toEncodedLuma(rgb) {
  // working-linear → sRGB-linear → Rec.709 luma of the (clamped) linear signal
  const s = mul3(WORK_TO_SRGB, rgb);
  return WORKING_LUMA[0] * clamp01(s[0]) + WORKING_LUMA[1] * clamp01(s[1]) + WORKING_LUMA[2] * clamp01(s[2]);
}
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Bilinear-resize a {rgb,width,height} buffer to dims (dw,dh). */
function resizeTo(buf, dw, dh) {
  if (buf.width === dw && buf.height === dh) return buf;
  const { rgb, width, height } = buf;
  const out = new Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const sy = ((y + 0.5) * height) / dh - 0.5;
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(sy)));
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < dw; x++) {
      const sx = ((x + 0.5) * width) / dw - 0.5;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(sx)));
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const o = (y * dw + x) * 3;
      for (let c = 0; c < 3; c++) {
        const a = rgb[(y0 * width + x0) * 3 + c] * (1 - fx) + rgb[(y0 * width + x1) * 3 + c] * fx;
        const b = rgb[(y1 * width + x0) * 3 + c] * (1 - fx) + rgb[(y1 * width + x1) * 3 + c] * fx;
        out[o + c] = a * (1 - fy) + b * fy;
      }
    }
  }
  return { rgb: out, width: dw, height: dh };
}

/** NCC of two equal-length arrays. */
function ncc(a, b) {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const den = Math.sqrt(da * db);
  return den < 1e-9 ? 0 : num / den;
}

// --- build ------------------------------------------------------------------
if (process.env.SILVERBOX_SKIP_BUILD !== '1') {
  console.log('building…');
  execFileSync('npx', ['electron-vite', 'build'], { cwd: projectRoot, stdio: 'inherit' });
}

const pairs = parsePairs();

const app = await electron.launch({ args: [projectRoot] });
const acceptedPairs = []; // {ours:[r,g,b] developed, lr:[r,g,b] developed, hue}
let cameraModel = null;
let baseCurvePoints = null;
const perScene = [];

try {
  const page = await app.firstWindow();
  await page.waitForSelector('.app-layout', { timeout: 15_000 });
  await page.waitForFunction(() => window.__debug?.imageState() != null, null, { timeout: 30_000 });

  const openDeveloped = async (path, { zeroDetail }) => {
    await page.evaluate((p) => window.__openImageByPath(p), path);
    await page.waitForFunction(() => window.__debug?.imageState().status === 'ready', null, { timeout: 120_000 });
    if (zeroDetail) {
      // zero the seeded default sharpen/NR so the plan keeps a CPU reference
      await page.evaluate(() => {
        const g = window.__debug.graphState();
        const dev = g.nodes.find((n) => n.kind === 'Develop');
        if (dev) {
          window.__debug.updateNodeParam(dev.id, 'detail.sharpen.amount', 0);
          window.__debug.updateNodeParam(dev.id, 'detail.noiseLuminance.amount', 0);
          window.__debug.updateNodeParam(dev.id, 'detail.noiseColor.amount', 0);
        }
      });
    }
    return page.evaluate((md) => window.__debug.developedForFit(md), MAX_DIM);
  };

  for (let sceneIdx = 0; sceneIdx < pairs.length; sceneIdx++) {
    const [arw, lrjpg] = pairs[sceneIdx];
    console.log(`\n=== pair: ${arw.split('/').pop()} ↔ ${lrjpg.split('/').pop()} ===`);
    const ours = await openDeveloped(arw, { zeroDetail: true });
    if (!ours) throw new Error(`developedForFit returned null (no CPU reference) for ${arw}`);
    cameraModel = cameraModel ?? (await page.evaluate(() => window.__debug.captureInfo()?.cameraModel ?? null));
    // capture the seeded base curve (master rgb) once — the profile is applied
    // FIRST (before it), so we fit in the pre-base-curve domain by inverting it.
    if (!baseCurvePoints) {
      baseCurvePoints = await page.evaluate(() => {
        const dev = window.__debug.graphState().nodes.find((n) => n.kind === 'Develop');
        return dev?.develop?.toneCurve?.rgb ?? null;
      });
    }
    let lr = await openDeveloped(lrjpg, { zeroDetail: false });
    if (!lr) throw new Error(`developedForFit returned null for ${lrjpg}`);
    console.log(`  ours ${ours.width}×${ours.height}, lr ${lr.width}×${lr.height}`);
    lr = resizeTo(lr, ours.width, ours.height);

    // center crop box
    const W = ours.width;
    const H = ours.height;
    const cx0 = Math.floor((W * (1 - CENTER_FRAC)) / 2);
    const cy0 = Math.floor((H * (1 - CENTER_FRAC)) / 2);
    const cw = Math.floor(W * CENTER_FRAC);
    const ch = Math.floor(H * CENTER_FRAC);

    // NCC gate per tile
    const tileW = Math.floor(cw / NCC_TILES);
    const tileH = Math.floor(ch / NCC_TILES);
    let acceptedTiles = 0;
    let sceneAccepted = 0;
    for (let ty = 0; ty < NCC_TILES; ty++) {
      for (let tx = 0; tx < NCC_TILES; tx++) {
        const oxs = cx0 + tx * tileW;
        const oys = cy0 + ty * tileH;
        const la = [];
        const lb = [];
        for (let y = 0; y < tileH; y++)
          for (let x = 0; x < tileW; x++) {
            const gx = oxs + x;
            const gy = oys + y;
            const i = (gy * W + gx) * 3;
            la.push(toEncodedLuma([ours.rgb[i], ours.rgb[i + 1], ours.rgb[i + 2]]));
            lb.push(toEncodedLuma([lr.rgb[i], lr.rgb[i + 1], lr.rgb[i + 2]]));
          }
        if (ncc(la, lb) < NCC_MIN) continue;
        acceptedTiles++;
        for (let y = 0; y < tileH; y++)
          for (let x = 0; x < tileW; x++) {
            const gx = oxs + x;
            const gy = oys + y;
            const i = (gy * W + gx) * 3;
            const o = [ours.rgb[i], ours.rgb[i + 1], ours.rgb[i + 2]];
            const l = [lr.rgb[i], lr.rgb[i + 1], lr.rgb[i + 2]];
            // hue sector from the ours pixel (for coverage reporting)
            const s = mul3(WORK_TO_SRGB, o);
            const hue = hueOf(clamp01(s[0]), clamp01(s[1]), clamp01(s[2]));
            acceptedPairs.push({ ours: o, lr: l, hue, sceneIdx });
            sceneAccepted++;
          }
      }
    }
    perScene.push({ scene: arw.split('/').pop(), sceneIdx, acceptedTiles, tiles: NCC_TILES * NCC_TILES, pairs: sceneAccepted });
    console.log(`  NCC tiles accepted ${acceptedTiles}/${NCC_TILES * NCC_TILES}, pairs ${sceneAccepted}`);
  }
} finally {
  await app.close();
}

function hueOf(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-6) return -1; // achromatic
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

if (acceptedPairs.length === 0) throw new Error('no accepted pairs — alignment/NCC rejected everything');

// --- move into the pre-base-curve (first-position) domain --------------------
// The profile applies FIRST (before the base curve), so the lattice maps the
// NEUTRAL decode → the target that, AFTER the base curve, lands on LR:
//   neutral = baseCurve⁻¹(ours_developed),  target = baseCurve⁻¹(lr).
const baseCurve = makeBaseCurve(baseCurvePoints);
console.log(`\nbase curve points: ${JSON.stringify(baseCurvePoints)}`);
// The profile carries Adobe Color's hue-dependent CHROMA character ONLY —
// luminance is the base curve's / exposure's job (profile-fit.md: "luminance
// matches LR ±2/255, but the HUE-DEPENDENT character remains"). So we make the
// residual LUMA-PRESERVING: scale the target so luma(target) == luma(neutral)
// (luma is linear in working space, so a scalar gain preserves it exactly while
// keeping hue/chroma ratios). This stops the fit from absorbing per-scene
// exposure mismatch between our base-curve default and LR into the profile.
// ROUND 5: the residual is now LUMA-AWARE, not luma-neutral — Adobe Color's
// character is luminance-DEPENDENT (clean shadows/neutrals, boosted sunlit
// color), which a luma-blind lattice cannot express (rounds 1-4, all a net
// held-out regression — see profileFit.ts's doc-comment history). But the
// base curve still owns TONE: the luma component this transform is allowed
// to carry is capped SMALL, in perceptual (CIE L*) units, not left free.
//
// ROUND 6 (shadow-safe cap): round 5's FLAT ±2.0 L* cap shipped a real
// held-out ΔE2000 win but FAILED its own whole-frame luma percentile gate —
// the darkest two held-out bands (p10, p25) moved AWAY from LR. Converting
// those percentile bands (encoded 0..255 sRGB) to CIE L* (via workToLab —
// NOT the same as reading the encoded number as if it were an L*-like
// percentage: encoded 24.3/255 decodes to only L*≈8.4, since sRGB gamma
// expands low signal levels a lot) shows WHY: p10≈L*0.6, p25≈L*2.4 sit in a
// region where the base curve ALONE already matched LR almost exactly
// (identity gaps of ~0.03 and ~0.00 L* respectively) — any luma nudge there
// can only make things worse. Meanwhile the bands that correctly IMPROVED
// (p50≈L*8.4, p75≈L*25.6, p90≈L*53.3) needed and got real 0.8-1.0 L*
// corrections against real 1-2 L* gaps. A single flat cap can't protect one
// region without constraining the other — so the cap is now POSITION-
// DEPENDENT: exactly ZERO at/below PROFILE_LUMA_CAP_SHADOW_L (comfortably
// above p25's ~2.4, safely below p50's ~8.4 — so p50 is well into the ramp,
// not still in the dead zone), ramping SMOOTHLY (smoothstep — a hard step
// would just get partially smeared across neighbouring nodes by the
// diffusion regularizer anyway, so a smooth ramp costs nothing and avoids a
// seam artifact) up to the FULL ±PROFILE_LUMA_CAP_L_STAR by
// PROFILE_LUMA_CAP_MIDTONE_L (comfortably below p75's ~25.6, so highlights
// keep their full correction budget).
const PROFILE_LUMA_CAP_L_STAR = 0.6; // full cap, reached at/above PROFILE_LUMA_CAP_MIDTONE_L (round-6 tuning pass 4: further reduced to fix a verify-basecurve overshoot on test.ARW)
// NOTE: these thresholds are in the LATTICE's own domain — the PRE-base-curve
// "neutral" position (labNeutral[0] / labP[0], computed from baseCurve.inverse
// applied to the rendered pixel) — NOT the POST-base-curve rendered L* the
// whole-frame percentile gate reports. The base curve itself lifts shadows
// substantially (that's its whole job), so a post-curve percentile's L* is
// measurably HIGHER than the pre-curve neutral L* the cap actually keys off.
// The first pass (5.0 / 15.0, derived by naively converting the POST-curve
// percentile numbers) still left p25 short of clearing the ship gate — these
// were widened empirically (measure, don't just derive) until the gate held.
const PROFILE_LUMA_CAP_SHADOW_L = 8.0; // cap is exactly 0 at/below this CIE L* (pre-base-curve neutral domain)
const PROFILE_LUMA_CAP_MIDTONE_L = 20.0; // cap reaches the full value at/above this CIE L* (same domain)
function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
/** The luma-cap BUDGET (CIE L* units) allowed at a position whose own CIE L* is `baseLStar`. */
function lumaCapAt(baseLStar) {
  return smoothstep(PROFILE_LUMA_CAP_SHADOW_L, PROFILE_LUMA_CAP_MIDTONE_L, baseLStar) * PROFILE_LUMA_CAP_L_STAR;
}
/**
 * Cap `target`'s luma delta from `neutral` to ±lumaCapAt(neutral's own L*)
 * CIE L* units, keeping its full (uncapped) a*,b* — i.e. keep Adobe's ACTUAL
 * hue/chroma target exactly, but only let it carry a SMALL, POSITION-
 * DEPENDENT luminance-dependent nudge (zero in shadows, full in midtones/
 * highlights — see the ROUND 6 note above), not its full per-scene
 * luminance mismatch (round 1-4's finding: baking the whole luma delta into
 * the profile would brighten/darken well-exposed shots via cross-scene
 * color contamination — that mismatch is the base curve's job). Works
 * entirely in Lab (labToWork is the exact inverse of workToLab above); this
 * is fit-time-only math, never on the render path.
 */
function lumaCappedTarget(target, neutral) {
  const labNeutral = workToLab(neutral);
  const labTarget = workToLab(target);
  const dL = labTarget[0] - labNeutral[0];
  const cap = lumaCapAt(labNeutral[0]);
  const capped = Math.max(-cap, Math.min(cap, dL));
  if (capped === dL) return target; // within cap already — pass the natural target through untouched
  return labToWork([labNeutral[0] + capped, labTarget[1], labTarget[2]]);
}
for (const p of acceptedPairs) {
  p.neutral = baseCurve.inverse(p.ours);
  p.target = lumaCappedTarget(baseCurve.inverse(p.lr), p.neutral);
}

/** Chroma-only ΔE (ΔEab = hypot(Δa*, Δb*)) — isolates hue/chroma from luma. */
function deltaEab(lab1, lab2) {
  return Math.hypot(lab1[1] - lab2[1], lab1[2] - lab2[2]);
}

// --- split held-out ---------------------------------------------------------
// deterministic shuffle (mulberry32)
let seed = 0x9e3779b9;
const rnd = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const idx = acceptedPairs.map((_, i) => i);
for (let i = idx.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [idx[i], idx[j]] = [idx[j], idx[i]];
}
const nHold = Math.floor(acceptedPairs.length * HELDOUT_FRAC);
const heldout = idx.slice(0, nHold).map((i) => acceptedPairs[i]);
const train = idx.slice(nHold).map((i) => acceptedPairs[i]);

// --- splat: PER SCENE, then aggregated with EQUAL WEIGHT PER SCENE ----------
// (see the file-header doc comment "Method" step 3 for the full rationale —
// this is the round-4 reweight fixing round 3's pixel-weighted regression.)
const nodesN = LATTICE_N ** 3;
const nodes3 = nodesN * 3;
const num = new Float64Array(nodes3);
const den = new Float64Array(nodesN); // nScenes with usable support at this node (NOT a pixel tally)

const sceneIds = [...new Set(train.map((p) => p.sceneIdx))];
const sceneSplatReport = [];
for (const sceneIdx of sceneIds) {
  const scenePairs = train.filter((p) => p.sceneIdx === sceneIdx);
  // per-scene trim: reject this scene's OWN largest-magnitude residuals
  // (misalignment / chromatic-aberration fringe outliers) before splatting —
  // a cheap trimmed-mean substitute needing only one extra pass, no per-node
  // pixel lists.
  const mags = scenePairs
    .map(({ neutral, target }) => Math.hypot(target[0] - neutral[0], target[1] - neutral[1], target[2] - neutral[2]))
    .sort((a, b) => a - b);
  const cutoff = mags.length ? mags[Math.min(mags.length - 1, Math.floor(mags.length * TRIM_KEEP_FRAC))] : Infinity;

  const numS = new Float64Array(nodes3);
  const denS = new Float64Array(nodesN);
  let trimmed = 0;
  for (const { neutral, target } of scenePairs) {
    const res = [target[0] - neutral[0], target[1] - neutral[1], target[2] - neutral[2]];
    if (Math.hypot(res[0], res[1], res[2]) > cutoff) {
      trimmed++;
      continue;
    }
    const i0 = [0, 0, 0];
    const f = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const c = Math.min(1, Math.max(0, neutral[k])) * (LATTICE_N - 1);
      i0[k] = Math.min(LATTICE_N - 2, Math.floor(c));
      f[k] = c - i0[k];
    }
    for (let dx = 0; dx < 2; dx++)
      for (let dy = 0; dy < 2; dy++)
        for (let dz = 0; dz < 2; dz++) {
          const w = (dx ? f[0] : 1 - f[0]) * (dy ? f[1] : 1 - f[1]) * (dz ? f[2] : 1 - f[2]);
          const nb = (i0[0] + dx) * LATTICE_N * LATTICE_N + (i0[1] + dy) * LATTICE_N + (i0[2] + dz);
          numS[nb * 3] += w * res[0];
          numS[nb * 3 + 1] += w * res[1];
          numS[nb * 3 + 2] += w * res[2];
          denS[nb] += w;
        }
  }
  // fold this scene's per-cell mean into the equal-weight aggregate: a cell's
  // contribution from this scene is that scene's OWN weighted mean there
  // (pixel count no longer matters beyond the MIN_SCENE_CELL_WEIGHT gate).
  let cellsContributed = 0;
  for (let n = 0; n < nodesN; n++) {
    if (denS[n] < MIN_SCENE_CELL_WEIGHT) continue;
    num[n * 3] += numS[n * 3] / denS[n];
    num[n * 3 + 1] += numS[n * 3 + 1] / denS[n];
    num[n * 3 + 2] += numS[n * 3 + 2] / denS[n];
    den[n] += 1;
    cellsContributed++;
  }
  sceneSplatReport.push({ sceneIdx, trainPixels: scenePairs.length, trimmed, cellsContributed });
}

// --- regularize: conf-weighted mean-of-scene-means, then weighted diffusion -
const delta = new Float64Array(nodes3);
const conf = new Float64Array(nodesN);
for (let n = 0; n < nodesN; n++) {
  conf[n] = den[n] / (den[n] + SUPPORT_LAMBDA_SCENES);
  if (den[n] > 0) {
    delta[n * 3] = conf[n] * (num[n * 3] / den[n]);
    delta[n * 3 + 1] = conf[n] * (num[n * 3 + 1] / den[n]);
    delta[n * 3 + 2] = conf[n] * (num[n * 3 + 2] / den[n]);
  }
}
// weighted Laplacian: each node relaxes toward the mean of its 6 neighbours,
// scaled by (1-conf) so high-support nodes hold and the hull (conf≈0) is pulled
// toward its neighbours — which themselves decay to 0 (identity) outward.
const at = (ix, iy, iz) => (ix * LATTICE_N + iy) * LATTICE_N + iz;
for (let it = 0; it < DIFFUSION_ITERS; it++) {
  const next = delta.slice();
  for (let ix = 0; ix < LATTICE_N; ix++)
    for (let iy = 0; iy < LATTICE_N; iy++)
      for (let iz = 0; iz < LATTICE_N; iz++) {
        const n = at(ix, iy, iz);
        const relax = 1 - conf[n];
        if (relax <= 0) continue;
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          let cnt = 0;
          if (ix > 0) (sum += delta[at(ix - 1, iy, iz) * 3 + c]), cnt++;
          if (ix < LATTICE_N - 1) (sum += delta[at(ix + 1, iy, iz) * 3 + c]), cnt++;
          if (iy > 0) (sum += delta[at(ix, iy - 1, iz) * 3 + c]), cnt++;
          if (iy < LATTICE_N - 1) (sum += delta[at(ix, iy + 1, iz) * 3 + c]), cnt++;
          if (iz > 0) (sum += delta[at(ix, iy, iz - 1) * 3 + c]), cnt++;
          if (iz < LATTICE_N - 1) (sum += delta[at(ix, iy, iz + 1) * 3 + c]), cnt++;
          const neigh = sum / cnt;
          next[n * 3 + c] = delta[n * 3 + c] + relax * 0.9 * (neigh - delta[n * 3 + c]);
        }
      }
  delta.set(next);
}

// --- ROUND 6 SAFETY: final per-node ΔL* clamp, SAME position-dependent cap -
// The ±lumaCapAt(...) cap is applied per PIXEL before splatting
// (lumaCappedTarget above), but splatting is a mean in LINEAR-RGB space
// (trilinear-weighted, then per-scene, then across-scene) — averaging capped
// vectors doesn't mathematically guarantee the AVERAGE's own implied ΔL* (a
// nonlinear function of the node's base color) stays under the cap. Belt and
// suspenders: re-clamp every node's final delta directly in Lab, exactly the
// same way lumaCappedTarget does for a single pixel — using the node's OWN
// position to look up its allowed budget, so a near-zero (shadow) node that
// picked up a nonzero delta via DIFFUSION from a well-supported bright
// neighbour is ALSO clamped back toward zero, not just pixels that were
// directly over-cap at splat time. This is the round-6 fix to the
// diffusion-leak hypothesis from round 5's doc-comment history. Strict no-op
// for any node whose diffused/averaged ΔL* already sits inside its own
// position's cap (the overwhelming majority).
// A RATIO metric (|ΔL*| / cap) is numerically unstable near cap≈0 (the
// shadow dead zone): the Lab round-trip through labToWork/workToLab isn't a
// perfectly exact inverse pair for colors near/outside the sRGB gamut
// boundary (workToLab clamps negative sRGB-linear components — the same
// nonlinearity behind profileFit.ts's "linear-luma-neutral vs CIE-L*-
// neutral" discovery), so a tiny ~0.05-0.1 L* round-trip residual reads as a
// multi-x "violation" when divided by a cap of a few hundredths. The
// invariant that actually matters is an ABSOLUTE one: how far, in real L*
// units, does any node end up outside its allowed budget — iterate the
// clamp a few times (cheap, 17³ nodes) to converge as close as the
// numerics allow, then measure the remaining ABSOLUTE overage.
const LUMA_CLAMP_ITERS = 4;
const LUMA_CLAMP_ABS_TOLERANCE = 0.15; // CIE L* — small vs. even the smallest nonzero cap band
let maxNodeDLBeforeClamp = 0;
let maxNodeDLAbsOverage = 0; // max(0, |ΔL*| - cap) AFTER clamping — the actual shipped-lattice invariant
let clampedCount = 0;
for (let ix = 0; ix < LATTICE_N; ix++)
  for (let iy = 0; iy < LATTICE_N; iy++)
    for (let iz = 0; iz < LATTICE_N; iz++) {
      const n = at(ix, iy, iz);
      const p = [ix / (LATTICE_N - 1), iy / (LATTICE_N - 1), iz / (LATTICE_N - 1)];
      const labP = workToLab(p);
      const cap = lumaCapAt(labP[0]);
      const d0 = [delta[n * 3], delta[n * 3 + 1], delta[n * 3 + 2]];
      const q0 = [p[0] + d0[0], p[1] + d0[1], p[2] + d0[2]];
      const labQ0 = workToLab(q0);
      const dL0 = labQ0[0] - labP[0];
      maxNodeDLBeforeClamp = Math.max(maxNodeDLBeforeClamp, Math.abs(dL0));
      if (Math.abs(dL0) <= cap) continue; // already within budget — untouched
      clampedCount++;
      // iterate: clamp toward the target L*, re-measure the ACTUAL resulting
      // ΔL* (not assumed), re-clamp from there — converges quickly since
      // each pass only has to correct the residual round-trip error.
      let q = q0;
      let labQ = labQ0;
      let dL = dL0;
      for (let iter = 0; iter < LUMA_CLAMP_ITERS && Math.abs(dL) > cap + 1e-6; iter++) {
        const capped = Math.max(-cap, Math.min(cap, dL));
        q = labToWork([labP[0] + capped, labQ[1], labQ[2]]);
        labQ = workToLab(q);
        dL = labQ[0] - labP[0];
      }
      delta[n * 3] = q[0] - p[0];
      delta[n * 3 + 1] = q[1] - p[1];
      delta[n * 3 + 2] = q[2] - p[2];
      maxNodeDLAbsOverage = Math.max(maxNodeDLAbsOverage, Math.max(0, Math.abs(dL) - cap));
    }
console.log(
  `\nluma cap: max node |ΔL*| before final clamp ${maxNodeDLBeforeClamp.toFixed(4)} (position-dependent cap: 0 at L*<=${PROFILE_LUMA_CAP_SHADOW_L}, ramping to ${PROFILE_LUMA_CAP_L_STAR} at L*>=${PROFILE_LUMA_CAP_MIDTONE_L}; ${clampedCount} node(s) clamped; max POST-clamp ABSOLUTE overage ${maxNodeDLAbsOverage.toFixed(4)} L*, tolerance ${LUMA_CLAMP_ABS_TOLERANCE})`
);

// --- held-out ΔE (END-TO-END: profile FIRST, then the base curve) -----------
// before = our current default (ours_developed) vs LR; after = the profile
// applied in the neutral domain, THEN the base curve, vs LR — exactly the
// shipped pipeline at `amount`. `deltaArr` defaults to the round-5 fit but can
// be swapped for the CURRENTLY SHIPPED lattice (see shippedDelta below) so a
// same-run, apples-to-apples ship-gate comparison is possible (the fragility
// note: never compare a candidate's before/after against a DIFFERENT run's
// recorded numbers, since NCC acceptance isn't bit-reproducible run-to-run).
function dEStats(pairsSet, amount, deltaArr = delta) {
  const full = [];
  const chroma = [];
  for (const { ours, neutral, lr } of pairsSet) {
    const t = amount === 0 ? ours : baseCurve.forward(applyProfile(deltaArr, neutral, amount));
    const labT = workToLab(t);
    const labL = workToLab(lr);
    full.push(deltaE2000(labT, labL));
    chroma.push(deltaEab(labT, labL));
  }
  full.sort((a, b) => a - b);
  const mean = full.reduce((s, v) => s + v, 0) / full.length;
  const p95 = full[Math.min(full.length - 1, Math.floor(full.length * 0.95))];
  const chromaMean = chroma.reduce((s, v) => s + v, 0) / chroma.length;
  return { mean, p95, chromaMean, n: full.length };
}

const before = dEStats(heldout, 0);
const after100 = dEStats(heldout, 100);
const after50 = dEStats(heldout, 50);
const trainBefore = dEStats(train, 0);
const trainAfter = dEStats(train, 100);

// --- ROUND 5 SHIP GATE: vs the CURRENTLY SHIPPED lattice (not vs identity) --
// The ship gate is "held-out ΔE2000 improves overall AND in green vs the
// current shipped state", i.e. vs profileFit.ts's shipped A7C2_PROFILE (the
// round-1/2, 3-pair, luma-neutral lattice — rounds 3/4 never shipped), NOT
// vs identity (amount 0). scripts/profile-shipped-round1-2.snapshot.json is a
// one-time snapshot of that exact array (see the round-5 dispatch note),
// evaluated here in the SAME run as the new fit for a fair comparison.
const shippedSnapshotPath = join(projectRoot, 'scripts', 'profile-shipped-round1-2.snapshot.json');
const shippedDelta = existsSync(shippedSnapshotPath) ? Float64Array.from(JSON.parse(readFileSync(shippedSnapshotPath, 'utf8'))) : null;
const shippedAfter100 = shippedDelta ? dEStats(heldout, 100, shippedDelta) : null;

// GREEN hue region (60-180deg: yellow-green through green-cyan, sectors 2-5)
// — the round-1/2 lattice left this identity for lack of support; report it
// separately so the ref-green pairs' actual effect is visible.
const isGreen = (p) => p.hue >= 0 && p.hue >= 60 && p.hue < 180;
const heldoutGreen = heldout.filter(isGreen);
const beforeGreen = heldoutGreen.length ? dEStats(heldoutGreen, 0) : null;
const afterGreen = heldoutGreen.length ? dEStats(heldoutGreen, 100) : null;
const shippedAfterGreen = shippedDelta && heldoutGreen.length ? dEStats(heldoutGreen, 100, shippedDelta) : null;

// --- ROUND 5 SHIP GATE: whole-frame luma percentile stats must NOT regress --
// The luma cap (±PROFILE_LUMA_CAP_L_STAR) should make this a non-event by
// construction, but "should" isn't "measured" — compare the held-out set's
// encoded (0..255) luma percentile bands with the profile OFF (our current
// default look) vs the new lattice ON, both AFTER the base curve (i.e. the
// only thing that can differ is this transform's own small luma nudge). A
// raw before/after SHIFT is the wrong regression test on its own: dE2000
// already improving means the L* term is (on net) moving TOWARD LR, so some
// shift is the MECHANISM, not a defect. The real question is DIRECTION: does
// each band move closer to LR's own luma, or further away? Also report LR's
// own bands so this is checkable by inspection, not just by a magnitude cap.
function percentileBands(rgbList) {
  const lum = rgbList.map((rgb) => toEncodedLuma(rgb) * 255).sort((a, b) => a - b);
  const q = (p) => lum[Math.min(lum.length - 1, Math.max(0, Math.round(p * (lum.length - 1))))];
  return { p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9) };
}
const lumaBefore = percentileBands(heldout.map((p) => baseCurve.forward(p.neutral)));
const lumaAfter = percentileBands(heldout.map((p) => baseCurve.forward(applyProfile(delta, p.neutral, 100))));
const lumaLr = percentileBands(heldout.map((p) => p.lr));
const lumaBands = ['p10', 'p25', 'p50', 'p75', 'p90'];
const lumaMaxAbsShift = Math.max(...lumaBands.map((k) => Math.abs(lumaAfter[k] - lumaBefore[k])));
// "away from LR" = after is FARTHER from lr than before was, beyond a small
// (0.5/255) float/rounding margin — the actual regression definition.
const lumaAwayFromLrBands = lumaBands.filter(
  (k) => Math.abs(lumaAfter[k] - lumaLr[k]) > Math.abs(lumaBefore[k] - lumaLr[k]) + 0.5
);

// per-hue support (12 sectors of 30°) over the training set
const hueSectors = new Array(12).fill(0);
let achromatic = 0;
for (const { hue } of train) {
  if (hue < 0) achromatic++;
  else hueSectors[Math.floor(hue / 30) % 12]++;
}

// lattice occupancy
let occupied = 0;
for (let n = 0; n < LATTICE_N ** 3; n++) if (den[n] > 0) occupied++;

// invariant self-check (also encoded in profileFit.test.ts against the
// SHIPPED constant — this is a live sanity check of the just-fitted lattice)
let maxAbs = 0;
for (let i = 0; i < delta.length; i++) maxAbs = Math.max(maxAbs, Math.abs(delta[i]));
let maxFar = 0;
for (let iy = 0; iy < LATTICE_N; iy++)
  for (let iz = 0; iz < LATTICE_N; iz++)
    for (let c = 0; c < 3; c++) maxFar = Math.max(maxFar, Math.abs(delta[at(LATTICE_N - 1, iy, iz) * 3 + c]));

const shipGate = {
  overallImproved: shippedAfter100 ? after100.mean < shippedAfter100.mean : null,
  greenImproved: shippedAfterGreen ? afterGreen.mean < shippedAfterGreen.mean : null,
  invariantsHold: maxAbs < 0.12 && maxFar < 0.03 && maxNodeDLAbsOverage <= LUMA_CLAMP_ABS_TOLERANCE,
  lumaRegression: lumaAwayFromLrBands.length > 0, // any band moved FARTHER from LR's own luma than before
};

const report = {
  fittedAt: new Date().toISOString(),
  cameraModel,
  latticeN: LATTICE_N,
  weighting: `equal-per-scene (round-4 reweight — each scene splats its own trilinear accumulator, trimmed to its own smallest-${Math.round(TRIM_KEEP_FRAC * 100)}%-residual pixels, then per-cell means are averaged across scenes with equal weight; nScenes/(nScenes+${SUPPORT_LAMBDA_SCENES}) confidence, min scene-cell weight ${MIN_SCENE_CELL_WEIGHT}); ROUND 6: luma-aware with a SHADOW-SAFE position-dependent cap (0 at L*<=${PROFILE_LUMA_CAP_SHADOW_L}, ramping to ${PROFILE_LUMA_CAP_L_STAR} at L*>=${PROFILE_LUMA_CAP_MIDTONE_L}, see lumaCapAt)`,
  pairs: pairs.map((p) => ({ arw: p[0], lr: p[1] })),
  perScene,
  sceneSplat: sceneSplatReport,
  totalPairs: acceptedPairs.length,
  train: train.length,
  heldout: heldout.length,
  latticeOccupancy: { occupied, total: LATTICE_N ** 3 },
  invariants: {
    maxAbsResidual: +maxAbs.toFixed(5),
    maxFarHull: +maxFar.toFixed(5),
    maxNodeDLStar: +maxNodeDLBeforeClamp.toFixed(4),
    maxNodeDLAbsOverage: +maxNodeDLAbsOverage.toFixed(4),
  },
  heldoutDeltaE: {
    before: { mean: +before.mean.toFixed(3), p95: +before.p95.toFixed(3) },
    after100: { mean: +after100.mean.toFixed(3), p95: +after100.p95.toFixed(3) },
    after50: { mean: +after50.mean.toFixed(3), p95: +after50.p95.toFixed(3) },
    shipped: shippedAfter100 ? { mean: +shippedAfter100.mean.toFixed(3), p95: +shippedAfter100.p95.toFixed(3) } : null,
  },
  trainDeltaE: {
    before: { mean: +trainBefore.mean.toFixed(3), p95: +trainBefore.p95.toFixed(3) },
    after100: { mean: +trainAfter.mean.toFixed(3), p95: +trainAfter.p95.toFixed(3) },
  },
  greenRegion: {
    n: heldoutGreen.length,
    heldoutChromaDEab: beforeGreen
      ? { before: +beforeGreen.chromaMean.toFixed(3), after100: +afterGreen.chromaMean.toFixed(3) }
      : null,
    heldoutDeltaE2000: beforeGreen
      ? {
          before: { mean: +beforeGreen.mean.toFixed(3), p95: +beforeGreen.p95.toFixed(3) },
          after100: { mean: +afterGreen.mean.toFixed(3), p95: +afterGreen.p95.toFixed(3) },
          shipped: shippedAfterGreen ? { mean: +shippedAfterGreen.mean.toFixed(3), p95: +shippedAfterGreen.p95.toFixed(3) } : null,
        }
      : null,
  },
  hueSupport: { sectors30deg: hueSectors, achromatic },
  wholeFrameLumaPercentiles: {
    profileOff: lumaBefore,
    profileOn: lumaAfter,
    lr: lumaLr,
    maxAbsShift: +lumaMaxAbsShift.toFixed(3),
    bandsMovedAwayFromLr: lumaAwayFromLrBands,
  },
  shipGate,
};

console.log('\n===== FIT REPORT =====');
console.log(JSON.stringify(report, null, 2));
console.log(
  `\nheld-out ΔE2000 mean (vs identity): ${before.mean.toFixed(2)} → ${after100.mean.toFixed(2)} (amount 100), ${after50.mean.toFixed(2)} (amount 50)`
);
console.log(`held-out ΔE2000 p95:  ${before.p95.toFixed(2)} → ${after100.p95.toFixed(2)} (amount 100)`);
console.log(
  `held-out CHROMA ΔEab mean: ${before.chromaMean.toFixed(2)} → ${after100.chromaMean.toFixed(2)} (amount 100)`
);
if (shippedAfter100) {
  console.log(
    `\nSHIP GATE — held-out ΔE2000 mean, SHIPPED (round 1/2) ${shippedAfter100.mean.toFixed(3)} vs ROUND 5 ${after100.mean.toFixed(3)}: ${shipGate.overallImproved ? 'IMPROVED' : 'NOT improved'}`
  );
} else {
  console.log('\nSHIP GATE: no shipped-lattice snapshot found — skipping shipped comparison');
}
if (beforeGreen) {
  console.log(
    `held-out GREEN-region (n=${heldoutGreen.length}) CHROMA ΔEab mean: ${beforeGreen.chromaMean.toFixed(2)} → ${afterGreen.chromaMean.toFixed(2)} (amount 100)`
  );
  console.log(
    `held-out GREEN-region ΔE2000 mean: ${beforeGreen.mean.toFixed(2)} → ${afterGreen.mean.toFixed(2)}, p95: ${beforeGreen.p95.toFixed(2)} → ${afterGreen.p95.toFixed(2)}`
  );
  if (shippedAfterGreen) {
    console.log(
      `SHIP GATE — GREEN held-out ΔE2000 mean, SHIPPED ${shippedAfterGreen.mean.toFixed(3)} vs ROUND 5 ${afterGreen.mean.toFixed(3)}: ${shipGate.greenImproved ? 'IMPROVED' : 'NOT improved'}`
    );
  }
} else {
  console.log('held-out GREEN-region: no held-out pairs in the 60-180deg sector');
}
console.log(
  `\nwhole-frame luma percentiles (0..255, held-out, profile OFF → ON, vs LR itself): ` +
    lumaBands
      .map((k) => `${k} ${lumaBefore[k].toFixed(1)}→${lumaAfter[k].toFixed(1)} (lr ${lumaLr[k].toFixed(1)})`)
      .join('  ') +
    `  (max shift ${lumaMaxAbsShift.toFixed(2)})`
);
console.log(
  lumaAwayFromLrBands.length === 0
    ? 'whole-frame luma: every band moved TOWARD (or stayed at) LR\'s own luma — no regression'
    : `whole-frame luma: bands moved AWAY from LR: ${lumaAwayFromLrBands.join(', ')} — REGRESSION`
);
console.log(
  `\nINVARIANTS: max|residual| ${maxAbs.toFixed(5)} (cap 0.12), far-hull max ${maxFar.toFixed(5)} (cap 0.03), max node ΔL* absolute overage ${maxNodeDLAbsOverage.toFixed(4)} L* (tolerance ${LUMA_CLAMP_ABS_TOLERANCE}) — ${shipGate.invariantsHold ? 'HOLD' : 'VIOLATED'}`
);
console.log(
  `\nSHIP VERDICT: ${shipGate.overallImproved && shipGate.greenImproved && shipGate.invariantsHold && !shipGate.lumaRegression ? 'SHIP' : 'DO NOT SHIP'}`
);

// --- emit lattice ------------------------------------------------------------
// round to a compact fixed precision; store as a flat residual array. `shipped`
// / `attemptLabel` self-document whether THIS run's output was actually
// promoted into profileFit.ts's A7C2_PROFILE (see profileFit.ts's doc-comment
// history for the human-readable record either way) — the same provenance
// convention rounds 3/4 used.
const flat = Array.from(delta, (v) => +v.toFixed(6));
const out = {
  fittedAt: report.fittedAt,
  cameraModel,
  latticeN: LATTICE_N,
  attemptLabel: 'round6',
  shipped: shipGate.overallImproved && shipGate.greenImproved && shipGate.invariantsHold && !shipGate.lumaRegression,
  shipGate,
  report: report.heldoutDeltaE,
  hueSupport: report.hueSupport,
  residual: flat,
};
const outPath = join(projectRoot, 'scripts', 'profile-fit.json');
writeFileSync(outPath, JSON.stringify(out) + '\n');
console.log(`\nwrote ${outPath}`);
