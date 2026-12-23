/**
 * Scene-adaptive dehaze strength (docs/spec/features-next-3.md Q4): ONE
 * scalar per photo that multiplies the dehaze slider's strength
 * (developNode.ts's packFxPixel). A per-pixel transmission map is out of
 * scope, so dehaze stays a pure colour transform and still bakes into a LUT.
 *
 * The statistic is the dark channel (He/Sun/Tang 2009): in a haze-free patch
 * at least one channel is nearly black somewhere, while haze I = J·t + A(1−t)
 * lifts that minimum towards the airlight A. So "how high does the dark
 * channel sit, relative to A" reads as "how much haze".
 *
 * It is measured on the DECODED photo (linear working space, before any
 * edit): a property of the scene, so dragging Exposure or cropping never
 * changes what Dehaze does. Dividing by A makes it exposure-independent.
 *
 * Known limit of the prior: a photo with no dark patch at all (snow, a white
 * studio) reads as hazy. DEHAZE_ADAPT_MAX bounds what that can cost.
 */
import { WORKING_LUMA } from './workingSpace';

/** The part of a PreparedImage the statistic reads. */
export interface HazeSource {
  /** Linear RGBA float pixels in the working space. */
  data: Float32Array;
  width: number;
  height: number;
}

/**
 * Cells along the long edge. Pixels are averaged into this fixed grid first,
 * so the preview and the full-size export of one photo measure the same thing
 * and sensor noise cannot fake a dark channel.
 */
const HAZE_GRID = 96;
/** Samples per cell and axis (perf cap on full-size decodes, not a feel constant). */
const HAZE_CELL_SAMPLES = 32;
/** Dark-channel patch radius in cells: 3×3 cells ≈ 3 % of the long edge, the paper's patch size. */
const HAZE_PATCH_RADIUS = 1;
/** Airlight = this percentile of cell luma: the brightest areas without letting one lamp decide. */
const HAZE_AIRLIGHT_PERCENTILE = 0.99;
/** Haze level = this percentile of the dark channel: low enough that a sky or white wall alone does not count as haze. */
const HAZE_DARK_PERCENTILE = 0.25;

/** Strength used when nothing is known about the photo: the calibrated slider as it is. */
export const DEHAZE_NEUTRAL_ADAPTATION = 1;
/**
 * LR-CALIBRATION CANDIDATES: strength = MAX · h / (h + HALF), never below MIN.
 * Fitted 2026-12-24 to Lightroom's own Dehaze +50 renders of the three
 * 2026-07-12 calibration scenes: for each, the multiplier on FX_DEHAZE_* that
 * best reproduces LR's render from LR's neutral one.
 *
 *   scene            haze level   LR wants   this curve
 *   blue hour          0.010        0.6         0.66
 *   indoor, ISO 5000   0.018        0.95        0.97
 *   hazy sunset        0.047        1.5         1.57
 *
 * MIN is the weakest strength those scenes support. Above 0.047 the curve is
 * extrapolated: no denser haze has been measured against LR yet.
 */
export const DEHAZE_ADAPT_MIN = 0.5;
export const DEHAZE_ADAPT_MAX = 2.5;
export const DEHAZE_ADAPT_HALF = 0.028;

function percentile(values: Float64Array, q: number): number {
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.floor(q * (sorted.length - 1))]!;
}

/** Dark channel relative to the airlight, 0 (none) .. 1 (flat veil); null when the image is empty or black. */
export function hazeLevel({ data, width, height }: HazeSource): number | null {
  const longEdge = Math.max(width, height);
  if (width <= 0 || height <= 0) return null;
  const cells = Math.min(HAZE_GRID, longEdge);
  const cols = Math.max(1, Math.round((width * cells) / longEdge));
  const rows = Math.max(1, Math.round((height * cells) / longEdge));
  const dark = new Float64Array(cols * rows);
  const luma = new Float64Array(cols * rows);
  const [lr, lg, lb] = WORKING_LUMA;
  for (let cy = 0; cy < rows; cy++) {
    const y0 = Math.floor((cy * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * height) / rows));
    const stepY = Math.max(1, (y1 - y0) / HAZE_CELL_SAMPLES);
    for (let cx = 0; cx < cols; cx++) {
      const x0 = Math.floor((cx * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * width) / cols));
      const stepX = Math.max(1, (x1 - x0) / HAZE_CELL_SAMPLES);
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y += stepY) {
        const row = Math.floor(y) * width;
        for (let x = x0; x < x1; x += stepX) {
          const o = (row + Math.floor(x)) * 4;
          r += data[o]!;
          g += data[o + 1]!;
          b += data[o + 2]!;
          n++;
        }
      }
      const cell = cy * cols + cx;
      dark[cell] = Math.max(0, Math.min(r, g, b) / n);
      luma[cell] = Math.max(0, (lr * r + lg * g + lb * b) / n);
    }
  }
  const airlight = percentile(luma, HAZE_AIRLIGHT_PERCENTILE);
  if (!(airlight > 0)) return null;

  const patchMin = new Float64Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let min = Infinity;
      for (let y = Math.max(0, cy - HAZE_PATCH_RADIUS); y <= Math.min(rows - 1, cy + HAZE_PATCH_RADIUS); y++) {
        for (let x = Math.max(0, cx - HAZE_PATCH_RADIUS); x <= Math.min(cols - 1, cx + HAZE_PATCH_RADIUS); x++) {
          min = Math.min(min, dark[y * cols + x]!);
        }
      }
      patchMin[cy * cols + cx] = min;
    }
  }
  return Math.min(1, percentile(patchMin, HAZE_DARK_PERCENTILE) / airlight);
}

/** Dehaze strength multiplier for a haze level (see DEHAZE_ADAPT_*). */
export function dehazeAdaptationForHaze(haze: number): number {
  return Math.max(DEHAZE_ADAPT_MIN, (DEHAZE_ADAPT_MAX * haze) / (haze + DEHAZE_ADAPT_HALF));
}

/** Per-photo memo: a decoded image is immutable, and every render of it asks again. */
const adaptations = new WeakMap<HazeSource, number>();

/** Dehaze strength multiplier for a decoded photo. */
export function dehazeAdaptationOf(image: HazeSource): number {
  let value = adaptations.get(image);
  if (value === undefined) {
    const haze = hazeLevel(image);
    value = haze === null ? DEHAZE_NEUTRAL_ADAPTATION : dehazeAdaptationForHaze(haze);
    adaptations.set(image, value);
  }
  return value;
}

/** Weak: this must not keep a closed photo's pixels alive. */
let openPhoto: WeakRef<HazeSource> | null = null;

/**
 * Main-thread record of the photo on screen, set where it is handed to the
 * render worker (renderClient.ts's setImage). LUT export and the CPU reference
 * plan the open photo from its WB model alone; this gives them the same
 * strength the worker computes from the pixels it was sent.
 */
export function setOpenPhotoForDehaze(image: HazeSource): void {
  openPhoto = new WeakRef(image);
}

/** Strength for the open photo; the calibrated one while none is open. */
export function openPhotoDehazeAdaptation(): number {
  const image = openPhoto?.deref();
  return image ? dehazeAdaptationOf(image) : DEHAZE_NEUTRAL_ADAPTATION;
}
