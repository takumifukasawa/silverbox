/**
 * The engine's working color space — the SINGLE definition point.
 *
 * Silverbox develops in LINEAR Rec.2020 (COLOR.md: "scene-referred color,
 * output-referred late"). Decoding lands the camera color in Rec.2020
 * primaries (D65) and every pass exchanges linear-light `rgba16float` in that
 * space; the sRGB gamut clip and transfer curve happen only at the display /
 * export EXIT (graphRenderer's encode shaders + CanvasView's CPU mirror).
 *
 * Everything that needs the primaries matrices or the luma weights imports
 * them from HERE — shaders via the WGSL string snippets below (template
 * interpolation, same convention as the LENS_ / FX_ constants), CPU code via
 * the numeric arrays. Change a value once here and both paths move together.
 */

/** Informational id; surfaced by the __debug workingSpaceInfo() hook. */
export const WORKING_SPACE_ID = 'rec2020-linear';

type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

/**
 * Rec.2020 (linear) → sRGB (linear), D65, row-major. Standard primaries
 * conversion; applied at the exit before the sRGB curve, followed by the
 * gamut clip. `result = WORK_TO_SRGB · rgb`.
 */
export const WORK_TO_SRGB: Mat3 = [
  [1.6605, -0.5876, -0.0728],
  [-0.1246, 1.1329, -0.0083],
  [-0.0182, -0.1006, 1.1187],
];

/**
 * sRGB (linear) → Rec.2020 (linear), D65, row-major — the exact numeric
 * inverse of WORK_TO_SRGB (both D65, so their shared white maps to itself).
 * Used to retarget XYZ→display math (white balance) into the working space.
 */
export const SRGB_TO_WORK: Mat3 = [
  [0.627409, 0.32926, 0.043272],
  [0.069125, 0.919549, 0.011321],
  [0.016423, 0.088048, 0.895617],
];

/**
 * Rec.2020 (linear) → Display P3 (linear), D65, row-major — the export
 * color-space EXIT variant (Toolbar's "export-colorspace" = P3). Display P3
 * shares sRGB's transfer curve, only the primaries differ, so this matrix is
 * used exactly where WORK_TO_SRGB is, with the same sRGB curve afterward.
 *
 * Derived by composing published D65 chromaticity-to-XYZ matrices — Rec.2020
 * primaries (0.708,0.292)/(0.170,0.797)/(0.131,0.046) → XYZ, then XYZ →
 * Display P3 primaries (0.680,0.320)/(0.265,0.690)/(0.150,0.060), both against
 * the D65 white point (0.3127,0.3290) — and rounded to 4 places. Verified
 * numerically (both before and after rounding): WORK_TO_P3 · [1,1,1] =
 * [1.0000, 1.0000, 1.0000], i.e. the shared D65 white maps to itself within
 * 1e-4 (the unrounded product was within 1e-15).
 */
export const WORK_TO_P3: Mat3 = [
  [1.3436, -0.2822, -0.0614],
  [-0.0653, 1.0758, -0.0105],
  [0.0028, -0.0196, 1.0168],
];

/**
 * Display P3 (linear) → sRGB (linear), D65, row-major: the soft proof shows a
 * color already clipped to P3 on the sRGB canvas (softProof.ts). From the same
 * primaries as WORK_TO_P3, six places, rows that sum to exactly 1.
 */
export const P3_TO_SRGB: Mat3 = [
  [1.22494, -0.22494, 0],
  [-0.042057, 1.042057, 0],
  [-0.019638, -0.078636, 1.098274],
];

/**
 * Rec.2020 (linear) → Adobe RGB (1998) primaries (linear), D65, row-major —
 * the AdobeRGB-compatible export's EXIT matrix. Composed the same way as
 * WORK_TO_P3, with (0.640,0.330)/(0.210,0.710)/(0.150,0.060) as the target
 * primaries; adobeRgb.test.ts recomputes it. Six places and rows that sum to
 * exactly 1, so a 16-bit grey stays grey. Followed by the gamut clip and the
 * pure-power curve in adobeRgb.ts, not the sRGB curve.
 */
export const WORK_TO_ADOBERGB: Mat3 = [
  [1.151978, -0.097503, -0.054475],
  [-0.12455, 1.132899, -0.008349],
  [-0.02253, -0.049807, 1.072337],
];

/**
 * Luma weights used by ops and scopes (grayscale view, saturation/vibrance,
 * grading, detail luma/chroma split, waveform/vectorscope math).
 *
 * INTENTIONAL AESTHETIC CHOICE: these are the Rec.709 / sRGB weights, KEPT
 * rather than switched to Rec.2020's own (0.2627, 0.6780, 0.0593) so the feel
 * stays continuous with the Lightroom-calibrated look the ops were tuned
 * against. This is the one place to change them — a single-line edit here
 * moves every op and scope together.
 */
export const WORKING_LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

// --- WGSL snippets (one source of truth shared with the shaders) -------------

const f = (v: number): string => {
  const s = String(v);
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};

/** WGSL mat3x3f (column-major) literal for a row-major math matrix M, so that
 *  `M_wgsl * v` equals the mathematical `M · v`. */
function wgslMat3(m: Mat3): string {
  const col = (j: number) => `vec3f(${f(m[0][j]!)}, ${f(m[1][j]!)}, ${f(m[2][j]!)})`;
  return `mat3x3f(${col(0)}, ${col(1)}, ${col(2)})`;
}

/** `WORK_TO_SRGB` as an inline WGSL mat3x3f expression. */
export const WGSL_WORK_TO_SRGB = wgslMat3(WORK_TO_SRGB);

/** `WORK_TO_P3` as an inline WGSL mat3x3f expression. */
export const WGSL_WORK_TO_P3 = wgslMat3(WORK_TO_P3);

/** `P3_TO_SRGB` as an inline WGSL mat3x3f expression. */
export const WGSL_P3_TO_SRGB = wgslMat3(P3_TO_SRGB);

/** `WORK_TO_ADOBERGB` as an inline WGSL mat3x3f expression. */
export const WGSL_WORK_TO_ADOBERGB = wgslMat3(WORK_TO_ADOBERGB);

/**
 * `SRGB_TO_WORK` as an inline WGSL mat3x3f expression — the external-tool
 * hook node's re-entry conversion (task #41): its 'encoded' mode hands the
 * tool the SAME sRGB-encoded pixels ENCODE_SHADER produces (WORK_TO_SRGB +
 * the exact OETF), so reading the result back in requires the exact inverse
 * (sRGB EOTF, then this matrix) — see graphRenderer.ts's EXTERNAL_DECODE_SHADER.
 */
export const WGSL_SRGB_TO_WORK = wgslMat3(SRGB_TO_WORK);

/** `WORKING_LUMA` as an inline WGSL vec3f expression. */
export const WGSL_WORKING_LUMA = `vec3f(${f(WORKING_LUMA[0])}, ${f(WORKING_LUMA[1])}, ${f(WORKING_LUMA[2])})`;
