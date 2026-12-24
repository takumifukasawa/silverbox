import { describe, it, expect } from 'vitest';
import {
  defaultGraphDoc,
  describeExportOverridesRaw,
  hasExportOverride,
  parseGraphDoc,
  resolveExportSettings,
  sanitizeExportOverrides,
  serializeGraphDoc,
  withoutExportOverride,
  type GraphDoc,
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

describe('colorSpace adobergb (docs/spec/features-next-3.md A1)', () => {
  type Wire = { graph: { nodes: { type: string; export?: object }[] } };
  const serialize = (d: GraphDoc) => JSON.parse(serializeGraphDoc(d, null, null)) as Wire;
  /** Load a look whose output carries `exp`, then save it: the overrides in memory and in the saved file. */
  const reload = (exp: object) => {
    const wire = serialize(defaultGraphDoc());
    wire.graph.nodes.find((n) => n.type === 'output')!.export = exp;
    const { graph } = parseGraphDoc(JSON.stringify(wire));
    return {
      memory: graph.nodes.find((n) => n.kind === 'output')!.export,
      file: serialize(graph).graph.nodes.find((n) => n.type === 'output')!.export,
    };
  };

  it('is stored under colorSpaceExt, which builds before it keep and ignore instead of rejecting the look', () => {
    const { memory, file } = reload({ quality: 80, colorSpaceExt: 'adobergb' });
    expect(memory).toEqual({ quality: 80, colorSpace: 'adobergb' });
    expect(file).toEqual({ quality: 80, colorSpaceExt: 'adobergb' });
  });

  it('a plain colorSpace value is accepted too, and saved in the compatible form', () => {
    expect(reload({ colorSpace: 'adobergb' })).toEqual({ memory: { colorSpace: 'adobergb' }, file: { colorSpaceExt: 'adobergb' } });
  });

  it('srgb and p3 are stored as before', () => {
    for (const colorSpace of ['srgb', 'p3']) expect(reload({ colorSpace })).toEqual({ memory: { colorSpace }, file: { colorSpace } });
  });

  it('colorSpace wins over a leftover colorSpaceExt: an older build set it later', () => {
    expect(reload({ colorSpace: 'p3', colorSpaceExt: 'adobergb' })).toEqual({ memory: { colorSpace: 'p3' }, file: { colorSpace: 'p3' } });
  });

  it("keeps a future build's colorSpaceExt value; an unknown colorSpace is still an error", () => {
    expect(reload({ colorSpaceExt: 'prophoto' })).toEqual({ memory: { colorSpaceExt: 'prophoto' }, file: { colorSpaceExt: 'prophoto' } });
    expect(() => sanitizeExportOverrides({ colorSpace: 'prophoto' }, 'out')).toThrow('out.export.colorSpace must be srgb|p3|adobergb');
  });
});
