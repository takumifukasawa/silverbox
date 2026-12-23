/**
 * Unit tier for the resample pass's perspective variant
 * (docs/brief-bank/perspective.md, "値が 0 のとき"): the zero-perspective
 * shader string is pinned to the pre-perspective RESAMPLE_SHADER byte for
 * byte, the uniform layout of both variants, and the variant selection.
 * Pixels are checked in the Electron tier (scripts/verify-crop.mjs).
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  isPerspectiveResampleUniform,
  resampleShader,
  resampleUniformData,
} from "./graphRenderer";
import { perspectiveK } from "../graph/perspective";

/** SHA-256 / length of RESAMPLE_SHADER captured at ec28b0c, before resampleShader() existed. */
const PRE_PERSPECTIVE_SHA256 =
  "31409f9d389acb9f3596340919c0e8aad1b148c1fbbe0c5a8fefc86104d19482";
const PRE_PERSPECTIVE_LENGTH = 6740;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const crop = { x: 0.1, y: 0.2, w: 0.5, h: 0.6 };

describe("resampleShader", () => {
  it("false is the pre-perspective shader, byte for byte", () => {
    const wgsl = resampleShader(false);
    expect(wgsl.length).toBe(PRE_PERSPECTIVE_LENGTH);
    expect(sha256(wgsl)).toBe(PRE_PERSPECTIVE_SHA256);
    expect(wgsl).not.toContain("p3");
  });

  it("true adds p3 and the guarded perspective inverse, keeping one sampler read path", () => {
    const wgsl = resampleShader(true);
    expect(wgsl).toContain("p3: vec4f,");
    expect(wgsl).toContain("let pd = 1.0 - dot(u.p3.xy, v);");
    expect(wgsl).toContain("if (pd <= 0.0001) {");
    expect(wgsl).toContain("let q = rotate(v / pd, -u.p1.x) + orientedCenter;");
    // Lens (distortion/CA/vignette) still follows q, unchanged.
    const lensTail = (s: string) => s.slice(s.indexOf("// 2. lens distortion"));
    expect(lensTail(wgsl)).toBe(lensTail(resampleShader(false)));
    expect(wgsl.match(/textureSampleLevel/g)?.length).toBe(3);
  });
});

describe("resampleUniformData", () => {
  const orientation = { quarterTurns: 0 as const, flipH: false };

  it("no perspective: 12 floats (48 bytes), same layout as before", () => {
    const data = resampleUniformData(
      { angleRad: 0.1, crop, orientation },
      undefined,
      600,
      400,
    );
    expect(data.byteLength).toBe(48);
    expect(isPerspectiveResampleUniform(data)).toBe(false);
    expect(Array.from(data)).toEqual(
      Array.from(
        new Float32Array([0.1, 0.2, 600, 400, 0.1, 0, 0, 0, 0, 0, 0, 0]),
      ),
    );
  });

  it("no geometry at all (lens-only): 48 bytes", () => {
    const data = resampleUniformData(undefined, undefined, 600, 400);
    expect(data.byteLength).toBe(48);
    expect(isPerspectiveResampleUniform(data)).toBe(false);
  });

  it("perspective: 16 floats (64 bytes), first 12 identical, p3.xy = perspectiveK against the oriented dims", () => {
    const perspective = { horizontal: -40, vertical: 75 };
    const base = resampleUniformData(
      { angleRad: 0.1, crop, orientation },
      undefined,
      600,
      400,
    );
    const data = resampleUniformData(
      { angleRad: 0.1, crop, orientation, perspective },
      undefined,
      600,
      400,
    );
    expect(data.byteLength).toBe(64);
    expect(isPerspectiveResampleUniform(data)).toBe(true);
    expect(Array.from(data.slice(0, 12))).toEqual(Array.from(base));
    const [kx, ky] = perspectiveK(perspective, 600, 400);
    expect(data[12]).toBe(Math.fround(kx));
    expect(data[13]).toBe(Math.fround(ky));
    expect(data[14]).toBe(0);
    expect(data[15]).toBe(0);
  });

  it("k uses the ORIENTED dims after a 90° turn (W and H swapped)", () => {
    const perspective = { horizontal: 30, vertical: -60 };
    const data = resampleUniformData(
      {
        angleRad: 0,
        crop,
        orientation: { quarterTurns: 1, flipH: false },
        perspective,
      },
      undefined,
      600,
      400,
    );
    // (R is the half diagonal, so swapping W/H does not change |k|; what the
    // turn changes is the axis meaning, which verify-crop checks in pixels.)
    const [kx, ky] = perspectiveK(perspective, 400, 600);
    expect(data[12]).toBe(Math.fround(kx));
    expect(data[13]).toBe(Math.fround(ky));
  });
});
