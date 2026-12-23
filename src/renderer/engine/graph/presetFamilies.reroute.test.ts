/**
 * Applying a look when either side has reroutes (features-next.md D5: a
 * reroute changes nothing about what a preset applies). The property under
 * test, for any target, look and family set:
 *
 *   dissolveReroutes(mergeScopedLook(target, look, f)) ===
 *     mergeScopedLook(dissolveReroutes(target), dissolveReroutes(look), f)
 *
 * up to edge ids and order — plus "the target's reroutes are kept where
 * their place still exists". The fixed cases are the structures the graph
 * review (2026-12-23) found writing look files that no longer open; the
 * randomized ones grow both sides from a shared ancestor the way real looks
 * and photos diverge.
 */
import { describe, expect, it } from 'vitest';
import { buildPlan, defaultGraphDoc, DEVELOP_KIND, type GraphDoc, type GraphEdge, type GraphNode } from './graphDoc';
import { ALL_FAMILY_IDS, mergeScopedLook, structuralFamilyCompatible, type PresetFamilyId } from './presetFamilies';
import { dissolveReroutes, REROUTE_KIND } from './rerouteNode';
import { defaultSpotsParams, SPOTS_KIND } from './spotsNode';
import { defaultMaskParams, MASK_KIND } from './maskNode';
import { BLEND_KIND } from './ops';
import { defaultDevelopParams } from './developNode';

const pos = { x: 0, y: 0 };
const reroute = (id: string): GraphNode => ({ id, kind: REROUTE_KIND, position: pos });

/** Every output resolves (what parseGraphDoc checks before it accepts a file); the first error otherwise. */
function renderError(g: GraphDoc): string | null {
  try {
    for (const out of g.nodes.filter((n) => n.kind === 'output')) buildPlan(g, { outputId: out.id });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Order- and edge-id-free form of a doc. */
function canon(g: GraphDoc): unknown {
  return {
    nodes: [...g.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    edges: g.edges.map((e) => `${e.source}>${e.target}:${e.targetHandle ?? ''}`).sort(),
  };
}

/** Replace the edge feeding `target`'s `handle` port with source → ids… → target. */
function spliceInto(g: GraphDoc, target: string, ids: string[], handle?: GraphEdge['targetHandle']): GraphDoc {
  const e = g.edges.find((x) => x.target === target && x.targetHandle === handle)!;
  const chain = [e.source, ...ids, target];
  const edges: GraphEdge[] = chain.slice(1).map((t, i) => ({
    id: `${e.id}-${ids[0]}-${i}`,
    source: chain[i]!,
    target: t,
    ...(i === chain.length - 2 && handle ? { targetHandle: handle } : {}),
  }));
  return { ...g, nodes: [...g.nodes, ...ids.map(reroute)], edges: [...g.edges.filter((x) => x !== e), ...edges] };
}

/** Insert a 1-in/1-out node on the edge feeding `target`'s `handle` port. */
function insertInline(g: GraphDoc, node: GraphNode, target: string, handle?: GraphEdge['targetHandle']): GraphDoc {
  const e = g.edges.find((x) => x.target === target && x.targetHandle === handle)!;
  return {
    ...g,
    nodes: [...g.nodes, node],
    edges: [
      ...g.edges.filter((x) => x !== e),
      { id: `${e.id}-${node.id}-a`, source: e.source, target: node.id },
      { id: `${e.id}-${node.id}-b`, source: node.id, target, ...(handle ? { targetHandle: handle } : {}) },
    ],
  };
}

const spotsNode = (id: string): GraphNode => ({ id, kind: SPOTS_KIND, position: pos, spots: defaultSpotsParams() });
const exposureNode = (id: string, ev = 0.3): GraphNode => ({ id, kind: 'exposure', position: pos, params: { ev } });

/** in, exp, mask, blend, out — the masked local adjustment shape. */
function maskedDoc(): GraphDoc {
  return {
    version: 1,
    nodes: [
      { id: 'in', kind: 'input', position: pos },
      exposureNode('exp', 0.5),
      { id: 'mask', kind: MASK_KIND, position: pos, mask: defaultMaskParams() },
      { id: 'blend', kind: BLEND_KIND, position: pos, params: { amount: 1 } },
      { id: 'out', kind: 'output', position: pos },
    ],
    edges: [
      { id: 'e1', source: 'in', target: 'exp' },
      { id: 'e2', source: 'in', target: 'blend', targetHandle: 'a' },
      { id: 'e3', source: 'exp', target: 'blend', targetHandle: 'b' },
      { id: 'e4', source: 'in', target: 'mask' },
      { id: 'e5', source: 'mask', target: 'blend', targetHandle: 'mask' },
      { id: 'e6', source: 'blend', target: 'out' },
    ],
  };
}

const ALL_BUT_GEOMETRY = new Set<PresetFamilyId>(ALL_FAMILY_IDS.filter((f) => f !== 'geometry'));

/** The checks every case shares: transparency, validity and the target's reroutes kept where possible. */
function expectTransparent(target: GraphDoc, look: GraphDoc, families: ReadonlySet<PresetFamilyId>, scope?: ReadonlySet<string>): GraphDoc {
  const merged = mergeScopedLook(target, look, families, scope);
  const plain = mergeScopedLook(dissolveReroutes(target), dissolveReroutes(look), families, scope);
  expect(canon(dissolveReroutes(merged))).toEqual(canon(plain));
  expect(renderError(merged)).toBe(renderError(plain));
  // every reroute in the result is fed by exactly one edge
  for (const n of merged.nodes.filter((x) => x.kind === REROUTE_KIND)) {
    expect(merged.edges.filter((e) => e.target === n.id)).toHaveLength(1);
  }
  // no edge id collisions beyond those the reroute-free graft already makes
  const dupes = (g: GraphDoc) => g.edges.length - new Set(g.edges.map((e) => e.id)).size;
  expect(dupes(merged)).toBe(dupes(plain));
  for (const fam of ['masks', 'spots', 'custom-nodes'] as const) {
    expect(structuralFamilyCompatible(target, look, fam)).toBe(
      structuralFamilyCompatible(dissolveReroutes(target), dissolveReroutes(look), fam)
    );
  }
  return merged;
}

describe('mergeScopedLook with reroutes — the review cases', () => {
  it('a look with a reroute on dev>out, applied to a target with spots before the output (review finding 1)', () => {
    const look = spliceInto(defaultGraphDoc(), 'out', ['reroute-1']);
    const target = insertInline(defaultGraphDoc(), spotsNode('spots'), 'out');
    const merged = expectTransparent(target, look, ALL_BUT_GEOMETRY);
    expect(renderError(merged)).toBeNull();
    // the reroute's place (dev feeding out) does not exist in the target: not carried over
    expect(merged.nodes.some((n) => n.kind === REROUTE_KIND)).toBe(false);
    expect(canon(merged)).toEqual(canon(mergeScopedLook(target, defaultGraphDoc(), ALL_BUT_GEOMETRY)));
  });

  it('a look with in>reroute>dev, applied to in>spots>dev (review finding 1, second shape)', () => {
    const look = spliceInto(defaultGraphDoc(), 'dev', ['reroute-1']);
    const target = insertInline(defaultGraphDoc(), spotsNode('spots'), 'dev');
    expect(renderError(expectTransparent(target, look, ALL_BUT_GEOMETRY))).toBeNull();
  });

  it('the look reroute IS carried over when its edge exists in the target', () => {
    const look = spliceInto(defaultGraphDoc(), 'out', ['reroute-1']);
    const target = insertInline(defaultGraphDoc(), spotsNode('spots'), 'dev');
    const merged = expectTransparent(target, look, ALL_BUT_GEOMETRY);
    expect(renderError(merged)).toBeNull();
    expect(merged.edges.some((e) => e.source === 'dev' && e.target === 'reroute-1')).toBe(true);
    expect(merged.edges.some((e) => e.source === 'reroute-1' && e.target === 'out')).toBe(true);
  });

  const maskedPorts: [string, GraphEdge['targetHandle']][] = [
    ['exp', undefined],
    ['blend', 'a'],
    ['blend', 'b'],
    ['blend', 'mask'],
    ['out', undefined],
    ['mask', undefined],
  ];
  for (const [node, handle] of maskedPorts) {
    it(`re-applying a look onto a target with a reroute before ${node}${handle ? `:${handle}` : ''} keeps the target as it was (review finding 2)`, () => {
      const target = spliceInto(maskedDoc(), node, ['r'], handle);
      const fams = new Set<PresetFamilyId>(['custom-nodes', 'masks']);
      const merged = expectTransparent(target, maskedDoc(), fams);
      expect(renderError(merged)).toBeNull();
      expect(merged).toEqual(target);
    });
  }

  it('custom-nodes alone from a look whose mask reaches the blend through a reroute (review finding 3)', () => {
    const look = spliceInto(maskedDoc(), 'blend', ['r'], 'mask');
    const target: GraphDoc = {
      version: 1,
      nodes: [
        { id: 'in', kind: 'input', position: pos },
        { id: 'out', kind: 'output', position: pos },
      ],
      edges: [{ id: 'e0', source: 'in', target: 'out' }],
    };
    const merged = expectTransparent(target, look, new Set(['custom-nodes']));
    expect(renderError(merged)).toBeNull();
    expect(merged.nodes.some((n) => n.kind === REROUTE_KIND)).toBe(false);
  });

  it("a develop-only apply leaves the target's structure, reroutes included, exactly as it was", () => {
    const target = spliceInto(spliceInto(maskedDoc(), 'blend', ['r1', 'r2'], 'mask'), 'out', ['r3']);
    const look = spliceInto(maskedDoc(), 'exp', ['q1']);
    const merged = expectTransparent(target, look, new Set(['basic-tone', 'curves']));
    expect(merged.edges).toEqual(target.edges);
    expect(merged.nodes.map((n) => n.id)).toEqual(target.nodes.map((n) => n.id));
  });

  it("a target reroute stays on its port when the apply grafts a spots node upstream of it", () => {
    const target = spliceInto(defaultGraphDoc(), 'out', ['r']);
    const look = insertInline(defaultGraphDoc(), spotsNode('spots'), 'out');
    const merged = expectTransparent(target, look, new Set(['spots']));
    expect(renderError(merged)).toBeNull();
    expect(merged.edges.some((e) => e.source === 'spots' && e.target === 'r')).toBe(true);
    expect(merged.edges.some((e) => e.source === 'r' && e.target === 'out')).toBe(true);
  });

  it('a reroute fanning out to two ports, and a stub reroute with no consumer, survive a re-apply', () => {
    // in feeds exp and blend:a through one reroute; a stub hangs off exp
    let target = maskedDoc();
    target = {
      ...target,
      nodes: [...target.nodes, reroute('fan'), reroute('stub')],
      edges: [
        ...target.edges.filter((e) => e.id !== 'e1' && e.id !== 'e2'),
        { id: 'f0', source: 'in', target: 'fan' },
        { id: 'f1', source: 'fan', target: 'exp' },
        { id: 'f2', source: 'fan', target: 'blend', targetHandle: 'a' },
        { id: 's0', source: 'exp', target: 'stub' },
      ],
    };
    expect(renderError(target)).toBeNull();
    const merged = expectTransparent(target, maskedDoc(), ALL_BUT_GEOMETRY);
    expect(merged).toEqual(target);
  });

  it('the same reroute id in both docs at different places never duplicates a node id', () => {
    const target = spliceInto(maskedDoc(), 'out', ['reroute-1']);
    const look = spliceInto(maskedDoc(), 'exp', ['reroute-1']);
    const merged = expectTransparent(target, look, ALL_BUT_GEOMETRY);
    const ids = merged.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(renderError(merged)).toBeNull();
  });

  it('a look reroute never lands on an out-of-scope port', () => {
    // two outputs off one dev; scope = the first output's chain
    const base = defaultGraphDoc();
    const target: GraphDoc = {
      ...base,
      nodes: [...base.nodes, { id: 'out2', kind: 'output', position: pos }],
      edges: [...base.edges, { id: 'e2', source: 'dev', target: 'out2' }],
    };
    const look = spliceInto(target, 'out2', ['r']);
    const merged = expectTransparent(target, look, ALL_BUT_GEOMETRY, new Set(['in', 'dev', 'out']));
    expect(merged.nodes.some((n) => n.id === 'r')).toBe(false);
  });
});

// --- randomized ----------------------------------------------------------------

/** mulberry32 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

/**
 * One random edit. Ids come from small pools (`pool`), so the two sides of
 * a merge collide on ids the way two photos edited from the same preset do —
 * sometimes for the same thing, sometimes for different things.
 */
function mutate(g: GraphDoc, r: () => number, pool: string): GraphDoc {
  const fresh = (prefix: string) => {
    for (let i = 1; ; i++) {
      const id = r() < 0.5 ? `${prefix}-${i}` : `${prefix}-${pool}${i}`;
      if (!g.nodes.some((n) => n.id === id || n.id === `${id}b`)) return id;
    }
  };
  const ports = g.edges.filter((e) => g.nodes.find((n) => n.id === e.target)?.kind !== REROUTE_KIND);
  if (ports.length === 0) return g;
  const e = pick(r, ports);
  const roll = r();
  if (roll < 0.35) {
    // reroute chain of 1-2 on a random port
    const id = fresh('reroute');
    const ids = r() < 0.7 ? [id] : [id, `${id}b`];
    return spliceInto(g, e.target, ids, e.targetHandle);
  }
  if (roll < 0.45) {
    // fan-out: one new reroute feeding every port the same source feeds
    const src = e.source;
    const outs = g.edges.filter((x) => x.source === src);
    const id = fresh('reroute');
    return {
      ...g,
      nodes: [...g.nodes, reroute(id)],
      edges: [
        ...g.edges.filter((x) => x.source !== src),
        { id: `fan-${id}`, source: src, target: id },
        ...outs.map((x) => ({ ...x, source: id })),
      ],
    };
  }
  if (roll < 0.5) {
    // stub reroute off a random non-output node
    const src = pick(r, g.nodes.filter((n) => n.kind !== 'output'));
    const id = fresh('reroute');
    return { ...g, nodes: [...g.nodes, reroute(id)], edges: [...g.edges, { id: `stub-${id}`, source: src.id, target: id }] };
  }
  if (e.targetHandle === 'mask') return g;
  if (roll < 0.65) return insertInline(g, spotsNode(fresh('spots')), e.target, e.targetHandle);
  if (roll < 0.8) return insertInline(g, exposureNode(fresh('x'), r()), e.target, e.targetHandle);
  // masked local adjustment on this port: src → blend:a, src → adj → blend:b, in → mask → blend:mask
  const k = fresh('blend');
  const adj = `${k}-adj`;
  const mask = `${k}-mask`;
  return {
    ...g,
    nodes: [
      ...g.nodes,
      { id: k, kind: BLEND_KIND, position: pos, params: { amount: 1 } },
      exposureNode(adj, r()),
      { id: mask, kind: MASK_KIND, position: pos, mask: defaultMaskParams() },
    ],
    edges: [
      ...g.edges.filter((x) => x !== e),
      { id: `${k}-ea`, source: e.source, target: k, targetHandle: 'a' },
      { id: `${k}-ex`, source: e.source, target: adj },
      { id: `${k}-eb`, source: adj, target: k, targetHandle: 'b' },
      { id: `${k}-em`, source: 'in', target: mask },
      { id: `${k}-emk`, source: mask, target: k, targetHandle: 'mask' },
      { id: `${k}-eo`, source: k, target: e.target, ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}) },
    ],
  };
}

function grow(g: GraphDoc, r: () => number, steps: number, pool: string): GraphDoc {
  for (let i = 0; i < steps; i++) g = mutate(g, r, pool);
  return g;
}

describe('mergeScopedLook with reroutes — randomized', () => {
  const STRUCTURAL = ['geometry', 'spots', 'masks', 'custom-nodes'] as const;

  it('dissolve(merge(t, l)) equals merge(dissolve(t), dissolve(l)) for random docs and families', () => {
    let valid = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const r = rng(seed);
      const ancestor = grow(defaultGraphDoc(), r, Math.floor(r() * 4), 'a');
      const target = grow(structuredClone(ancestor), r, Math.floor(r() * 5), 't');
      const look = grow(structuredClone(ancestor), r, Math.floor(r() * 5), 'l');
      const look2 = r() < 0.3 ? { ...look, nodes: look.nodes.map((n) => (n.kind === DEVELOP_KIND ? { ...n, develop: { ...defaultDevelopParams(), basic: { ...defaultDevelopParams().basic, ev: 1 } } } : n)) } : look;
      const families = new Set<PresetFamilyId>(ALL_FAMILY_IDS.filter((f) => !(STRUCTURAL as readonly string[]).includes(f) || r() < 0.6));
      expect(renderError(target)).toBeNull();
      expect(renderError(look2)).toBeNull();
      try {
        const merged = expectTransparent(target, look2, families);
        if (renderError(merged) === null) valid++;
        // nothing structural applied: the target's wiring, reroutes included, is untouched
        if (!['spots', 'masks', 'custom-nodes'].some((f) => families.has(f as PresetFamilyId))) {
          expect(merged.edges).toEqual(target.edges);
          expect(merged.nodes.map((n) => n.id)).toEqual(target.nodes.map((n) => n.id));
        }
      } catch (err) {
        throw new Error(`seed ${seed}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // the generator must mostly produce mergeable pairs, or the property says little
    expect(valid).toBeGreaterThan(750);
  });
});
