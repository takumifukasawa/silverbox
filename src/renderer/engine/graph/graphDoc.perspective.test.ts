/**
 * Perspective values in the document (docs/spec/perspective.md items 1, 2,
 * 8, 15–19; persistence rules in docs/brief-bank/perspective.md "保存"):
 * in memory they live on GeometryParams.perspective (required), on disk as a
 * sibling `perspective` key on the input node — never inside `geometry`,
 * written only when non-zero.
 */
import { describe, expect, it } from 'vitest';
import {
  buildPlan,
  clampGeometry,
  computeOutputDims,
  defaultGeometryParams,
  defaultGraphDoc,
  isIdentityGeometry,
  parseGraphDoc,
  sanitizeGeometry,
  serializeGraphDoc,
  SIDECAR_SCHEMA_VERSION,
  type GraphDoc,
} from './graphDoc';
import { MASK_KIND } from './maskNode';
import { buildScopedLook, mergeScopedLook } from './presetFamilies';
import { diffLook } from '../look/diffLook';

function withPerspective(vertical: number, horizontal: number): GraphDoc {
  const d = defaultGraphDoc();
  d.nodes[0] = { ...d.nodes[0]!, geometry: { ...defaultGeometryParams(), perspective: { vertical, horizontal } } };
  return d;
}

function inputOf(d: GraphDoc) {
  return d.nodes.find((n) => n.kind === 'input')!;
}

/** A schemaVersion-4 sidecar with the given raw input-node fields. */
function sidecar(inputFields: Record<string, unknown>, extraNodes: unknown[] = [], version = 4): string {
  return JSON.stringify({
    schemaVersion: version,
    createdAt: '2026-01-01T00:00:00.000Z',
    graph: {
      nodes: [{ id: 'in', type: 'input', position: { x: 0, y: 0 }, ...inputFields }, ...extraNodes, { id: 'out', type: 'output', position: { x: 1, y: 0 } }],
      edges: [{ id: 'e', from: 'in', to: 'out' }],
    },
  });
}

describe('perspective in GeometryParams', () => {
  it('defaults to zero and zero is identity', () => {
    expect(defaultGeometryParams().perspective).toEqual({ vertical: 0, horizontal: 0 });
    expect(isIdentityGeometry(defaultGeometryParams())).toBe(true);
  });

  it('non-zero perspective alone is non-identity', () => {
    expect(isIdentityGeometry({ ...defaultGeometryParams(), perspective: { vertical: 1, horizontal: 0 } })).toBe(false);
    expect(isIdentityGeometry({ ...defaultGeometryParams(), perspective: { vertical: 0, horizontal: -1 } })).toBe(false);
  });

  it('clampGeometry clamps perspective to -100..100 and keeps it', () => {
    const g = clampGeometry({ ...defaultGeometryParams(), perspective: { vertical: 150, horizontal: -250 } });
    expect(g.perspective).toEqual({ vertical: 100, horizontal: -100 });
    expect(clampGeometry({ ...defaultGeometryParams(), perspective: { vertical: 12.5, horizontal: -3 } }).perspective).toEqual({
      vertical: 12.5,
      horizontal: -3,
    });
  });

  it('sanitizeGeometry ignores a perspective found inside geometry', () => {
    const g = sanitizeGeometry({ angle: 3, perspective: { vertical: 40, horizontal: 10 } }, 'in');
    expect(g.perspective).toEqual({ vertical: 0, horizontal: 0 });
    expect(g.angle).toBe(3);
  });

  it('perspective never changes output dims', () => {
    expect(computeOutputDims(6000, 4000, withPerspective(50, -30))).toEqual({ width: 6000, height: 4000 });
  });
});

describe('perspective on disk', () => {
  it('writes a sibling key on the input node only when non-zero, never inside geometry', () => {
    const text = serializeGraphDoc(withPerspective(30, -10), null, null);
    const node = JSON.parse(text).graph.nodes[0];
    expect(node.perspective).toEqual({ vertical: 30, horizontal: -10 });
    expect(node.geometry).toEqual({ crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0, orientation: { quarterTurns: 0, flipH: false } });
    expect(Object.keys(node)).toEqual(['id', 'type', 'position', 'geometry', 'perspective', 'lens']);

    const zero = JSON.parse(serializeGraphDoc(defaultGraphDoc(), null, null)).graph.nodes[0];
    expect('perspective' in zero).toBe(false);
    expect('perspective' in zero.geometry).toBe(false);
    // one axis non-zero still writes both values
    expect(JSON.parse(serializeGraphDoc(withPerspective(0, 5), null, null)).graph.nodes[0].perspective).toEqual({ vertical: 0, horizontal: 5 });
  });

  it('keeps schemaVersion 4', () => {
    expect(SIDECAR_SCHEMA_VERSION).toBe(4);
    expect(JSON.parse(serializeGraphDoc(withPerspective(30, -10), null, null)).schemaVersion).toBe(4);
  });

  it('folds the sibling into geometry on parse and removes the raw key', () => {
    const doc = parseGraphDoc(sidecar({ geometry: { angle: 2 }, perspective: { vertical: 25, horizontal: -40 } })).graph;
    const input = inputOf(doc);
    expect(input.geometry!.perspective).toEqual({ vertical: 25, horizontal: -40 });
    expect(input.geometry!.angle).toBe(2);
    expect('perspective' in input).toBe(false);
  });

  it('round-trips through serialize/parse', () => {
    const created = '2026-01-01T00:00:00.000Z';
    const text = serializeGraphDoc(withPerspective(-60, 15), null, created);
    const again = parseGraphDoc(text).graph;
    expect(inputOf(again).geometry!.perspective).toEqual({ vertical: -60, horizontal: 15 });
    expect(serializeGraphDoc(again, null, created).replace(/"updatedAt".*/, '')).toBe(text.replace(/"updatedAt".*/, ''));
  });

  it('loads a perspective without geometry', () => {
    const input = inputOf(parseGraphDoc(sidecar({ perspective: { vertical: 10 } })).graph);
    expect(input.geometry!.perspective).toEqual({ vertical: 10, horizontal: 0 });
    expect(input.geometry!.crop).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('ignores a perspective found inside geometry on disk', () => {
    const input = inputOf(parseGraphDoc(sidecar({ geometry: { perspective: { vertical: 50, horizontal: 50 } } })).graph);
    expect(input.geometry!.perspective).toEqual({ vertical: 0, horizontal: 0 });
  });

  it('clamps out-of-range values', () => {
    const input = inputOf(parseGraphDoc(sidecar({ perspective: { vertical: 400, horizontal: -101 } })).graph);
    expect(input.geometry!.perspective).toEqual({ vertical: 100, horizontal: -100 });
  });

  it('rejects non-numbers like geometry does', () => {
    expect(() => parseGraphDoc(sidecar({ perspective: { vertical: '10' } }))).toThrow(/in\.perspective\.vertical must be a finite number/);
    expect(() => parseGraphDoc(sidecar({ perspective: { horizontal: null } }))).toThrow(/in\.perspective\.horizontal/);
    expect(() => parseGraphDoc(sidecar({ perspective: 5 }))).toThrow(/in\.perspective must be an object/);
    expect(() => parseGraphDoc(sidecar({ perspective: [] }))).toThrow(/in\.perspective must be an object/);
    expect(() => parseGraphDoc(sidecar({ perspective: [10, 5] }))).toThrow(/in\.perspective must be an object/);
  });

  it('keeps a perspective key verbatim on a non-input node', () => {
    const extra = { id: 'm', type: MASK_KIND, position: { x: 0, y: 1 }, perspective: { vertical: 'x', whatever: [1] } };
    const doc = parseGraphDoc(sidecar({}, [extra])).graph;
    const out = JSON.parse(serializeGraphDoc(doc, null, null)).graph.nodes.find((n: { id: string }) => n.id === 'm');
    expect(out.perspective).toEqual({ vertical: 'x', whatever: [1] });
  });

  it('pre-v4 coordinate migration ignores perspective', () => {
    const mask = {
      id: 'm',
      type: MASK_KIND,
      position: { x: 0, y: 1 },
      mask: { shapes: [{ type: 'radial', mode: 'add', cx: 0.3, cy: 0.6, radius: 0.2, feather: 0.5, invert: false }] },
    };
    const doc = parseGraphDoc(sidecar({ perspective: { vertical: 70, horizontal: 20 } }, [mask], 3), { width: 6000, height: 4000 }).graph;
    const shape = doc.nodes.find((n) => n.id === 'm')!.mask!.shapes[0]!;
    expect(shape).toMatchObject({ cx: 0.3, cy: 0.6, radius: 0.2 });
  });
});

describe('perspective in the plan', () => {
  it('carries { horizontal, vertical } only when non-zero', () => {
    const plan = buildPlan(withPerspective(20, -5));
    expect(plan.geometry).toBeDefined();
    expect(plan.geometry!.perspective).toEqual({ horizontal: -5, vertical: 20 });
    expect(Object.keys(plan.geometry!.perspective!)).toEqual(['horizontal', 'vertical']);

    const turned = defaultGraphDoc();
    turned.nodes[0] = { ...turned.nodes[0]!, geometry: { ...defaultGeometryParams(), angle: 4 } };
    const zeroPlan = buildPlan(turned);
    expect(zeroPlan.geometry).toBeDefined();
    expect('perspective' in zeroPlan.geometry!).toBe(false);
    expect(buildPlan(defaultGraphDoc()).geometry).toBeUndefined();
  });
});

describe('perspective in looks and presets', () => {
  it('a preset carries perspective only with the geometry family', () => {
    const src = withPerspective(33, 0);
    const target = withPerspective(-7, 8);
    const withGeo = mergeScopedLook(target, buildScopedLook(src, new Set(['geometry'])), new Set(['geometry']));
    expect(inputOf(withGeo).geometry!.perspective).toEqual({ vertical: 33, horizontal: 0 });
    const without = mergeScopedLook(target, buildScopedLook(src, new Set(['basic-tone'])), new Set(['basic-tone']));
    expect(inputOf(without).geometry!.perspective).toEqual({ vertical: -7, horizontal: 8 });
  });

  it('diffLook lists vertical and horizontal', () => {
    const a = parseGraphDoc(serializeGraphDoc(defaultGraphDoc(), null, null));
    const b = parseGraphDoc(serializeGraphDoc(withPerspective(30, -12), null, null));
    const lines = diffLook(a, b);
    expect(lines).toContain('in: perspective.vertical 0 → +30');
    expect(lines).toContain('in: perspective.horizontal 0 → -12');
    expect(diffLook(a, a)).toEqual([]);
  });
});
