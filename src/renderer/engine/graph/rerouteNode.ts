/**
 * Reroute node (docs/spec/features-next.md D5/D6): a 1-in/1-out point the
 * user drops onto an edge to tidy the wiring. It is TRANSPARENT — buildPlan
 * resolves it to whatever feeds it, so it never adds a render step, never
 * has a thumbnail or inspect view of its own, and cannot be bypassed. It
 * carries no payload; a doc that contains one fails "unknown node kind" in
 * builds that predate it (additive to schemaVersion 4, like 'lut').
 *
 * Transparency is what every graph rule must preserve: an edge S → R → T is
 * the edge S → T. The helpers below let the rules that care about what an
 * edge carries (a mask into a blend's 'mask' port, a disabled mask node) see
 * through chains of reroutes, and let whole-graph consumers that do not care
 * about layout (LUT export, preset stripping, the look diff) drop them.
 */
import type { GraphDoc, GraphEdge, GraphNode } from './graphDoc';

export const REROUTE_KIND = 'reroute';

type Graph = Pick<GraphDoc, 'nodes' | 'edges'>;

function kindOf(g: Graph, id: string): GraphNode['kind'] | undefined {
  return g.nodes.find((n) => n.id === id)?.kind;
}

/**
 * The first non-reroute node upstream of `id`, walking through any chain of
 * reroutes (`id` itself when it is not a reroute). Undefined when the chain
 * ends in a reroute with no input (dangling) or loops back on itself.
 */
export function rerouteOrigin(g: Graph, id: string): string | undefined {
  let cur = id;
  const seen = new Set<string>();
  while (kindOf(g, cur) === REROUTE_KIND) {
    if (seen.has(cur)) return undefined;
    seen.add(cur);
    const ins = g.edges.filter((e) => e.target === cur);
    if (ins.length !== 1) return undefined;
    cur = ins[0]!.source;
  }
  return cur;
}

/**
 * Every edge out of the reroute `rerouteId`, or out of further reroutes it
 * feeds, whose target is not itself a reroute — the real consumers of what
 * the reroute carries.
 */
export function edgesThroughReroute(g: Graph, rerouteId: string): GraphEdge[] {
  const found: GraphEdge[] = [];
  const seen = new Set<string>();
  const stack = [rerouteId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of g.edges) {
      if (e.source !== id) continue;
      if (kindOf(g, e.target) === REROUTE_KIND) stack.push(e.target);
      else found.push(e);
    }
  }
  return found;
}

/**
 * Ids of the edges among edgesThroughReroute that enter a 'mask' port. These
 * carry a mask "through" the reroute: when whatever feeds the reroute is
 * replaced by plain colour (its feeding node is deleted or stripped and
 * bypassed to its own input), they must be dropped, exactly like a direct
 * mask-port edge would be (nodeEdits.ts's removeNodeFromGraph,
 * presetFamilies.ts's stripStructuralFamilies).
 */
export function maskEdgesThroughReroute(g: Graph, rerouteId: string): Set<string> {
  return new Set(edgesThroughReroute(g, rerouteId).filter((e) => e.targetHandle === 'mask').map((e) => e.id));
}

/**
 * `g` with every reroute removed and each edge leaving a reroute re-sourced
 * to the reroute chain's origin (rerouteOrigin); edges out of a dangling or
 * looping chain are dropped. Renders identically to `g` — the canonical
 * form for consumers that only care about what the graph computes. Returns
 * `g` itself when it has no reroute.
 */
export function dissolveReroutes<G extends Graph>(g: G): G {
  if (!g.nodes.some((n) => n.kind === REROUTE_KIND)) return g;
  const edges: GraphEdge[] = [];
  for (const e of g.edges) {
    if (kindOf(g, e.target) === REROUTE_KIND) continue;
    if (kindOf(g, e.source) !== REROUTE_KIND) {
      edges.push(e);
      continue;
    }
    const origin = rerouteOrigin(g, e.source);
    if (origin !== undefined) edges.push({ ...e, source: origin });
  }
  return { ...g, nodes: g.nodes.filter((n) => n.kind !== REROUTE_KIND), edges };
}
