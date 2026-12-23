/**
 * Unit tier for the export encode shaders (docs/spec/features-next-3.md A1):
 * the sRGB and Display P3 strings are pinned to what they were before the
 * AdobeRGB-compatible variant, byte for byte, so those exports cannot move.
 * Pixels are checked in the Electron tier (scripts/verify-adobergb.mjs).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { exportEncodeShader } from './graphRenderer';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

describe('exportEncodeShader', () => {
  it('sRGB and Display P3 are the shaders captured at 4be9908', () => {
    expect(sha256(exportEncodeShader('srgb'))).toBe('afc17d1056ee33f6653b8574377bd996af8bfd5278eac6fca20519dd63182fe0');
    expect(sha256(exportEncodeShader('p3'))).toBe('d0470341114cfe2b25ae9583e6098852a4a0447bf77a9fdf9490fda1daac8f63');
  });

  it('AdobeRGB uses its own matrix and pure-power curve, not the sRGB curve', () => {
    const wgsl = exportEncodeShader('adobergb');
    expect(wgsl).toContain('adobeRgbEncode(s)');
    expect(wgsl).toContain('1.151978');
    expect(wgsl).not.toContain('srgbEncode');
  });
});
