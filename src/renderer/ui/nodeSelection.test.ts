import { describe, expect, it } from 'vitest';
import { defaultGraphDoc, type GraphDoc } from '../engine/graph/graphDoc';
import { applySelectChanges, EMPTY_SELECTION, reconcileSelection, selectOnly, withValidPrimary, type NodeSelection } from './nodeSelection';

const graph = defaultGraphDoc(); // in → dev → out
const without = (g: GraphDoc, id: string): GraphDoc => ({
  ...g,
  nodes: g.nodes.filter((n) => n.id !== id),
  edges: g.edges.filter((e) => e.source !== id && e.target !== id),
});
const group: NodeSelection = { nodeIds: ['in', 'dev'], edgeIds: [], primary: 'dev' };

describe('applySelectChanges', () => {
  it('adds and removes, newest last', () => {
    expect(applySelectChanges(['a', 'b'], [{ id: 'a', selected: false }, { id: 'c', selected: true }])).toEqual(['b', 'c']);
  });
  it('returns the same array when nothing changed', () => {
    const ids = ['a'];
    expect(applySelectChanges(ids, [{ id: 'a', selected: true }, { id: 'x', selected: false }])).toBe(ids);
  });
});

describe('withValidPrimary', () => {
  it('keeps a selected primary, else takes the last selected node, else null', () => {
    expect(withValidPrimary(group)).toBe(group);
    expect(withValidPrimary({ ...group, primary: 'out' }).primary).toBe('dev');
    expect(withValidPrimary({ ...EMPTY_SELECTION, primary: 'out' }).primary).toBeNull();
  });
});

describe('reconcileSelection', () => {
  it('keeps the very same selection when a parameter changes', () => {
    const edited = { ...graph, nodes: graph.nodes.map((n) => ({ ...n })) };
    expect(reconcileSelection(group, graph, edited, 'dev')).toBe(group);
  });
  it('drops only the nodes that disappeared', () => {
    const next = reconcileSelection(group, graph, without(graph, 'in'), 'dev');
    expect(next).toEqual({ nodeIds: ['dev'], edgeIds: [], primary: 'dev' });
  });
  it('keeps the rest of the group when the primary disappeared', () => {
    const next = reconcileSelection(group, graph, without(graph, 'dev'), null);
    expect(next).toEqual({ nodeIds: ['in'], edgeIds: [], primary: 'in' });
  });
  it('takes null as "select nothing" while the primary still exists', () => {
    expect(reconcileSelection(group, graph, graph, null)).toEqual(EMPTY_SELECTION);
  });
  it('takes an id written by someone else as a plain selection of that node', () => {
    expect(reconcileSelection(group, graph, graph, 'out')).toEqual(selectOnly('out'));
    expect(reconcileSelection(group, graph, graph, 'in')).toEqual(selectOnly('in'));
  });
  it('drops an edge whose id now joins other nodes, keeps an unchanged one', () => {
    const [e1, e2] = graph.edges;
    const sel: NodeSelection = { nodeIds: [], edgeIds: [e1!.id, e2!.id], primary: null };
    const rewired = { ...graph, edges: [{ ...e1!, target: 'out' }, { ...e2! }] };
    expect(reconcileSelection(sel, graph, rewired, null).edgeIds).toEqual([e2!.id]);
  });
});
