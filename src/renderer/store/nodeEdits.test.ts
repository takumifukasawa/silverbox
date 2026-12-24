/**
 * Unit tier for nodeEdits.ts (docs/spec/features-next.md D, items 2 and 4 —
 * the store side): the pure graph rules behind the node editor's multi-node
 * delete / bypass / move and the drag-from-port add. The store wrappers
 * (one undo entry each, batch-export freeze) are covered in
 * appStore.nodeEdits.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { defaultGraphDoc, defaultParams, type GraphDoc, type GraphEdge, type GraphNode } from '../engine/graph/graphDoc';
import { BLEND_KIND } from '../engine/graph/ops';
import { defaultMaskParams, MASK_KIND } from '../engine/graph/maskNode';
import { defaultImageParams, IMAGE_KIND } from '../engine/graph/imageNode';
import { REROUTE_KIND } from '../engine/graph/rerouteNode';
import {
  ADDABLE_KINDS,
  addableKindsForPort,
  addNodeAtPort,
  graphError,
  insertRerouteOnEdge,
  isRemovableNode,
  MASK_SOURCE_KINDS,
  moveNodesInGraph,
  removeNodeFromGraph,
  removeSelection,
  toggleBypass,
} from './nodeEdits';

const AS_SHOT = { wbAsShot: { temp: 5000, tint: 0 } };

function node(id: string, kind: GraphNode['kind'], extra: Partial<GraphNode> = {}): GraphNode {
  return { id, kind, position: { x: 0, y: 0 }, ...extra };
}

function edge(id: string, source: string, target: string, targetHandle?: 'a' | 'b' | 'mask'): GraphEdge {
  return { id, source, target, ...(targetHandle ? { targetHandle } : {}) };
}

/**
 * in → x1 → x2 → bl(a); x1 → bl(b); x2 → m1 → bl(mask); bl → x3 → out;
 * x2 → out2; img → x4 (a dangling side branch). Covers chain bypass, blend
 * 'a' bypass, mask-port drops, fan-out and two outputs.
 */
function richGraph(): GraphDoc {
  return {
    version: 1,
    nodes: [
      node('in', 'input'),
      node('x1', 'exposure', { params: defaultParams('exposure') }),
      node('x2', 'contrast', { params: defaultParams('contrast') }),
      node('m1', MASK_KIND, { mask: defaultMaskParams() }),
      node('bl', BLEND_KIND, { params: defaultParams(BLEND_KIND) }),
      node('x3', 'saturation', { params: defaultParams('saturation') }),
      node('out', 'output'),
      node('out2', 'output'),
      node('img', IMAGE_KIND, { image: defaultImageParams() }),
      node('x4', 'brightness', { params: defaultParams('brightness') }),
    ],
    edges: [
      edge('e1', 'in', 'x1'),
      edge('e2', 'x1', 'x2'),
      edge('e3', 'x2', 'bl', 'a'),
      edge('e4', 'x1', 'bl', 'b'),
      edge('e5', 'x2', 'm1'),
      edge('e6', 'm1', 'bl', 'mask'),
      edge('e7', 'bl', 'x3'),
      edge('e8', 'x3', 'out'),
      edge('e9', 'x2', 'out2'),
      edge('e10', 'img', 'x4'),
    ],
  };
}

/** Edge ids are allocated by nextId and depend on order; the wiring does not. */
function wiring(g: GraphDoc): string[] {
  return g.edges.map((e) => `${e.source}->${e.target}:${e.targetHandle ?? ''}`).sort();
}

function expectWellFormed(g: GraphDoc): void {
  const ids = new Set(g.nodes.map((n) => n.id));
  for (const e of g.edges) {
    expect(ids.has(e.source), `dangling source in ${e.id}`).toBe(true);
    expect(ids.has(e.target), `dangling target in ${e.id}`).toBe(true);
  }
  const ports = g.edges.map((e) => `${e.target}:${e.targetHandle ?? ''}`);
  expect(new Set(ports).size, 'two edges into one port').toBe(ports.length);
  const edgeIds = g.edges.map((e) => e.id);
  expect(new Set(edgeIds).size, 'duplicate edge id').toBe(edgeIds.length);
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}

function subsets<T>(xs: T[], maxSize: number): T[][] {
  const out: T[][] = [[]];
  for (const x of xs) {
    for (const s of out.slice()) if (s.length < maxSize) out.push([...s, x]);
  }
  return out.filter((s) => s.length > 0);
}

function sequential(g: GraphDoc, order: string[]): GraphDoc {
  let cur = g;
  for (const id of order) cur = removeNodeFromGraph(cur, id) ?? cur;
  return cur;
}

describe('removeNodeFromGraph (today\'s single-node rule)', () => {
  it('bypasses a chain node, keeping handles', () => {
    const g = removeNodeFromGraph(richGraph(), 'x2')!;
    expect(wiring(g)).toContain('x1->bl:a');
    expect(wiring(g)).toContain('x1->m1:');
    expect(wiring(g)).toContain('x1->out2:');
  });
  it('bypasses a blend through its a input', () => {
    const g = removeNodeFromGraph(richGraph(), 'bl')!;
    expect(wiring(g)).toContain('x2->x3:');
    expect(wiring(g).some((w) => w.includes('bl'))).toBe(false);
  });
  it('drops a mask-port edge instead of rewiring color into it', () => {
    const g = removeNodeFromGraph(richGraph(), 'm1')!;
    expect(wiring(g).some((w) => w.endsWith('bl:mask'))).toBe(false);
  });
  it('refuses the input and the last output', () => {
    expect(removeNodeFromGraph(richGraph(), 'in')).toBeNull();
    expect(removeNodeFromGraph(defaultGraphDoc(), 'out')).toBeNull();
    expect(isRemovableNode(richGraph(), 'out')).toBe(true);
  });
});

describe('removeSelection', () => {
  const deletable = ['x1', 'x2', 'm1', 'bl', 'x3', 'img', 'x4', 'out2'];

  it('equals one-by-one deletion in every order (wiring), with no dangling or duplicate edges', () => {
    let cases = 0;
    for (const set of subsets(deletable, 4)) {
      const batch = removeSelection(richGraph(), set, [], null);
      expectWellFormed(batch.graph);
      expect(batch.removedNodeIds.sort()).toEqual([...set].sort());
      for (const order of permutations(set)) {
        const seq = sequential(richGraph(), order);
        expectWellFormed(seq);
        expect(wiring(batch.graph), `order ${order.join(',')}`).toEqual(wiring(seq));
        cases++;
      }
    }
    expect(cases).toBeGreaterThan(500);
  });

  it('skips the input and keeps the active output when every output is selected', () => {
    const all = richGraph().nodes.map((n) => n.id);
    const r = removeSelection(richGraph(), all, [], 'out2');
    expect(r.skippedNodeIds.sort()).toEqual(['in', 'out2']);
    expect(r.graph.nodes.map((n) => n.id).sort()).toEqual(['in', 'out2']);
    expectWellFormed(r.graph);
    // fallback keeper: the first output in doc order
    const r2 = removeSelection(richGraph(), ['out', 'out2'], [], null);
    expect(r2.skippedNodeIds).toEqual(['out']);
    expect(r2.removedNodeIds).toEqual(['out2']);
  });

  it('lets an edge between two deleted nodes go with them (A→X→Y→B becomes A→B)', () => {
    // marquee over x1 and x2 also selects the x1→x2 edge
    const r = removeSelection(richGraph(), ['x1', 'x2'], ['e2'], null);
    expect(r.removedEdgeIds).toEqual([]);
    expect(wiring(r.graph)).toContain('in->bl:a');
    expect(wiring(r.graph)).toEqual(wiring(sequential(richGraph(), ['x1', 'x2'])));
  });

  it('removes selected edges that touch no deleted node, plus the nodes, in one result', () => {
    const r = removeSelection(richGraph(), ['x3'], ['e10', 'e9'], null);
    expect(r.removedEdgeIds.sort()).toEqual(['e10', 'e9']);
    expect(wiring(r.graph)).toContain('bl->out:');
    expect(wiring(r.graph).some((w) => w.startsWith('img->'))).toBe(false);
    expect(wiring(r.graph).some((w) => w.endsWith('out2:'))).toBe(false);
    expectWellFormed(r.graph);
  });

  it('keeps an edge-only selection on an undeletable node', () => {
    const r = removeSelection(richGraph(), ['in'], ['e1'], null);
    expect(r.skippedNodeIds).toEqual(['in']);
    expect(r.removedEdgeIds).toEqual(['e1']);
  });

  it('returns the same graph when nothing is deleted', () => {
    const g = richGraph();
    expect(removeSelection(g, ['in', 'nope'], ['nope'], null).graph).toBe(g);
  });
});

describe('toggleBypass', () => {
  it('disables all when any is enabled, enables all when all are disabled', () => {
    const g = richGraph();
    const mixed: GraphDoc = { ...g, nodes: g.nodes.map((n) => (n.id === 'x1' ? { ...n, disabled: true } : n)) };
    const off = toggleBypass(mixed, ['x1', 'x2', 'bl'])!;
    expect(off.nodes.filter((n) => n.disabled).map((n) => n.id).sort()).toEqual(['bl', 'x1', 'x2']);
    const on = toggleBypass(off, ['x1', 'x2', 'bl'])!;
    expect(on.nodes.some((n) => n.disabled)).toBe(false);
    // `disabled` is removed, not set false (serialized only when true)
    expect(on.nodes.find((n) => n.id === 'x1')!).not.toHaveProperty('disabled', false);
  });
  it('ignores non-bypassable kinds and returns null when nothing applies', () => {
    const g = richGraph();
    expect(toggleBypass(g, ['in', 'out', 'img'])).toBeNull();
    const r = toggleBypass(g, ['in', 'x3'])!;
    expect(r.nodes.find((n) => n.id === 'in')!.disabled).toBeUndefined();
    expect(r.nodes.find((n) => n.id === 'x3')!.disabled).toBe(true);
  });
});

describe('moveNodesInGraph', () => {
  it('moves only nodes whose position changed; null when none did', () => {
    const g = richGraph();
    expect(moveNodesInGraph(g, { x1: { x: 0, y: 0 }, nope: { x: 5, y: 5 } })).toBeNull();
    const r = moveNodesInGraph(g, { x1: { x: 10, y: 20 }, x2: { x: 0, y: 0 } })!;
    expect(r.nodes.find((n) => n.id === 'x1')!.position).toEqual({ x: 10, y: 20 });
    expect(r.nodes.find((n) => n.id === 'x2')).toBe(g.nodes.find((n) => n.id === 'x2'));
  });
});

describe('addableKindsForPort', () => {
  const g = richGraph();
  it('from an output port lists every kind with an input', () => {
    const kinds = addableKindsForPort(g, { nodeId: 'x1', side: 'source' });
    expect(kinds).not.toContain(IMAGE_KIND);
    expect(kinds).toContain('output');
    expect(kinds).toContain(BLEND_KIND);
    expect(kinds.length).toBe(ADDABLE_KINDS.length - 1);
  });
  it('from an input port lists every kind with an output', () => {
    const kinds = addableKindsForPort(g, { nodeId: 'x3', side: 'target' });
    expect(kinds).not.toContain('output');
    expect(kinds).toContain(IMAGE_KIND);
    expect(addableKindsForPort(g, { nodeId: 'bl', side: 'target', handle: 'b' })).toEqual(kinds);
  });
  it('from a mask input lists only kinds that produce a mask', () => {
    expect(addableKindsForPort(g, { nodeId: 'bl', side: 'target', handle: 'mask' })).toEqual([MASK_KIND, IMAGE_KIND]);
  });
  it('lists nothing for ports that do not exist', () => {
    expect(addableKindsForPort(g, { nodeId: 'out', side: 'source' })).toEqual([]);
    expect(addableKindsForPort(g, { nodeId: 'in', side: 'target' })).toEqual([]);
    expect(addableKindsForPort(g, { nodeId: 'img', side: 'target' })).toEqual([]);
    expect(addableKindsForPort(g, { nodeId: 'bl', side: 'target' })).toEqual([]);
    expect(addableKindsForPort(g, { nodeId: 'x3', side: 'target', handle: 'a' })).toEqual([]);
    expect(addableKindsForPort(g, { nodeId: 'nope', side: 'source' })).toEqual([]);
  });
});

describe('addNodeAtPort', () => {
  const at = { x: 123, y: 456 };

  it('from an output port connects the new node\'s input', () => {
    const r = addNodeAtPort(richGraph(), 'tonecurve', { nodeId: 'x3', side: 'source' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    expect(r.graph.nodes.find((n) => n.id === r.nodeId)!.position).toEqual(at);
    expect(wiring(r.graph)).toContain(`x3->${r.nodeId}:`);
    expect(r.graph.edges.length).toBe(richGraph().edges.length + 1);
    expectWellFormed(r.graph);
  });

  it('a blend added from an output port gets the source on both a and b', () => {
    const r = addNodeAtPort(richGraph(), BLEND_KIND, { nodeId: 'x3', side: 'source' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    expect(wiring(r.graph)).toEqual(expect.arrayContaining([`x3->${r.nodeId}:a`, `x3->${r.nodeId}:b`]));
  });

  it('an output added from an output port is a new connected output', () => {
    const r = addNodeAtPort(richGraph(), 'output', { nodeId: 'bl', side: 'source' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    expect(wiring(r.graph)).toContain(`bl->${r.nodeId}:`);
  });

  it('from an input port replaces the edge there and splices the old source in', () => {
    const r = addNodeAtPort(richGraph(), 'vibrance', { nodeId: 'x3', side: 'target' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    const w = wiring(r.graph);
    expect(w).not.toContain('bl->x3:');
    expect(w).toEqual(expect.arrayContaining([`bl->${r.nodeId}:`, `${r.nodeId}->x3:`]));
    expectWellFormed(r.graph);
    expect(graphError(r.graph)).toBeNull();
  });

  it('from a blend b port keeps the handle', () => {
    const r = addNodeAtPort(richGraph(), 'exposure', { nodeId: 'bl', side: 'target', handle: 'b' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    expect(wiring(r.graph)).toEqual(expect.arrayContaining([`x1->${r.nodeId}:`, `${r.nodeId}->bl:b`]));
    expect(wiring(r.graph)).not.toContain('x1->bl:b');
  });

  it('a mask from a mask port replaces the old mask and reads the blend\'s a color', () => {
    const r = addNodeAtPort(richGraph(), MASK_KIND, { nodeId: 'bl', side: 'target', handle: 'mask' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    const w = wiring(r.graph);
    expect(w).not.toContain('m1->bl:mask');
    expect(w).toEqual(expect.arrayContaining([`x2->${r.nodeId}:`, `${r.nodeId}->bl:mask`]));
    expectWellFormed(r.graph);
  });

  it('an image from a mask port has no input to splice', () => {
    const r = addNodeAtPort(richGraph(), IMAGE_KIND, { nodeId: 'bl', side: 'target', handle: 'mask' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    expect(wiring(r.graph).filter((w) => w.includes(`->${r.nodeId}:`))).toEqual([]);
    expect(wiring(r.graph)).toContain(`${r.nodeId}->bl:mask`);
  });

  it('an image from the main chain replaces the photo upstream of that port', () => {
    const r = addNodeAtPort(defaultGraphDoc(), IMAGE_KIND, { nodeId: 'out', side: 'target' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    expect(wiring(r.graph)).toEqual([`${r.nodeId}->out:`, 'in->dev:'].sort());
  });

  it('rejects a kind the port does not offer, and an unrenderable result', () => {
    const g = richGraph();
    expect(addNodeAtPort(g, 'exposure', { nodeId: 'bl', side: 'target', handle: 'mask' }, at, AS_SHOT)).toHaveProperty('error');
    expect(addNodeAtPort(g, 'output', { nodeId: 'x3', side: 'target' }, at, AS_SHOT)).toHaveProperty('error');
    // an empty primary input with nothing to splice leaves the new node without an input
    const cut: GraphDoc = { ...g, edges: g.edges.filter((e) => e.id !== 'e7') };
    const r = addNodeAtPort(cut, 'exposure', { nodeId: 'x3', side: 'target' }, at, AS_SHOT);
    expect(r).toHaveProperty('error');
    expect((r as { error: string }).error).toMatch(/needs exactly one input/);
  });

  it('seeds whitebalance at the as-shot values (identity)', () => {
    const r = addNodeAtPort(defaultGraphDoc(), 'whitebalance', { nodeId: 'dev', side: 'source' }, at, AS_SHOT);
    if ('error' in r) throw new Error(r.error);
    expect(r.graph.nodes.find((n) => n.id === r.nodeId)!.params).toEqual({ temp: 5000, tint: 0 });
  });
});

describe('reroute (spec D5)', () => {
  /** richGraph with m1 → bl(mask) routed through r1 → r2, and x3 → out through r3. */
  function routed(): GraphDoc {
    let g = richGraph();
    for (const [edgeId] of [['e6'], ['e8']] as const) {
      const r = insertRerouteOnEdge(g, edgeId, { x: 5, y: 5 });
      if ('error' in r) throw new Error(r.error);
      g = r.graph;
    }
    const r1 = g.edges.find((e) => e.target === 'bl' && e.targetHandle === 'mask')!.source;
    const r = insertRerouteOnEdge(g, g.edges.find((e) => e.target === r1)!.id, { x: 6, y: 6 });
    if ('error' in r) throw new Error(r.error);
    return r.graph;
  }

  it('insertRerouteOnEdge splits an image edge and a mask edge, keeping the port', () => {
    const g = richGraph();
    const img = insertRerouteOnEdge(g, 'e8', { x: 10, y: 20 });
    if ('error' in img) throw new Error(img.error);
    expect(img.nodeId).toBe('reroute-1');
    expect(img.graph.nodes.find((n) => n.id === 'reroute-1')).toEqual({ id: 'reroute-1', kind: REROUTE_KIND, position: { x: 10, y: 20 } });
    expect(wiring(img.graph)).toEqual(wiring(g).filter((w) => w !== 'x3->out:').concat(['reroute-1->out:', 'x3->reroute-1:']).sort());
    const mask = insertRerouteOnEdge(g, 'e6', { x: 0, y: 0 });
    if ('error' in mask) throw new Error(mask.error);
    expect(wiring(mask.graph)).toContain('reroute-1->bl:mask');
    expect(wiring(mask.graph)).toContain('m1->reroute-1:');
    expect(graphError(mask.graph)).toBeNull();
  });

  it('insertRerouteOnEdge fails on an unknown edge', () => {
    expect(insertRerouteOnEdge(richGraph(), 'nope', { x: 0, y: 0 })).toEqual({ error: 'edge nope does not exist' });
  });

  it('deleting a reroute rewires every edge it fed, mask ports included', () => {
    const g = routed();
    let after: GraphDoc = g;
    for (const r of g.nodes.filter((n) => n.kind === REROUTE_KIND)) after = removeNodeFromGraph(after, r.id)!;
    expect(wiring(after)).toEqual(wiring(richGraph()));
  });

  it('deleting the mask behind a reroute chain drops the mask edge, like deleting it without reroutes', () => {
    const plain = removeNodeFromGraph(richGraph(), 'm1')!;
    const viaReroutes = removeNodeFromGraph(routed(), 'm1')!;
    expect(wiring(viaReroutes).filter((w) => w.endsWith(':mask'))).toEqual([]);
    expect(graphError(viaReroutes)).toBeNull();
    // Same wiring once the (now dangling) reroutes are taken out.
    let stripped = viaReroutes;
    for (const r of viaReroutes.nodes.filter((n) => n.kind === REROUTE_KIND)) stripped = removeNodeFromGraph(stripped, r.id)!;
    expect(wiring(stripped)).toEqual(wiring(plain));
  });

  it('removeSelection over a mask and its reroutes gives the same result in any order', () => {
    const g = routed();
    const reroutes = g.nodes.filter((n) => n.kind === REROUTE_KIND).map((n) => n.id);
    const a = removeSelection(g, ['m1', ...reroutes], [], null).graph;
    const b = removeSelection(g, [...reroutes].reverse().concat('m1'), [], null).graph;
    expect(wiring(a)).toEqual(wiring(b));
    expect(wiring(a)).toEqual(wiring(removeNodeFromGraph(richGraph(), 'm1')!));
  });

  it('bypass ignores reroutes', () => {
    const g = routed();
    const reroutes = g.nodes.filter((n) => n.kind === REROUTE_KIND).map((n) => n.id);
    expect(toggleBypass(g, reroutes)).toBeNull();
  });

  it('the input port of a reroute that only feeds mask ports offers mask sources only', () => {
    const g = routed();
    const r1 = g.nodes.find((n) => n.kind === REROUTE_KIND && g.edges.some((e) => e.source === 'm1' && e.target === n.id))!.id;
    expect(addableKindsForPort(g, { nodeId: r1, side: 'target' })).toEqual([...MASK_SOURCE_KINDS]);
    const r3 = g.edges.find((e) => e.target === 'out')!.source;
    expect(addableKindsForPort(g, { nodeId: r3, side: 'target' })).toEqual(ADDABLE_KINDS.filter((k) => k !== 'output'));
    expect(addableKindsForPort(g, { nodeId: r3, side: 'source' })).toEqual(ADDABLE_KINDS.filter((k) => k !== IMAGE_KIND));
  });

  it('a mask added at the input of a reroute reads the blend\'s a color, like one added at the mask port', () => {
    const g = routed();
    // both reroutes of the chain m1 -> r1 -> r2 -> bl:mask
    const masks = g.nodes.filter((n) => n.kind === REROUTE_KIND && g.edges.every((e) => e.target !== n.id || e.source !== 'x3'));
    expect(masks.length).toBe(2);
    for (const r of masks) {
      const old = g.edges.find((e) => e.target === r.id)!.source;
      const res = addNodeAtPort(g, MASK_KIND, { nodeId: r.id, side: 'target' }, { x: 0, y: 0 }, AS_SHOT);
      if ('error' in res) throw new Error(res.error);
      const w = wiring(res.graph);
      expect(w).toEqual(expect.arrayContaining([`x2->${res.nodeId}:`, `${res.nodeId}->${r.id}:`]));
      expect(w).not.toContain(`${old}->${r.id}:`);
      expect(w).not.toContain(`${old}->${res.nodeId}:`);
      expectWellFormed(res.graph);
    }
  });

  it('a mask reroute feeding two chained blends reads the first blend\'s a color, never a loop', () => {
    // in -> bl1(a, b) -> bl2(a, b) -> out; m -> r -> both mask ports
    const at = (id: string, kind: GraphNode['kind']) => node(id, kind, kind === MASK_KIND ? { mask: defaultMaskParams() } : {});
    const edges = [
      edge('e1', 'in', 'm'),
      edge('e2', 'm', 'r'),
      edge('e3', 'in', 'bl1', 'a'),
      edge('e4', 'in', 'bl1', 'b'),
      edge('e5', 'r', 'bl1', 'mask'),
      edge('e6', 'bl1', 'bl2', 'a'),
      edge('e7', 'bl1', 'bl2', 'b'),
      edge('e8', 'r', 'bl2', 'mask'),
      edge('e9', 'bl2', 'out'),
    ];
    const nodes = [at('in', 'input'), at('m', MASK_KIND), at('r', REROUTE_KIND), at('bl1', BLEND_KIND), at('bl2', BLEND_KIND), at('out', 'output')];
    for (const order of [edges, [...edges].reverse()]) {
      const res = addNodeAtPort({ ...defaultGraphDoc(), nodes, edges: order }, MASK_KIND, { nodeId: 'r', side: 'target' }, { x: 0, y: 0 }, AS_SHOT);
      if ('error' in res) throw new Error(res.error);
      expect(wiring(res.graph)).toContain(`in->${res.nodeId}:`);
    }
  });
});
