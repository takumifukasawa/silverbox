import { describe, it, expect } from 'vitest';
import {
  describeExportOverridesRaw,
  hasExportOverride,
  resolveExportSettings,
  sanitizeExportOverrides,
  withoutExportOverride,
  type GraphNode,
} from './graphDoc';

// Per-output export overrides and output sharpening
// (docs/spec/features-next-2.md F3/F4).

function outputNode(exportOverrides?: object): GraphNode {
  return {
    id: 'out',
    kind: 'output',
    position: { x: 0, y: 0 },
    ...(exportOverrides ? { export: exportOverrides } : {}),
  } as GraphNode;
}

describe('sanitizeExportOverrides sharpen', () => {
  it('accepts every strength and rejects anything else', () => {
    for (const v of ['none', 'low', 'standard', 'high'] as const) {
      expect(sanitizeExportOverrides({ sharpen: v }, 'out')).toEqual({ sharpen: v });
    }
    expect(() => sanitizeExportOverrides({ sharpen: 'max' }, 'out')).toThrow('out.export.sharpen must be none|low|standard|high');
    expect(() => sanitizeExportOverrides({ sharpen: 2 }, 'out')).toThrow(/export\.sharpen/);
  });

  it('absent stays absent (inherit)', () => {
    expect(sanitizeExportOverrides({ quality: 80 }, 'out')).toEqual({ quality: 80 });
  });

  it('keeps unknown keys verbatim, next to the validated known ones', () => {
    const out = sanitizeExportOverrides({ quality: 150, futureKey: { a: [1, 2] }, other: 'x', gone: undefined }, 'out');
    expect(out).toEqual({ quality: 100, futureKey: { a: [1, 2] }, other: 'x' });
  });

  it('does not let a "__proto__" key change the prototype', () => {
    const out = sanitizeExportOverrides(JSON.parse('{"__proto__": {"polluted": true}, "sharpen": "low"}'), 'out');
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect((out as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('resolveExportSettings sharpen precedence', () => {
  it('output override, then the dialog/CLI value, then nothing (the caller defaults to none)', () => {
    expect(resolveExportSettings(outputNode({ sharpen: 'high' }), { sharpen: 'low' }).sharpen).toBe('high');
    expect(resolveExportSettings(outputNode({ sharpen: 'none' }), { sharpen: 'high' }).sharpen).toBe('none');
    expect(resolveExportSettings(outputNode({ quality: 70 }), { sharpen: 'standard' }).sharpen).toBe('standard');
    expect(resolveExportSettings(outputNode(), {}).sharpen).toBeUndefined();
  });

  it('returns only the known fields, so an unknown override key never reaches the encoder', () => {
    const resolved = resolveExportSettings(outputNode(sanitizeExportOverrides({ futureKey: 1, sharpen: 'low' }, 'out')), {});
    expect(Object.keys(resolved).sort()).toEqual(['colorSpace', 'maxDim', 'metadata', 'quality', 'sharpen']);
    expect(resolved.sharpen).toBe('low');
  });
});

describe('describeExportOverridesRaw sharpen', () => {
  it('shows the sharpen override last', () => {
    expect(describeExportOverridesRaw({ quality: 80, sharpen: 'standard' })).toBe('q80 · sharpen:standard');
    expect(describeExportOverridesRaw({ futureKey: 1 } as never)).toBeNull();
  });
});

describe('removing one override', () => {
  it('drops that key only, keeps the unknown ones, and leaves the node alone', () => {
    const node = outputNode({ quality: 80, maxDim: null, futureKey: { a: 1 } });
    expect(withoutExportOverride(node, 'quality')).toEqual({ maxDim: null, futureKey: { a: 1 } });
    expect(node.export).toEqual({ quality: 80, maxDim: null, futureKey: { a: 1 } });
    expect(withoutExportOverride(outputNode(), 'quality')).toEqual({});
  });

  it('a present null (full resolution) counts as an override', () => {
    expect(hasExportOverride(outputNode({ maxDim: null }), 'maxDim')).toBe(true);
    expect(hasExportOverride(outputNode({ maxDim: null }), 'quality')).toBe(false);
    expect(hasExportOverride(undefined, 'quality')).toBe(false);
  });
});
