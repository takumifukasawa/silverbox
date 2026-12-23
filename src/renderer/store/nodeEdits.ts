/**
 * Node-editor graph edits as pure GraphDoc -> GraphDoc functions
 * (docs/spec/features-next.md D, items 2 and 4 — the store side). The
 * single-node actions in appStore.ts (removeOpNode, toggleNodeDisabled,
 * addOpNode's node construction, connectEdge's validation) and their
 * multi-node successors (removeNodesAndEdges, toggleNodesDisabled,
 * moveNodes, addNodeFromPort) all go through these, so one rule set decides
 * what a delete rewires, what bypass does to a mixed selection, which kinds
 * a dragged port accepts, and what counts as an invalid graph.
 *
 * Nothing here touches the store, the undo stack, or any cache: the store
 * wraps each call in exactly one undo entry and does the per-node state
 * pruning (thumbnails, missing-file badges, selection) itself.
 */
import {
  buildPlan,
  defaultParams,
  isBypassableNodeKind,
  nextId,
  parseGraphDoc,
  serializeGraphDoc,
  type AddableKind,
  type GraphDoc,
  type GraphEdge,
  type GraphNode,
} from '../engine/graph/graphDoc';
import { BLEND_KIND, CUSTOM_KIND, OPS } from '../engine/graph/ops';
import { createDefaultCustomShaderParams } from '../engine/graph/customShaderNode';
import { defaultMaskParams, MASK_KIND } from '../engine/graph/maskNode';
import { defaultSpotsParams, SPOTS_KIND } from '../engine/graph/spotsNode';
import { defaultImageParams, IMAGE_KIND } from '../engine/graph/imageNode';
import { defaultExternalParams, EXTERNAL_KIND } from '../engine/graph/externalNode';
import { defaultDenoiseParams, DENOISE_KIND } from '../engine/graph/denoiseNode';
import { defaultLutParams, LUT_KIND } from '../engine/graph/lutNode';
import { defaultLocalToneParams, LOCALTONE_KIND } from '../engine/graph/localToneNode';
import { edgesThroughReroute, maskEdgesThroughReroute, REROUTE_KIND } from '../engine/graph/rerouteNode';
import { text } from '../i18n';
import { errorText } from './reasonText';

export type InputHandle = 'a' | 'b' | 'mask';

/**
 * A port a connection drag started from (React Flow's onConnectEnd
 * `fromHandle`): a node's output (`source`) or one of its inputs (`target`,
 * `handle` = blend's 'a'/'b'/'mask', absent = the primary input).
 */
export type PortRef = { nodeId: string; side: 'source' } | { nodeId: string; side: 'target'; handle?: InputHandle };

/** Every kind the add-node menus offer, in the Toolbar's order. */
export const ADDABLE_KINDS: readonly AddableKind[] = [
  CUSTOM_KIND,
  BLEND_KIND,
  MASK_KIND,
  SPOTS_KIND,
  IMAGE_KIND,
  EXTERNAL_KIND,
  DENOISE_KIND,
  LUT_KIND,
  LOCALTONE_KIND,
  'output',
  ...(Object.keys(OPS) as AddableKind[]),
];

/**
 * Kinds whose output is meaningful on a blend's 'mask' port (the blend reads
 * `.r` as the mix factor): the analytic mask node, and an image node used as
 * a mask (docs/brief-bank/image-node.md).
 */
export const MASK_SOURCE_KINDS: readonly AddableKind[] = [MASK_KIND, IMAGE_KIND];

/** True when a node of `kind` has an input port (image is a zero-input source). */
export function kindHasInput(kind: AddableKind): boolean {
  return kind !== IMAGE_KIND;
}

/** True when a node of `kind` has an output port (output is a sink). */
export function kindHasOutput(kind: AddableKind): boolean {
  return kind !== 'output';
}

/** The edge feeding (target, handle), if any. */
function edgeInto(g: GraphDoc, target: string, handle: InputHandle | undefined): GraphEdge | undefined {
  return g.edges.find((e) => e.target === target && (e.targetHandle ?? null) === (handle ?? null));
}

function withEdge(g: GraphDoc, source: string, target: string, targetHandle?: InputHandle): GraphDoc {
  const edge: GraphEdge = { id: nextId(g, 'e'), source, target, ...(targetHandle ? { targetHandle } : {}) };
  return { ...g, edges: [...g.edges, edge] };
}

/**
 * Why `g` cannot be rendered (cycle, missing input, ...), or null. The one
 * validity test every connecting action applies before committing — the
 * message is what the toolbar's connect notice shows.
 */
export function graphError(g: GraphDoc): string | null {
  try {
    buildPlan(g);
    return null;
  } catch (err) {
    return errorText(err);
  }
}

/**
 * Why a look file holding `g` would not open again (parseGraphDoc rejects
 * it: a bad payload, or ANY output that does not resolve — graphError above
 * checks only the first), or null. The one guard every action that applies
 * or syncs a look onto a photo runs on each result before it writes the
 * file or replaces the open document; a failing photo is left untouched
 * and counted in that action's notice.
 */
export function lookFileError(g: GraphDoc): string | null {
  try {
    parseGraphDoc(serializeGraphDoc(g, null, null));
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * A fresh node of `kind` with its default (identity) payload — nothing is
 * rendered differently until the user edits it. `wbAsShot` seeds a
 * whitebalance node at the image's as-shot values (= identity).
 */
export function createNode(
  kind: AddableKind,
  id: string,
  position: { x: number; y: number },
  opts: { wbAsShot: { temp: number; tint: number } }
): GraphNode {
  const at = { ...position };
  if (kind === 'output') return { id, kind: 'output', position: at };
  if (kind === IMAGE_KIND) return { id, kind, position: at, image: defaultImageParams() };
  if (kind === CUSTOM_KIND) return { id, kind, position: at, shader: createDefaultCustomShaderParams() };
  if (kind === MASK_KIND) return { id, kind, position: at, mask: defaultMaskParams() };
  if (kind === SPOTS_KIND) return { id, kind, position: at, spots: defaultSpotsParams() };
  if (kind === EXTERNAL_KIND) return { id, kind, position: at, external: defaultExternalParams() };
  if (kind === DENOISE_KIND) return { id, kind, position: at, denoise: defaultDenoiseParams() };
  if (kind === LUT_KIND) return { id, kind, position: at, lut: defaultLutParams() };
  if (kind === LOCALTONE_KIND) return { id, kind, position: at, localtone: defaultLocalToneParams() };
  const params = kind === 'whitebalance' ? { temp: opts.wbAsShot.temp, tint: opts.wbAsShot.tint } : defaultParams(kind);
  return { id, kind, position: at, params };
}

// --- Delete ----------------------------------------------------------------

/**
 * Whether deleting `nodeId` alone is allowed: never the input node, and an
 * output only while another output remains (a doc without an output could
 * neither render nor export).
 */
export function isRemovableNode(g: GraphDoc, nodeId: string): boolean {
  const node = g.nodes.find((n) => n.id === nodeId);
  if (!node || node.kind === 'input') return false;
  if (node.kind === 'output') return g.nodes.filter((n) => n.kind === 'output').length >= 2;
  return true;
}

/**
 * Delete one node with today's rewiring rule; null when it is not removable
 * (isRemovableNode). An output just drops its feeding edge(s). Any other
 * node is bypassed: its input (blend: its 'a' input) is routed to every
 * target it fed, preserving handles — except a target's 'mask' port, which
 * is dropped instead (rewiring raw color into a mask input would reinterpret
 * arbitrary color as a mask; the blend falls back to its uniform factor).
 *
 * Reroutes are transparent (rerouteNode.ts): deleting one rewires every edge
 * it fed, mask ports included, since what flows on is unchanged. Deleting a
 * node that feeds a reroute drops the mask-port edges the reroute chain
 * passes its output on to, exactly as if those edges came straight from the
 * deleted node.
 */
export function removeNodeFromGraph(g: GraphDoc, nodeId: string): GraphDoc | null {
  if (!isRemovableNode(g, nodeId)) return null;
  const node = g.nodes.find((n) => n.id === nodeId)!;
  if (node.kind === 'output') {
    return { ...g, nodes: g.nodes.filter((n) => n.id !== nodeId), edges: g.edges.filter((e) => e.target !== nodeId) };
  }
  const isReroute = node.kind === REROUTE_KIND;
  const incoming = g.edges.filter((e) => e.target === nodeId);
  const outgoing = g.edges.filter((e) => e.source === nodeId);
  const bypass = node.kind === BLEND_KIND ? incoming.find((e) => e.targetHandle === 'a')?.source : incoming[0]?.source;
  const dropped = new Set<string>();
  if (!isReroute) {
    for (const e of outgoing) {
      const target = g.nodes.find((n) => n.id === e.target);
      if (target?.kind === REROUTE_KIND) for (const id of maskEdgesThroughReroute(g, target.id)) dropped.add(id);
    }
  }
  let scratch: GraphDoc = {
    ...g,
    nodes: g.nodes.filter((n) => n.id !== nodeId),
    edges: g.edges.filter((e) => e.source !== nodeId && e.target !== nodeId && !dropped.has(e.id)),
  };
  if (bypass) {
    for (const e of outgoing) {
      if (e.targetHandle === 'mask' && !isReroute) continue; // drop, don't rewire
      scratch = withEdge(scratch, bypass, e.target, e.targetHandle);
    }
  }
  return scratch;
}

export interface SelectionRemoval {
  graph: GraphDoc;
  /** Nodes actually deleted, in doc order. */
  removedNodeIds: string[];
  /** Selected edges deleted as edges (not counting those that went with a deleted node). */
  removedEdgeIds: string[];
  /** Selected nodes kept because they cannot be deleted (the input, the last output). */
  skippedNodeIds: string[];
}

/**
 * Delete a selection of nodes and edges as one edit (spec D2). The result
 * equals deleting the nodes one by one with removeNodeFromGraph, in any
 * order (the bypass rewiring composes), with these rules for the parts a
 * one-by-one delete would leave order-dependent:
 *
 * - The input node is always skipped. Outputs are deleted while another
 *   output remains; if every output is selected, `keepOutputId` (the active
 *   output; falls back to the first output in doc order) is the one kept.
 * - A selected edge touching a node that IS deleted is not removed on its
 *   own: it goes with the node, so the node's bypass still rewires its
 *   neighbours (a marquee over A→X→Y→B selects the X→Y edge too, and the
 *   result must be A→B, not a cut chain). Every other selected edge is
 *   removed before the nodes; it cannot affect any bypass since it touches
 *   no deleted node.
 *
 * Unknown ids are ignored. When nothing is deleted `graph` is `g` itself.
 */
export function removeSelection(
  g: GraphDoc,
  nodeIds: readonly string[],
  edgeIds: readonly string[],
  keepOutputId: string | null
): SelectionRemoval {
  const wanted = new Set(nodeIds);
  const selected = g.nodes.filter((n) => wanted.has(n.id));
  const outputs = g.nodes.filter((n) => n.kind === 'output');
  let keeper: string | null = null;
  if (outputs.length > 0 && outputs.every((o) => wanted.has(o.id))) {
    keeper = (keepOutputId !== null && outputs.some((o) => o.id === keepOutputId) ? keepOutputId : outputs[0]!.id);
  }
  const removed = selected.filter((n) => n.kind !== 'input' && n.id !== keeper).map((n) => n.id);
  const removedSet = new Set(removed);
  const skippedNodeIds = selected.filter((n) => !removedSet.has(n.id)).map((n) => n.id);

  const wantedEdges = new Set(edgeIds);
  const removedEdgeIds = g.edges
    .filter((e) => wantedEdges.has(e.id) && !removedSet.has(e.source) && !removedSet.has(e.target))
    .map((e) => e.id);
  const cut = new Set(removedEdgeIds);
  let graph: GraphDoc = cut.size > 0 ? { ...g, edges: g.edges.filter((e) => !cut.has(e.id)) } : g;
  for (const id of removed) {
    const next = removeNodeFromGraph(graph, id);
    // Unreachable: the keeper guarantees an output survives every step.
    if (next) graph = next;
  }
  return { graph, removedNodeIds: removed, removedEdgeIds, skippedNodeIds };
}

// --- Bypass ----------------------------------------------------------------

/**
 * Bypass (`m`) over a selection (spec D2), one edit: if ANY selected
 * bypassable node is active, every one of them becomes bypassed; otherwise
 * (all already bypassed) every one is re-enabled. For a single node this is
 * a plain toggle. Non-bypassable kinds (isBypassableNodeKind) and unknown ids
 * are ignored; null when nothing would change.
 */
export function toggleBypass(g: GraphDoc, nodeIds: readonly string[]): GraphDoc | null {
  const wanted = new Set(nodeIds);
  const targets = g.nodes.filter((n) => wanted.has(n.id) && isBypassableNodeKind(n.kind));
  if (targets.length === 0) return null;
  const disable = targets.some((n) => !n.disabled);
  const ids = new Set(targets.map((n) => n.id));
  return {
    ...g,
    nodes: g.nodes.map((n) => (ids.has(n.id) ? { ...n, disabled: disable ? true : undefined } : n)),
  };
}

// --- Move ------------------------------------------------------------------

/**
 * Write node positions (a group drag's end). Only nodes whose position
 * actually differs count; null when none does (so the caller records no
 * undo entry). Unknown ids are ignored.
 */
export function moveNodesInGraph(g: GraphDoc, positions: Readonly<Record<string, { x: number; y: number }>>): GraphDoc | null {
  let moved = false;
  const nodes = g.nodes.map((n) => {
    const p = positions[n.id];
    if (!p || (p.x === n.position.x && p.y === n.position.y)) return n;
    moved = true;
    return { ...n, position: { x: p.x, y: p.y } };
  });
  return moved ? { ...g, nodes } : null;
}

// --- Add from a dragged port ----------------------------------------------

/**
 * Which kinds the drag-from-port add menu lists (spec D4), in ADDABLE_KINDS
 * order. From an output port: every kind with an input (the new node's
 * input gets connected). From an input port: every kind with an output;
 * from a blend's 'mask' input only MASK_SOURCE_KINDS. Empty when the port
 * does not exist (unknown node, an output's source side, a handle the node
 * does not have).
 */
export function addableKindsForPort(g: GraphDoc, port: PortRef): AddableKind[] {
  const node = g.nodes.find((n) => n.id === port.nodeId);
  if (!node) return [];
  if (port.side === 'source') {
    if (node.kind === 'output') return [];
    return ADDABLE_KINDS.filter(kindHasInput);
  }
  if (node.kind === BLEND_KIND) {
    if (port.handle === undefined) return [];
  } else if (port.handle !== undefined || node.kind === 'input' || node.kind === IMAGE_KIND) {
    return [];
  }
  if (port.handle === 'mask' || (node.kind === REROUTE_KIND && rerouteCarriesMask(g, node.id))) return [...MASK_SOURCE_KINDS];
  return ADDABLE_KINDS.filter(kindHasOutput);
}

/** True when everything a reroute (chain) feeds is a 'mask' port — its input is then a mask input too. */
function rerouteCarriesMask(g: GraphDoc, rerouteId: string): boolean {
  const consumers = edgesThroughReroute(g, rerouteId);
  return consumers.length > 0 && consumers.every((e) => e.targetHandle === 'mask');
}

/**
 * The 'a' source of a blend that the mask reroute `rerouteId` feeds. With
 * several blends, one whose 'a' does not itself depend on the reroute: a mask
 * reading that color would close a loop.
 */
function maskRerouteColor(g: GraphDoc, rerouteId: string): string | undefined {
  const dependents = new Set([rerouteId]);
  // A Set visits what is added while it is iterated.
  for (const id of dependents) for (const e of g.edges) if (e.source === id) dependents.add(e.target);
  return edgesThroughReroute(g, rerouteId)
    .map((e) => edgeInto(g, e.target, 'a')?.source)
    .find((source) => source !== undefined && !dependents.has(source));
}

// --- Reroute ---------------------------------------------------------------

export type InsertRerouteResult = { graph: GraphDoc; nodeId: string } | { error: string };

/**
 * Split edge `edgeId` (source → target, any port, 'mask' included) with a
 * new reroute node at `position` (spec D5): source → reroute → target, the
 * second edge keeping the original port. Renders identically to `g` — the
 * reroute is transparent (rerouteNode.ts). Fails, changing nothing, when the
 * edge does not exist.
 */
export function insertRerouteOnEdge(g: GraphDoc, edgeId: string, position: { x: number; y: number }): InsertRerouteResult {
  const edge = g.edges.find((e) => e.id === edgeId);
  if (!edge) return { error: `edge ${edgeId} does not exist` };
  const id = nextId(g, REROUTE_KIND);
  const node: GraphNode = { id, kind: REROUTE_KIND, position: { x: position.x, y: position.y } };
  let scratch: GraphDoc = { ...g, nodes: [...g.nodes, node], edges: g.edges.filter((e) => e.id !== edgeId) };
  scratch = withEdge(scratch, edge.source, id);
  scratch = withEdge(scratch, id, edge.target, edge.targetHandle);
  return { graph: scratch, nodeId: id };
}

export type AddAtPortResult = { graph: GraphDoc; nodeId: string } | { error: string };

/**
 * Add a node of `kind` at `position` and connect it to the dragged port
 * (spec D4), as one graph:
 *
 * - From an output port: port → the new node's input (a blend gets it on
 *   both 'a' and 'b' — a self-blend is an identity, same as addOpNode).
 * - From an input port: the new node's output → that port, replacing the
 *   edge there. The new node's own input is spliced from what fed the port
 *   before, so the chain stays connected; with nothing there before, a
 *   blend port falls back to the blend's other color input. On a 'mask'
 *   port the new node's input is the blend's 'a' source (the color the mask
 *   is evaluated against, as in a local adjustment), never the old mask. The
 *   input of a reroute that carries a mask is such a port too.
 *
 * Fails, changing nothing, when the kind is not offered for the port
 * (addableKindsForPort) or the result does not render (graphError).
 */
export function addNodeAtPort(
  g: GraphDoc,
  kind: AddableKind,
  port: PortRef,
  position: { x: number; y: number },
  opts: { wbAsShot: { temp: number; tint: number } }
): AddAtPortResult {
  if (!addableKindsForPort(g, port).includes(kind)) return { error: text('notices').cannotConnectKind(kind) };
  const id = nextId(g, kind);
  let scratch: GraphDoc = { ...g, nodes: [...g.nodes, createNode(kind, id, position, opts)] };
  const feed = (source: string) => {
    if (kind === BLEND_KIND) {
      scratch = withEdge(scratch, source, id, 'a');
      scratch = withEdge(scratch, source, id, 'b');
    } else {
      scratch = withEdge(scratch, source, id);
    }
  };
  if (port.side === 'source') {
    feed(port.nodeId);
  } else {
    const old = edgeInto(g, port.nodeId, port.handle);
    if (old) scratch = { ...scratch, edges: scratch.edges.filter((e) => e.id !== old.id) };
    let source: string | undefined;
    if (port.handle === 'mask') source = edgeInto(g, port.nodeId, 'a')?.source;
    else if (g.nodes.some((n) => n.id === port.nodeId && n.kind === REROUTE_KIND) && rerouteCarriesMask(g, port.nodeId))
      source = maskRerouteColor(g, port.nodeId);
    else if (old) source = old.source;
    else if (port.handle === 'a') source = edgeInto(g, port.nodeId, 'b')?.source;
    else if (port.handle === 'b') source = edgeInto(g, port.nodeId, 'a')?.source;
    if (source !== undefined && kindHasInput(kind)) feed(source);
    scratch = withEdge(scratch, id, port.nodeId, port.handle);
  }
  const error = graphError(scratch);
  if (error !== null) return { error };
  return { graph: scratch, nodeId: id };
}
