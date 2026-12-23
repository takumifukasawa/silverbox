/**
 * Reroute node (docs/spec/features-next.md D5/D6), engine side: a reroute is
 * transparent — buildPlan compiles a graph with reroutes to exactly the same
 * steps as the graph without them, through chains, fan-out and mask edges;
 * the sidecar accepts the kind without a schema bump; LUT export, preset
 * scoping and the look diff see the same result as without the reroute.
 */
import { describe, expect, it } from 'vitest';
import {
  buildPlan,
  cpuEvalPlan,
  defaultGeometryParams,
  defaultLensParams,
  DEVELOP_KIND,
  isBypassableNodeKind,
  parseGraphDoc,
  serializeGraphDoc,
  SIDECAR_SCHEMA_VERSION,
  type GraphDoc,
  type GraphEdge,
  type GraphNode,
  type RenderPlan,
} from './graphDoc';
import { defaultDevelopParams } from './developNode';
import { defaultMaskParams, MASK_KIND } from './maskNode';
import { BLEND_KIND } from './ops';
import { dissolveReroutes, edgesThroughReroute, maskEdgesThroughReroute, REROUTE_KIND, rerouteOrigin } from './rerouteNode';
import { ALL_FAMILY_IDS, buildScopedLook, mergeScopedLook, type PresetFamilyId } from './presetFamilies';
import { buildLutExport } from '../color/lutExport';
import { DEFAULT_WB_MODEL } from '../color/whiteBalance';
import { diffLook } from '../look/diffLook';

const reroute = (id: string): GraphNode => ({ id, kind: REROUTE_KIND, position: { x: 0, y: 0 } });

/**
 * in → dev (ev +0.7) → blend.b; in → blend.a; in → mask → blend.mask;
 * blend → exposure (+0.3) → out. Every step has a CPU mirror.
 */
function base(): GraphDoc {
  const develop = defaultDevelopParams();
  develop.basic.ev = 0.7;
  return {
    version: 1,
    nodes: [
      { id: 'in', kind: 'input', position: { x: 0, y: 0 }, geometry: defaultGeometryParams(), lens: defaultLensParams() },
      { id: 'dev', kind: DEVELOP_KIND, position: { x: 100, y: 0 }, develop },
      { id: 'mask', kind: MASK_KIND, position: { x: 100, y: 100 }, mask: defaultMaskParams() },
      { id: 'blend', kind: BLEND_KIND, position: { x: 200, y: 0 }, params: { amount: 1 } },
      { id: 'x', kind: 'exposure', position: { x: 300, y: 0 }, params: { ev: 0.3 } },
      { id: 'out', kind: 'output', position: { x: 400, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'in', target: 'dev' },
      { id: 'e2', source: 'in', target: 'blend', targetHandle: 'a' },
      { id: 'e3', source: 'dev', target: 'blend', targetHandle: 'b' },
      { id: 'e4', source: 'in', target: 'mask' },
      { id: 'e5', source: 'mask', target: 'blend', targetHandle: 'mask' },
      { id: 'e6', source: 'blend', target: 'x' },
      { id: 'e7', source: 'x', target: 'out' },
    ],
  };
}

/** Replace edge `edgeId` with source → r1 → … → rn → target (same port on the last hop). */
function splice(g: GraphDoc, edgeId: string, ids: string[]): GraphDoc {
  const e = g.edges.find((x) => x.id === edgeId)!;
  const chain = [e.source, ...ids, e.target];
  const edges: GraphEdge[] = chain.slice(1).map((target, i) => ({
    id: `${edgeId}-${i}`,
    source: chain[i]!,
    target,
    ...(i === chain.length - 2 && e.targetHandle ? { targetHandle: e.targetHandle } : {}),
  }));
  return { ...g, nodes: [...g.nodes, ...ids.map(reroute)], edges: [...g.edges.filter((x) => x.id !== edgeId), ...edges] };
}

/** A plan's steps without closures/buffers' identity: what a renderer executes, in order. */
function shape(plan: RenderPlan): unknown {
  return {
    output: plan.output,
    steps: plan.steps.map((s) => {
      const { cpu: _cpu, ...rest } = s as typeof s & { cpu?: unknown };
      return rest;
    }),
  };
}

const PIXELS: [number, number, number][] = [
  [0.02, 0.4, 0.9],
  [0.5, 0.5, 0.5],
  [1.3, 0.1, 0.0],
];

function expectSameRender(a: GraphDoc, b: GraphDoc): void {
  const pa = buildPlan(a);
  const pb = buildPlan(b);
  expect(shape(pb)).toEqual(shape(pa));
  for (const [i, px] of PIXELS.entries()) {
    const x = 10 + 37 * i;
    expect(cpuEvalPlan(pb, px, x, 20, 100, 80)).toEqual(cpuEvalPlan(pa, px, x, 20, 100, 80));
  }
}

describe('buildPlan with reroutes', () => {
  it('a reroute on any edge — image or mask — compiles to the same steps', () => {
    const g = base();
    for (const edgeId of ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7']) expectSameRender(g, splice(g, edgeId, ['r1']));
  });

  it('chains of reroutes are transparent too', () => {
    const g = base();
    expectSameRender(g, splice(splice(g, 'e5', ['r1', 'r2', 'r3']), 'e3', ['r4', 'r5']));
  });

  it('a reroute fanning out to several inputs (a and b of one blend, and an output)', () => {
    const g: GraphDoc = {
      ...base(),
      edges: [
        { id: 'e1', source: 'in', target: 'dev' },
        { id: 'e2', source: 'dev', target: 'blend', targetHandle: 'a' },
        { id: 'e3', source: 'dev', target: 'blend', targetHandle: 'b' },
        { id: 'e4', source: 'in', target: 'mask' },
        { id: 'e5', source: 'mask', target: 'blend', targetHandle: 'mask' },
        { id: 'e6', source: 'blend', target: 'x' },
        { id: 'e7', source: 'x', target: 'out' },
      ],
    };
    const fanned: GraphDoc = {
      ...g,
      nodes: [...g.nodes, reroute('r1')],
      edges: [
        ...g.edges.filter((e) => e.id !== 'e2' && e.id !== 'e3'),
        { id: 'r-in', source: 'dev', target: 'r1' },
        { id: 'r-a', source: 'r1', target: 'blend', targetHandle: 'a' },
        { id: 'r-b', source: 'r1', target: 'blend', targetHandle: 'b' },
      ],
    };
    expectSameRender(g, fanned);
  });

  it('a bypassed mask node seen through reroutes still makes the blend drop its mask', () => {
    const g = base();
    g.nodes = g.nodes.map((n) => (n.id === 'mask' ? { ...n, disabled: true } : n));
    const plan = buildPlan(splice(g, 'e5', ['r1', 'r2']));
    const blend = plan.steps.find((s) => s.type === 'blend');
    expect(blend && 'srcMask' in blend ? blend.srcMask : 'absent').toBe('absent');
    expectSameRender(g, splice(g, 'e5', ['r1', 'r2']));
  });

  it('a reroute marked disabled in a hand-edited file still passes through', () => {
    const g = splice(base(), 'e5', ['r1']);
    g.nodes = g.nodes.map((n) => (n.id === 'r1' ? { ...n, disabled: true } : n));
    expectSameRender(base(), g);
  });

  it('nodeSteps has no entry for a reroute (no thumbnail of its own)', () => {
    const plan = buildPlan(splice(base(), 'e6', ['r1']));
    expect('r1' in plan.nodeSteps).toBe(false);
    expect(plan.nodeSteps['blend']).toBe(buildPlan(base()).nodeSteps['blend']);
  });

  it('a dangling reroute is fine while unreachable, an error once wired to the output', () => {
    const g = base();
    const dangling: GraphDoc = { ...g, nodes: [...g.nodes, reroute('r1')] };
    expectSameRender(g, dangling);
    const wired: GraphDoc = {
      ...dangling,
      edges: [...g.edges.filter((e) => e.id !== 'e7'), { id: 'ex', source: 'r1', target: 'out' }],
    };
    expect(() => buildPlan(wired)).toThrow(/needs exactly one input/);
  });

  it('a cycle through reroutes is rejected', () => {
    const g = splice(base(), 'e6', ['r1']);
    const cyc: GraphDoc = {
      ...g,
      edges: g.edges.map((e) => (e.id === 'e2' ? { ...e, source: 'r1' } : e)),
    };
    expect(() => buildPlan(cyc)).toThrow(/cycle/);
  });

  it('reroutes are never bypassable', () => {
    expect(isBypassableNodeKind(REROUTE_KIND)).toBe(false);
  });
});

describe('sidecar', () => {
  it('round-trips a reroute as type "reroute" without a schema bump', () => {
    const g = splice(base(), 'e5', ['r1']);
    const text = serializeGraphDoc(g, null, null);
    const raw = JSON.parse(text);
    expect(raw.schemaVersion).toBe(SIDECAR_SCHEMA_VERSION);
    expect(SIDECAR_SCHEMA_VERSION).toBe(4);
    expect(raw.graph.nodes.find((n: { id: string }) => n.id === 'r1')).toEqual({ id: 'r1', type: 'reroute', position: { x: 0, y: 0 } });
    const parsed = parseGraphDoc(text).graph;
    expect(parsed.nodes.find((n) => n.id === 'r1')?.kind).toBe(REROUTE_KIND);
    expectSameRender(base(), parsed);
  });
});

describe('graph helpers', () => {
  it('rerouteOrigin walks up a chain; undefined when it dangles', () => {
    const g = splice(base(), 'e5', ['r1', 'r2']);
    expect(rerouteOrigin(g, 'r2')).toBe('mask');
    expect(rerouteOrigin(g, 'blend')).toBe('blend');
    expect(rerouteOrigin({ ...g, nodes: [...g.nodes, reroute('lone')] }, 'lone')).toBeUndefined();
  });

  it('edgesThroughReroute / maskEdgesThroughReroute list the real consumers', () => {
    const g = splice(base(), 'e5', ['r1', 'r2']);
    expect(edgesThroughReroute(g, 'r1').map((e) => e.target)).toEqual(['blend']);
    expect([...maskEdgesThroughReroute(g, 'r1')]).toEqual(['e5-2']);
  });

  it('dissolveReroutes restores the plain wiring', () => {
    const g = base();
    const d = dissolveReroutes(splice(splice(g, 'e5', ['r1', 'r2']), 'e7', ['r3']));
    expect(d.nodes.map((n) => n.id).sort()).toEqual(g.nodes.map((n) => n.id).sort());
    const sig = (x: GraphDoc) => x.edges.map((e) => `${e.source}>${e.target}:${e.targetHandle ?? ''}`).sort();
    expect(sig(d)).toEqual(sig(g));
    expect(dissolveReroutes(g)).toBe(g);
  });
});

describe('consumers that see through reroutes', () => {
  const withReroutes = () => splice(splice(splice(base(), 'e5', ['r1', 'r2']), 'e3', ['r3']), 'e7', ['r4']);

  it('LUT export is byte-identical', () => {
    const a = buildLutExport(base(), DEFAULT_WB_MODEL, undefined, 't');
    const b = buildLutExport(withReroutes(), DEFAULT_WB_MODEL, undefined, 't');
    expect(b.cubeText).toBe(a.cubeText);
    expect(b.skipped).toEqual(a.skipped);
  });

  it('the look diff ignores inserted reroutes', () => {
    expect(diffLook({ graph: base(), rating: 0 }, { graph: withReroutes(), rating: 0 })).toEqual([]);
  });

  const familySets: PresetFamilyId[][] = [
    [...ALL_FAMILY_IDS],
    ALL_FAMILY_IDS.filter((f) => f !== 'masks'),
    ALL_FAMILY_IDS.filter((f) => f !== 'custom-nodes'),
    ALL_FAMILY_IDS.filter((f) => f !== 'masks' && f !== 'custom-nodes'),
  ];

  it('saving a preset renders the same with and without reroutes, for every structural family choice', () => {
    for (const fams of familySets) {
      const set = new Set(fams);
      expectSameRender(buildScopedLook(base(), set), buildScopedLook(withReroutes(), set));
    }
  });

  it('applying a preset that carries reroutes renders the same as one without', () => {
    // Targets share the look's ids (the case the by-id graft is built for):
    // one with different values, one that lacks the mask entirely.
    const retuned = base();
    retuned.nodes = retuned.nodes.map((n) => (n.id === 'x' ? { ...n, params: { ev: -0.4 } } : n));
    const unmasked = base();
    unmasked.nodes = unmasked.nodes.filter((n) => n.id !== 'mask');
    unmasked.edges = unmasked.edges.filter((e) => e.id !== 'e4' && e.id !== 'e5');
    for (const target of [retuned, unmasked]) {
      for (const fams of familySets) {
        const set = new Set(fams);
        const plain = mergeScopedLook(target, buildScopedLook(base(), set), set);
        const routed = mergeScopedLook(target, buildScopedLook(withReroutes(), set), set);
        expectSameRender(plain, routed);
      }
    }
  });
});
