import type { GraphDoc } from '../engine/graph/graphDoc';

/**
 * The node editor's selection. Transient UI state: never in the GraphDoc, the
 * sidecar or undo. `primary` is the node the Inspector shows (the last one
 * clicked) and is what the app store holds as `selectedNodeId`. It is one of
 * `nodeIds`, or null when no node is selected.
 */
export interface NodeSelection {
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
  readonly primary: string | null;
}

export const EMPTY_SELECTION: NodeSelection = { nodeIds: [], edgeIds: [], primary: null };

/** React Flow's `select` change, for a node or an edge. */
export interface SelectChange {
  id: string;
  selected: boolean;
}

export function selectOnly(nodeId: string | null): NodeSelection {
  return nodeId === null ? EMPTY_SELECTION : { nodeIds: [nodeId], edgeIds: [], primary: nodeId };
}

/** `ids` with the changes applied; the same array when nothing changed, newly selected ids last. */
export function applySelectChanges(ids: readonly string[], changes: readonly SelectChange[]): readonly string[] {
  const next = new Set(ids);
  for (const { id, selected } of changes) {
    if (selected) next.add(id);
    else next.delete(id);
  }
  return next.size === ids.length && ids.every((id) => next.has(id)) ? ids : [...next];
}

/** Restores the `primary` invariant: keeps it while it is selected, else takes the most recently selected node. */
export function withValidPrimary(sel: NodeSelection): NodeSelection {
  if (sel.primary !== null && sel.nodeIds.includes(sel.primary)) return sel;
  const primary = sel.nodeIds.at(-1) ?? null;
  return primary === sel.primary ? sel : { ...sel, primary };
}

/**
 * The selection after the app store changed under it: a new graph (edit,
 * undo, sidecar reload) and / or a `selectedNodeId` written by someone other
 * than the editor (adding a node selects it, the spot tool selects its node).
 * Only what disappeared leaves the selection.
 */
export function reconcileSelection(
  sel: NodeSelection,
  prevGraph: GraphDoc,
  graph: GraphDoc,
  selectedNodeId: string | null
): NodeSelection {
  const alive = new Set(graph.nodes.map((n) => n.id));
  if (selectedNodeId !== sel.primary) {
    // null while the primary still exists is an explicit "select nothing";
    // null because it was deleted keeps the rest of the group.
    if (selectedNodeId !== null || (sel.primary !== null && alive.has(sel.primary))) return selectOnly(selectedNodeId);
  }
  let { nodeIds, edgeIds } = sel;
  if (!nodeIds.every((id) => alive.has(id))) nodeIds = nodeIds.filter((id) => alive.has(id));
  if (graph.edges !== prevGraph.edges && edgeIds.length > 0) {
    // Edge ids are reused (a deleted node's bypass edge takes a freed id), so
    // an edge survives only if it still joins the same ports.
    const endpoints = (g: GraphDoc, id: string): string | null => {
      const e = g.edges.find((edge) => edge.id === id);
      return e ? JSON.stringify([e.source, e.target, e.targetHandle ?? null]) : null;
    };
    const kept = edgeIds.filter((id) => {
      const now = endpoints(graph, id);
      return now !== null && now === endpoints(prevGraph, id);
    });
    if (kept.length !== edgeIds.length) edgeIds = kept;
  }
  const next = nodeIds === sel.nodeIds && edgeIds === sel.edgeIds ? sel : { ...sel, nodeIds, edgeIds };
  return withValidPrimary(next);
}
