/**
 * Parametric tone curve in the document (docs/spec/features-next-3.md W6): in
 * memory it is `develop.toneCurve.parametric` (required), on disk a sibling
 * `parametricCurve` key on the Develop node, written only when it differs
 * from the defaults. Inside `develop` an older build would drop it on save;
 * an unknown node key survives (same reason as `perspective`).
 */
import { describe, expect, it } from 'vitest';
import { defaultDevelopParams, defaultParametricCurve, DEVELOP_KIND, type ParametricCurveParams } from './developNode';
import { defaultGraphDoc, parseGraphDoc, serializeGraphDoc, SIDECAR_SCHEMA_VERSION, type GraphDoc } from './graphDoc';
import { parsePresetFile, serializePreset } from './presetDoc';
import { buildScopedLook, mergeScopedLook } from './presetFamilies';

const CREATED = '2026-01-01T00:00:00.000Z';
const VALUES: ParametricCurveParams = { ...defaultParametricCurve(), highlights: -30, darks: 45, midtoneSplit: 60 };

function withParametric(parametric: ParametricCurveParams): GraphDoc {
  const d = defaultGraphDoc();
  const base = defaultDevelopParams();
  return { ...d, nodes: d.nodes.map((n) => (n.kind === DEVELOP_KIND ? { ...n, develop: { ...base, toneCurve: { ...base.toneCurve, parametric } } } : n)) };
}
const devOf = (d: GraphDoc) => d.nodes.find((n) => n.kind === DEVELOP_KIND)!;
const parametricOf = (d: GraphDoc) => devOf(d).develop!.toneCurve.parametric;
const write = (d: GraphDoc) => serializeGraphDoc(d, null, CREATED);
const rawDev = (text: string) => JSON.parse(text).graph.nodes.find((n: { type: string }) => n.type === DEVELOP_KIND);
/** A sidecar whose Develop node carries `fields` as raw JSON. */
function sidecar(fields: Record<string, unknown>): string {
  const doc = JSON.parse(write(withParametric(defaultParametricCurve())));
  Object.assign(doc.graph.nodes.find((n: { type: string }) => n.type === DEVELOP_KIND), fields);
  return JSON.stringify(doc);
}

describe('parametricCurve on disk', () => {
  it('is a sibling of develop, never inside it, and absent at the defaults', () => {
    const dev = rawDev(write(withParametric(VALUES)));
    expect(dev.parametricCurve).toEqual(VALUES);
    expect(Object.keys(dev.develop.toneCurve)).toEqual(['rgb', 'r', 'g', 'b']);
    const untouched = rawDev(write(withParametric(defaultParametricCurve())));
    expect('parametricCurve' in untouched).toBe(false);
    expect(Object.keys(untouched.develop.toneCurve)).toEqual(['rgb', 'r', 'g', 'b']);
  });

  it('keeps moved splits even while every slider is 0', () => {
    const moved = { ...defaultParametricCurve(), shadowSplit: 15 };
    expect(parametricOf(parseGraphDoc(write(withParametric(moved))).graph)).toEqual(moved);
  });

  it('round-trips, folding the key into develop, at schemaVersion 4', () => {
    const text = write(withParametric(VALUES));
    const again = parseGraphDoc(text).graph;
    expect(parametricOf(again)).toEqual(VALUES);
    expect('parametricCurve' in devOf(again)).toBe(false);
    expect(write(again).replace(/"updatedAt".*/, '')).toBe(text.replace(/"updatedAt".*/, ''));
    expect(SIDECAR_SCHEMA_VERSION).toBe(4);
  });

  it('fills missing keys, clamps, and rejects non-numbers', () => {
    expect(parametricOf(parseGraphDoc(sidecar({})).graph)).toEqual(defaultParametricCurve());
    expect(parametricOf(parseGraphDoc(sidecar({ parametricCurve: { lights: 900 } })).graph)).toEqual({ ...defaultParametricCurve(), lights: 100 });
    expect(() => parseGraphDoc(sidecar({ parametricCurve: { lights: '5' } }))).toThrow(/parametricCurve\.lights must be a finite number/);
    expect(() => parseGraphDoc(sidecar({ parametricCurve: [1] }))).toThrow(/parametricCurve must be an object/);
  });

  it('ignores a parametric block found inside develop.toneCurve', () => {
    const develop = { toneCurve: { parametric: { ...VALUES } } };
    expect(parametricOf(parseGraphDoc(sidecar({ develop })).graph)).toEqual(defaultParametricCurve());
  });

  it('is an unknown key, kept verbatim, on any other node', () => {
    const doc = JSON.parse(write(withParametric(VALUES)));
    doc.graph.nodes.find((n: { type: string }) => n.type === 'output').parametricCurve = { odd: ['x'] };
    const out = JSON.parse(write(parseGraphDoc(JSON.stringify(doc)).graph));
    expect(out.graph.nodes.find((n: { type: string }) => n.type === 'output').parametricCurve).toEqual({ odd: ['x'] });
  });
});

describe('parametricCurve in presets and shared looks (one file format)', () => {
  it("travels with the 'curves' family and only with it", () => {
    const src = withParametric(VALUES);
    const curves = buildScopedLook(src, new Set(['curves'] as const));
    const preset = parsePresetFile(serializePreset('p', curves, CREATED, undefined, ['curves']));
    expect(parametricOf(preset.look)).toEqual(VALUES);
    const target = withParametric({ ...defaultParametricCurve(), shadows: 80 });
    expect(parametricOf(mergeScopedLook(target, preset.look, new Set(['curves'] as const)))).toEqual(VALUES);

    const other = buildScopedLook(src, new Set(['hsl'] as const));
    expect(parametricOf(other)).toEqual(defaultParametricCurve());
    expect(parametricOf(mergeScopedLook(target, other, new Set(['hsl'] as const)))).toEqual({ ...defaultParametricCurve(), shadows: 80 });
  });
});
