/**
 * Unit tier for the node editor's multi-node store actions (docs/spec/
 * features-next.md D, items 2 and 4): moveNodes, removeNodesAndEdges,
 * toggleNodesDisabled, addNodeFromPort — exactly one undo entry each (none
 * when nothing changed), the connect notice on a refused add, and the
 * single-node actions (removeOpNode, toggleNodeDisabled, addOpNode) keeping
 * their labels now that they share nodeEdits.ts. The graph rules themselves
 * are in nodeEdits.test.ts; the batch-export freeze in
 * appStore.nodeEdits.batch.test.ts (it leaves the lock held).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from './appStore';
import { defaultParams, type GraphDoc, type GraphNode } from '../engine/graph/graphDoc';
import { emptyUndoStackState, type GraphUndoEntry } from './undoStack';

(globalThis as unknown as { window: unknown }).window = {
  silverbox: {
    testFlags: { isTest: false, lensProfileAutoDefault: false, baseCurveDefault: false, forceDefaults: false },
  },
};

function op(id: string, kind: 'exposure' | 'contrast' | 'saturation', x: number): GraphNode {
  return { id, kind, position: { x, y: 0 }, params: defaultParams(kind) };
}

/** in → x1 → x2 → x3 → out; x1 → out2. */
function chain(): GraphDoc {
  return {
    version: 1,
    nodes: [
      { id: 'in', kind: 'input', position: { x: 0, y: 0 } },
      op('x1', 'exposure', 100),
      op('x2', 'contrast', 200),
      op('x3', 'saturation', 300),
      { id: 'out', kind: 'output', position: { x: 400, y: 0 } },
      { id: 'out2', kind: 'output', position: { x: 400, y: 100 } },
    ],
    edges: [
      { id: 'e1', source: 'in', target: 'x1' },
      { id: 'e2', source: 'x1', target: 'x2' },
      { id: 'e3', source: 'x2', target: 'x3' },
      { id: 'e4', source: 'x3', target: 'out' },
      { id: 'e5', source: 'x1', target: 'out2' },
    ],
  };
}

const wiring = (g: GraphDoc) => g.edges.map((e) => `${e.source}->${e.target}:${e.targetHandle ?? ''}`).sort();
const st = () => useAppStore.getState();
const undoLabels = () => st().undoStack.undo.map((e) => e.label);

beforeEach(() => {
  useAppStore.setState({
    imageStatus: 'ready',
    fileName: 'test.jpg',
    imagePath: '/fake/test.jpg',
    graph: chain(),
    undoStack: emptyUndoStackState(),
    graphDirty: false,
    selectedNodeId: null,
    activeOutputId: null,
    connectNotice: null,
  });
});

describe('moveNodes', () => {
  it('moves several nodes in one undo entry', () => {
    const before = st().graph;
    expect(st().moveNodes({ x1: { x: 1, y: 2 }, x2: { x: 3, y: 4 } })).toBe(true);
    expect(st().graph.nodes.find((n) => n.id === 'x1')!.position).toEqual({ x: 1, y: 2 });
    expect(st().graph.nodes.find((n) => n.id === 'x2')!.position).toEqual({ x: 3, y: 4 });
    expect(undoLabels()).toEqual(['Move nodes']);
    expect((st().undoStack.undo[0] as GraphUndoEntry).before).toBe(before);
    expect(st().graphDirty).toBe(true);
  });
  it('records nothing when nothing moved', () => {
    const before = st().graph;
    expect(st().moveNodes({ x1: { x: 100, y: 0 }, nope: { x: 9, y: 9 } })).toBe(false);
    expect(st().graph).toBe(before);
    expect(undoLabels()).toEqual([]);
    expect(st().graphDirty).toBe(false);
  });
  it('labels a one-node move like moveNode', () => {
    st().moveNodes({ x1: { x: 5, y: 5 }, x2: { x: 200, y: 0 } });
    expect(undoLabels()).toEqual(['Move node']);
  });
});

describe('removeNodesAndEdges', () => {
  it('deletes several nodes and edges in one undo entry, bypassing like removeOpNode', () => {
    useAppStore.setState({ selectedNodeId: 'x2' });
    const before = st().graph;
    const r = st().removeNodesAndEdges(['x2', 'x3', 'in'], ['e3', 'e5'])!;
    expect(r.removedNodeIds).toEqual(['x2', 'x3']);
    expect(r.skippedNodeIds).toEqual(['in']);
    expect(r.removedEdgeIds).toEqual(['e5']); // e3 goes with x2/x3
    expect(wiring(st().graph)).toEqual(['in->x1:', 'x1->out:']);
    expect(undoLabels()).toEqual(['Delete selection']);
    expect((st().undoStack.undo[0] as GraphUndoEntry).before).toBe(before);
    expect(st().selectedNodeId).toBeNull();
  });
  it('keeps the active output when every output is selected', () => {
    useAppStore.setState({ activeOutputId: 'out2' });
    const r = st().removeNodesAndEdges(['out', 'out2'], [])!;
    expect(r.removedNodeIds).toEqual(['out']);
    expect(r.skippedNodeIds).toEqual(['out2']);
    expect(st().activeOutputId).toBe('out2');
    expect(undoLabels()).toEqual(['Remove output node']);
  });
  it('labels node-only, edge-only and one-item selections', () => {
    st().removeNodesAndEdges(['x2', 'x3'], []);
    st().removeNodesAndEdges([], ['e5']);
    expect(undoLabels()).toEqual(['Remove 2 nodes', 'Disconnect nodes']);
    useAppStore.setState({ graph: chain(), undoStack: emptyUndoStackState() });
    st().removeNodesAndEdges([], ['e5', 'e1']);
    st().removeNodesAndEdges(['x2'], []);
    expect(undoLabels()).toEqual(['Disconnect 2 edges', 'Remove contrast node']);
  });
  it('records nothing when only undeletable nodes are selected', () => {
    const before = st().graph;
    const r = st().removeNodesAndEdges(['in'], ['nope'])!;
    expect(r).toEqual({ removedNodeIds: [], removedEdgeIds: [], skippedNodeIds: ['in'] });
    expect(st().graph).toBe(before);
    expect(undoLabels()).toEqual([]);
  });
});

describe('toggleNodesDisabled', () => {
  it('disables a mixed selection in one entry, then enables it in one more', () => {
    st().toggleNodeDisabled('x1');
    expect(st().toggleNodesDisabled(['x1', 'x2', 'out'])).toBe(true);
    expect(st().graph.nodes.filter((n) => n.disabled).map((n) => n.id)).toEqual(['x1', 'x2']);
    expect(st().toggleNodesDisabled(['x1', 'x2'])).toBe(true);
    expect(st().graph.nodes.some((n) => n.disabled)).toBe(false);
    expect(undoLabels()).toEqual(['Toggle bypass', 'Toggle bypass', 'Toggle bypass']);
  });
  it('records nothing for a selection with nothing bypassable', () => {
    expect(st().toggleNodesDisabled(['in', 'out'])).toBe(false);
    expect(undoLabels()).toEqual([]);
  });
});

describe('addNodeFromPort', () => {
  it('adds and connects in one undo entry and selects the new node', () => {
    const before = st().graph;
    const id = st().addNodeFromPort('saturation', { nodeId: 'out', side: 'target' }, { x: 50, y: 60 })!;
    expect(id).toBe('saturation-1');
    expect(wiring(st().graph)).toEqual(expect.arrayContaining(['x3->saturation-1:', 'saturation-1->out:']));
    expect(wiring(st().graph)).not.toContain('x3->out:');
    expect(st().graph.nodes.find((n) => n.id === id)!.position).toEqual({ x: 50, y: 60 });
    expect(st().selectedNodeId).toBe(id);
    expect(undoLabels()).toEqual(['Add saturation node']);
    expect((st().undoStack.undo[0] as GraphUndoEntry).before).toBe(before);
  });
  it('changes nothing and shows the connect notice when the result is invalid', () => {
    const cut: GraphDoc = { ...chain(), edges: chain().edges.filter((e) => e.id !== 'e3') };
    useAppStore.setState({ graph: cut });
    expect(st().addNodeFromPort('exposure', { nodeId: 'x3', side: 'target' }, { x: 0, y: 0 })).toBeNull();
    expect(st().graph).toBe(cut);
    expect(undoLabels()).toEqual([]);
    expect(st().connectNotice).toMatch(/needs exactly one input/);
  });
  it('refuses a kind the port does not offer', () => {
    expect(st().addNodeFromPort('output', { nodeId: 'x3', side: 'target' }, { x: 0, y: 0 })).toBeNull();
    expect(st().connectNotice).toMatch(/cannot be connected/);
    expect(undoLabels()).toEqual([]);
  });
});

describe('single-node actions keep their behaviour', () => {
  it('removeOpNode bypasses and keeps its label; refuses the last output', () => {
    st().removeOpNode('x2');
    expect(wiring(st().graph)).toContain('x1->x3:');
    st().removeOpNode('out2');
    const g = st().graph;
    st().removeOpNode('out');
    expect(st().graph).toBe(g);
    expect(undoLabels()).toEqual(['Remove contrast node', 'Remove output node']);
  });
  it('toggleNodeDisabled toggles one node per entry', () => {
    st().toggleNodeDisabled('x1');
    expect(st().graph.nodes.find((n) => n.id === 'x1')!.disabled).toBe(true);
    st().toggleNodeDisabled('x1');
    expect(st().graph.nodes.find((n) => n.id === 'x1')!.disabled).toBeUndefined();
    st().toggleNodeDisabled('in');
    expect(undoLabels()).toEqual(['Toggle bypass', 'Toggle bypass']);
  });
  it('addOpNode still splices before the active output with its label', () => {
    st().addOpNode('vibrance');
    expect(wiring(st().graph)).toEqual(expect.arrayContaining(['x3->vibrance-1:', 'vibrance-1->out:']));
    expect(st().graph.nodes.find((n) => n.id === 'vibrance-1')!.params).toEqual(defaultParams('vibrance'));
    expect(undoLabels()).toEqual(['Add vibrance node']);
  });
});

describe('insertReroute', () => {
  it('splits an edge in one undo entry and leaves the selection alone', () => {
    useAppStore.setState({ selectedNodeId: 'x2' });
    const before = st().graph;
    const id = st().insertReroute('e3', { x: 250, y: 10 });
    expect(id).toBe('reroute-1');
    expect(wiring(st().graph)).toEqual(wiring(before).filter((w) => w !== 'x2->x3:').concat(['reroute-1->x3:', 'x2->reroute-1:']).sort());
    expect(undoLabels()).toEqual(['Add reroute']);
    expect((st().undoStack.undo[0] as GraphUndoEntry).before).toBe(before);
    expect(st().graphDirty).toBe(true);
    expect(st().selectedNodeId).toBe('x2');
  });

  it('does nothing for an unknown edge', () => {
    const before = st().graph;
    expect(st().insertReroute('nope', { x: 0, y: 0 })).toBeNull();
    expect(st().graph).toBe(before);
    expect(undoLabels()).toEqual([]);
  });

  it('a reroute cannot be inspected or bypassed', () => {
    const id = st().insertReroute('e3', { x: 0, y: 0 })!;
    useAppStore.setState({ inspectNodeId: null });
    st().setInspectNode(id);
    expect(st().inspectNodeId).toBeNull();
    const graph = st().graph;
    expect(st().toggleNodesDisabled([id])).toBe(false);
    st().toggleNodeDisabled(id);
    expect(st().graph).toBe(graph);
  });
});
