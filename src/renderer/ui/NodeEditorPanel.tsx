import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Handle,
  Position,
  applyNodeChanges,
  type Connection,
  type Node,
  type NodeChange,
  type NodeProps,
  type Edge,
  type NodeMouseHandler,
  type OnNodeDrag,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useAppStore } from '../store/appStore';
import { BLEND_KIND, CUSTOM_KIND, isOpKind } from '../engine/graph/ops';
import { DEVELOP_KIND, nodeLabel, type GraphDoc } from '../engine/graph/graphDoc';
import { MASK_KIND } from '../engine/graph/maskNode';
import { SPOTS_KIND } from '../engine/graph/spotsNode';
import { IMAGE_KIND } from '../engine/graph/imageNode';
import { EXTERNAL_KIND } from '../engine/graph/externalNode';
import { DENOISE_KIND } from '../engine/graph/denoiseNode';
import { LUT_KIND } from '../engine/graph/lutNode';
import { LOCALTONE_KIND } from '../engine/graph/localToneNode';
import { Button, IconButton } from './kit';
import { computeAutoLayout, type LayoutEdgeInput, type LayoutNodeInput } from './nodeAutoLayout';

/** A node's own data, as `buildNodes` below packs it — thumbUrl/inspecting are per-node-preview pack additions, `missing` is the image node feature's own, `badge`/`badgeTitle` is the external-tool hook node's (needs-confirm/pending/error), `disabled` is the node bypass feature's, `linkLabel` is a linked Develop node's own (docs/brief-bank/linked-looks-stage-b.md semantic 8). */
interface OpNodeData {
  label: string;
  thumbUrl?: string;
  inspecting: boolean;
  missing?: boolean;
  badge?: string;
  badgeTitle?: string;
  disabled?: boolean;
  /** "共通ルック: <name>" — set only for a Develop node carrying `link` (linked-looks-stage-b.md semantic 8: subtle but visible, no new node class — still a plain Develop node, DESIGN.md principle 4). */
  linkLabel?: string;
  [key: string]: unknown;
}

/**
 * Live thumbnail body (per-node-preview pack, tier 1) + the "eye" inspect
 * toggle (tier 2) + the bypass toggle (node bypass feature) shared by every
 * non-input/non-output node type below. `thumbUrl` is undefined for a node
 * buildPlan never reached from the resolved output (a disconnected branch) —
 * shown as a plain "=" placeholder rather than nothing, so an editor full of
 * freshly-added, not-yet-wired nodes doesn't read as "thumbnails are
 * broken". A bypassed node's thumbUrl needs no special handling here: buildPlan
 * resolves it to its ancestor's step (same mechanism an identity-valued op
 * already gets — see graphDoc.ts's resolve()), so the thumbnail naturally
 * shows the passthrough result.
 */
function NodeThumb({
  id,
  thumbUrl,
  inspecting,
  disabled,
  bypassable,
}: {
  id: string;
  thumbUrl?: string;
  inspecting: boolean;
  disabled?: boolean;
  /** False for the image node (not a bypassable kind — see isBypassableNodeKind): no button rendered at all, "the UI simply doesn't offer it there" per the bypass feature's decided semantics. */
  bypassable?: boolean;
}) {
  const setInspectNode = useAppStore((s) => s.setInspectNode);
  const toggleNodeDisabled = useAppStore((s) => s.toggleNodeDisabled);
  return (
    <div className="op-node-body">
      <div
        className={`op-node-thumb${thumbUrl ? '' : ' op-node-thumb--empty'}`}
        style={thumbUrl ? { backgroundImage: `url(${thumbUrl})` } : undefined}
        data-testid={`node-thumb-${id}`}
      >
        {!thumbUrl && <span aria-hidden>=</span>}
      </div>
      {bypassable && (
        <IconButton
          className={`op-node-bypass${disabled ? ' op-node-bypass--active' : ''}`}
          label={disabled ? 'Re-enable this node (M)' : 'Bypass this node (M)'}
          aria-pressed={disabled === true}
          data-testid={`node-bypass-${id}`}
          onClick={(ev) => {
            ev.stopPropagation();
            toggleNodeDisabled(id);
          }}
        >
          {disabled ? '⊘' : '⊙'}
        </IconButton>
      )}
      <IconButton
        className={`op-node-eye${inspecting ? ' op-node-eye--active' : ''}`}
        label={inspecting ? 'Stop inspecting this node’s output' : 'Inspect this node’s output (⌥-click also works)'}
        aria-pressed={inspecting}
        data-testid={`node-inspect-${id}`}
        onClick={(ev) => {
          ev.stopPropagation();
          setInspectNode(inspecting ? null : id);
        }}
      >
        {inspecting ? '◉' : '○'}
      </IconButton>
    </div>
  );
}

/** Generic op-kind node: single in/out, live thumbnail + inspect eye (per-node-preview pack); an optional `badge` (external-tool hook node's needs-confirm/pending/error state, task #41) renders the same small corner glyph the image node's missing-file badge uses. `disabled` (node bypass feature) mutes the whole body and strikes the label. */
function OpNode({ id, data, selected }: NodeProps) {
  const { label, thumbUrl, inspecting, badge, badgeTitle, disabled, linkLabel } = data as unknown as OpNodeData;
  return (
    <div
      className={`op-node${selected ? ' selected' : ''}${inspecting ? ' op-node--inspecting' : ''}${disabled ? ' op-node--disabled' : ''}`}
    >
      <Handle type="target" position={Position.Left} />
      <NodeThumb id={id} thumbUrl={thumbUrl} inspecting={inspecting} disabled={disabled} bypassable />
      <span className="op-node-label">{label}</span>
      {linkLabel && (
        <span className="op-node-link-label" data-testid={`node-link-label-${id}`} title={`${linkLabel} — linked-looks-stage-b.md`}>
          🔗 {linkLabel}
        </span>
      )}
      {badge && (
        <span className="op-node-badge" data-testid={`external-node-badge-${id}`} title={badgeTitle}>
          {badge}
        </span>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/** Blend node: three labeled inputs (a = base, b = overlay, mask = optional), one output, same thumbnail/eye/bypass body as OpNode. */
function BlendNode({ id, data, selected }: NodeProps) {
  const { label, thumbUrl, inspecting, disabled } = data as unknown as OpNodeData;
  return (
    <div
      className={`blend-node${selected ? ' selected' : ''}${inspecting ? ' op-node--inspecting' : ''}${disabled ? ' op-node--disabled' : ''}`}
    >
      <Handle type="target" id="a" position={Position.Left} style={{ top: '30%' }} />
      <Handle type="target" id="b" position={Position.Left} style={{ top: '70%' }} />
      <Handle type="target" id="mask" position={Position.Bottom} style={{ left: '50%' }} />
      <span className="blend-node-ports">
        a<br />b
      </span>
      <NodeThumb id={id} thumbUrl={thumbUrl} inspecting={inspecting} disabled={disabled} bypassable />
      <span className="op-node-label">{label}</span>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/**
 * Image node body (composite/mask-by-another-file feature): zero inputs —
 * unlike OpNode, there is no target Handle to wire up (an 'image' node is a
 * SOURCE like 'input', just referencing a different file — see graphDoc.ts)
 * — plus a "missing file" badge when the referenced path failed to decode
 * (graphBroken-style notice, not a hard error; see appStore.ts's
 * imageNodeMissing / imageNodeSource.ts).
 */
function ImageSourceNode({ id, data, selected }: NodeProps) {
  const { label, thumbUrl, inspecting, missing } = data as unknown as OpNodeData;
  return (
    <div className={`op-node${selected ? ' selected' : ''}${inspecting ? ' op-node--inspecting' : ''}`}>
      <NodeThumb id={id} thumbUrl={thumbUrl} inspecting={inspecting} />
      <span>{label}</span>
      {missing && (
        <span className="op-node-badge" data-testid={`image-node-missing-${id}`} title="referenced file not found">
          ⚠
        </span>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { blend: BlendNode, op: OpNode, image: ImageSourceNode };

/** Pure GraphDoc → React Flow Node[] projection, shared by the initial state and the resync effect below. */
function buildNodes(
  graph: GraphDoc,
  fileName: string | null,
  selectedNodeId: string | null,
  nodeThumbs: Record<string, string>,
  inspectNodeId: string | null,
  imageNodeMissing: Record<string, boolean>,
  externalNodeNeedsConfirm: Record<string, string>,
  externalNodeErrors: Record<string, string>,
  externalNodeRunning: Record<string, boolean>,
  imageNodeSourceThumbs: Record<string, string>,
  denoiseNodeNeedsConsent: Record<string, boolean>,
  denoiseNodeErrors: Record<string, string>,
  denoiseNodeRunning: Record<string, boolean>,
  lutNodeMissing: Record<string, boolean>
): Node[] {
  // outputs are deletable only while another one remains (removeOpNode
  // enforces the same rule — the doc must always keep at least one output)
  const outputCount = graph.nodes.filter((n) => n.kind === 'output').length;
  return graph.nodes.map((n) => {
    // External-tool hook node (task #41): running (spinner) takes priority
    // over error, which takes priority over needs-confirm — a run actually
    // in flight is the most current thing to show, then a failure is more
    // actionable to notice than one merely awaiting its first confirm — see
    // externalNodeRunner.ts.
    let badge: string | undefined;
    let badgeTitle: string | undefined;
    if (n.kind === EXTERNAL_KIND) {
      if (externalNodeRunning[n.id]) {
        badge = '⟳';
        badgeTitle = 'External tool running — expect seconds to minutes';
      } else if (externalNodeErrors[n.id]) {
        badge = '⚠';
        badgeTitle = externalNodeErrors[n.id];
      } else if (externalNodeNeedsConfirm[n.id]) {
        badge = '●';
        badgeTitle = 'Confirm to run this external command (see the Inspector)';
      }
    }
    // In-engine ML denoise (denoise v2, stage 1): same priority ordering as
    // the external node's badge above (running > error > needs-something).
    if (n.kind === DENOISE_KIND) {
      if (denoiseNodeRunning[n.id]) {
        badge = '⟳';
        badgeTitle = 'Denoise running — expect seconds to minutes';
      } else if (denoiseNodeErrors[n.id]) {
        badge = '⚠';
        badgeTitle = denoiseNodeErrors[n.id];
      } else if (denoiseNodeNeedsConsent[n.id]) {
        badge = '●';
        badgeTitle = 'Download the denoise model to run this node (see the Inspector)';
      }
    }
    // LUT import node (docs/brief-bank/lut-import-node.md): same badge
    // mechanism as the image node's own missing-file glyph, reused via
    // OpNode's generic badge/badgeTitle (a LUT node is 1-in/1-out, unlike
    // the zero-input ImageSourceNode).
    if (n.kind === LUT_KIND && lutNodeMissing[n.id]) {
      badge = '⚠';
      badgeTitle = 'referenced .cube not found';
    }
    return {
      id: n.id,
      type:
        n.kind === 'input' ? 'input' : n.kind === 'output' ? 'output' : n.kind === BLEND_KIND ? 'blend' : n.kind === IMAGE_KIND ? 'image' : 'op',
      data: {
        label: nodeLabel(n, fileName),
        // Round-11 fix pack item 4: nodeThumbs is buildPlan-derived (nodeSteps
        // only covers nodes reachable from the resolved output) — a
        // disconnected image node never gets one. Fall back to its own
        // source-file thumbnail (CanvasView.tsx's imageNodeSourceThumbs
        // effect) so choosing a file always shows SOMETHING, wired or not.
        thumbUrl: nodeThumbs[n.id] ?? (n.kind === IMAGE_KIND ? imageNodeSourceThumbs[n.id] : undefined),
        inspecting: n.id === inspectNodeId,
        missing: n.kind === IMAGE_KIND ? imageNodeMissing[n.id] === true : undefined,
        badge,
        badgeTitle,
        disabled: n.disabled === true,
        // Linked-look badge (semantic 8): only ever set for a Develop node
        // carrying `link` — the graph is the review surface for auditing
        // what an AI wrote, so a linked node's shared-look identity must be
        // visible without opening the Inspector.
        linkLabel: n.kind === DEVELOP_KIND && n.link ? `共通ルック: ${n.link.look}` : undefined,
      },
      position: n.position,
      selected: n.id === selectedNodeId,
      sourcePosition: 'right',
      targetPosition: 'left',
      deletable:
        isOpKind(n.kind) ||
        n.kind === CUSTOM_KIND ||
        n.kind === BLEND_KIND ||
        n.kind === DEVELOP_KIND ||
        n.kind === MASK_KIND ||
        n.kind === SPOTS_KIND ||
        n.kind === IMAGE_KIND ||
        n.kind === EXTERNAL_KIND ||
        n.kind === DENOISE_KIND ||
        n.kind === LUT_KIND ||
        n.kind === LOCALTONE_KIND ||
        (n.kind === 'output' && outputCount > 1),
    };
  }) as Node[];
}

/**
 * Node editor rendering the GraphDoc. Selection feeds the inspector; ops can
 * be inserted before the output (toolbar), removed (Delete/Backspace), and
 * rewired by dragging a connection onto an input — the store validates and
 * rejects wirings that break the DAG.
 */
export function NodeEditorPanel() {
  const fileName = useAppStore((s) => s.fileName);
  const imagePath = useAppStore((s) => s.imagePath);
  // Item 1's fitView trigger reads this too — see the doc comment below on
  // why it keys off 'ready' rather than the raw imagePath change.
  const imageStatus = useAppStore((s) => s.imageStatus);
  const graph = useAppStore((s) => s.graph);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectNode = useAppStore((s) => s.selectNode);
  const moveNode = useAppStore((s) => s.moveNode);
  const arrangeNodes = useAppStore((s) => s.arrangeNodes);
  const addOpNode = useAppStore((s) => s.addOpNode);
  const removeOpNode = useAppStore((s) => s.removeOpNode);
  const connectEdge = useAppStore((s) => s.connectEdge);
  const removeEdge = useAppStore((s) => s.removeEdge);
  const connectNotice = useAppStore((s) => s.connectNotice);
  const graphBroken = useAppStore((s) => s.graphBroken);
  // Per-node-preview pack: RENDER OUTPUT, not doc input (kept out of
  // GraphDoc/history entirely — see appStore.ts's nodeThumbs/inspectNodeId
  // doc comments) but still flows through buildNodes/rfNodes below like any
  // other per-node display data, rather than a second, competing per-frame
  // write path into React Flow.
  const nodeThumbs = useAppStore((s) => s.nodeThumbs);
  const inspectNodeId = useAppStore((s) => s.inspectNodeId);
  const setInspectNode = useAppStore((s) => s.setInspectNode);
  // Image node feature: missing-file badge state, resynced the same
  // debounced way nodeThumbs/inspectNodeId are (see below).
  const imageNodeMissing = useAppStore((s) => s.imageNodeMissing);
  // Round-11 fix pack item 4: source-file thumbnail fallback for image nodes
  // buildPlan never reaches (see buildNodes' thumbUrl comment above), resynced
  // the same debounced way nodeThumbs/imageNodeMissing are.
  const imageNodeSourceThumbs = useAppStore((s) => s.imageNodeSourceThumbs);
  // External-tool hook node (task #41): needs-confirm/error/running badge
  // state, resynced the same debounced way as imageNodeMissing above.
  const externalNodeNeedsConfirm = useAppStore((s) => s.externalNodeNeedsConfirm);
  const externalNodeErrors = useAppStore((s) => s.externalNodeErrors);
  const externalNodeRunning = useAppStore((s) => s.externalNodeRunning);
  // In-engine ML denoise (denoise v2, stage 1): needs-consent/error/running
  // badge state, resynced the same debounced way as the external node's own.
  const denoiseNodeNeedsConsent = useAppStore((s) => s.denoiseNodeNeedsConsent);
  const denoiseNodeErrors = useAppStore((s) => s.denoiseNodeErrors);
  const denoiseNodeRunning = useAppStore((s) => s.denoiseNodeRunning);
  // LUT import node (docs/brief-bank/lut-import-node.md): missing-file badge
  // state, resynced the same debounced way as imageNodeMissing above.
  const lutNodeMissing = useAppStore((s) => s.lutNodeMissing);
  // edge selection is transient UI state — the GraphDoc doesn't carry it
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  // React Flow's OWN, LOCAL node list — NOT derived fresh from `graph` on
  // every render. This is the fix for the node-drag lag (#pointer-drag-lag):
  // node.position is layout-only (graphDoc.ts's buildPlan never reads it), so
  // dragging must never write to the store per mouse-move — that would push
  // one history entry per pixel AND make CanvasView's render effect re-post
  // to the worker on every move. Instead, onNodesChange applies EVERY change
  // (including in-flight 'position' drag changes) to this local state only;
  // the GraphDoc is written exactly once, at drag end (onNodeDragStop below).
  // nodeThumbs/inspectNodeId resync the SAME way as graph/fileName/selection
  // below (they change at most every ~300ms, via CanvasView's debounce — far
  // below drag-lag territory, so no extra guard is needed for them).
  const [rfNodes, setRfNodes] = useState<Node[]>(() =>
    buildNodes(
      graph,
      fileName,
      selectedNodeId,
      nodeThumbs,
      inspectNodeId,
      imageNodeMissing,
      externalNodeNeedsConfirm,
      externalNodeErrors,
      externalNodeRunning,
      imageNodeSourceThumbs,
      denoiseNodeNeedsConsent,
      denoiseNodeErrors,
      denoiseNodeRunning,
      lutNodeMissing
    )
  );
  // Suppressed while a drag is in flight: the store's node position is still
  // the PRE-drag value until drop, so resyncing from it mid-drag would fight
  // the local per-move state right back into the lag this exists to avoid.
  const draggingRef = useRef(false);
  useEffect(() => {
    if (draggingRef.current) return;
    setRfNodes(
      buildNodes(
        graph,
        fileName,
        selectedNodeId,
        nodeThumbs,
        inspectNodeId,
        imageNodeMissing,
        externalNodeNeedsConfirm,
        externalNodeErrors,
        externalNodeRunning,
        imageNodeSourceThumbs,
        denoiseNodeNeedsConsent,
        denoiseNodeErrors,
        denoiseNodeRunning,
        lutNodeMissing
      )
    );
  }, [
    graph,
    fileName,
    selectedNodeId,
    nodeThumbs,
    inspectNodeId,
    imageNodeMissing,
    externalNodeNeedsConfirm,
    externalNodeErrors,
    externalNodeRunning,
    imageNodeSourceThumbs,
    denoiseNodeNeedsConsent,
    denoiseNodeErrors,
    denoiseNodeRunning,
    lutNodeMissing,
  ]);

  // Round-12 fix pack item 1 ("開くRAWによってはノードが何も表示されない？"): React
  // Flow's `fitView` PROP (below) only frames the graph once, at this
  // component's OWN mount — it is not reactive to prop changes. This panel
  // itself never remounts across image switches (no `key`, unlike
  // Filmstrip's `key={folderDir}` in App.tsx), so whatever pan/zoom the
  // PREVIOUS photo left behind carries over. A sidecar whose nodes sit at
  // coordinates far from that leftover viewport — e.g. one edited under an
  // older layout, or machine-placed mask/blend/spots nodes — then renders
  // with every node off-screen: the editor LOOKS empty, but the nodes are
  // there. (CanvasView.tsx's `selectNode` debug hook already documents this
  // exact limitation as the reason it exists — added as a verify-script
  // workaround rather than a product fix.) Refit whenever the open image
  // changes, and whenever the node count jumps by more than one (preset
  // apply / reset / hot-reload can restructure the whole graph) — but NOT
  // on an ordinary single-node add, which would yank the view away from
  // whatever the user is doing mid-edit.
  const rfInstanceRef = useRef<ReactFlowInstance | null>(null);
  const onInit = useCallback((instance: ReactFlowInstance) => {
    rfInstanceRef.current = instance;
  }, []);
  // NOT keyed directly off `imagePath`: openImageByPath sets imagePath
  // synchronously at 'loading' time, well BEFORE the sidecar is parsed and
  // `graph` is replaced (that lands together with imageStatus flipping to
  // 'ready', in the SAME `set()` call — see appStore.ts's openImageByPath).
  // Keying off imagePath directly races the resync effect above: this
  // effect would fire early (imagePath changed, `graph` still the OLD
  // image's), mark prevImagePathRef consumed, and the LATER commit where
  // `graph` actually becomes the new image's would then see no imagePath
  // delta and never re-arm pendingFitRef — the exact failure mode an
  // earlier version of this fix had. Watching the 'ready' transition
  // instead guarantees this effect's `graph` is already the new image's.
  const prevReadyImagePathRef = useRef<string | null>(null);
  const prevNodeCountRef = useRef(graph.nodes.length);
  const pendingFitRef = useRef(false);
  useEffect(() => {
    const nodeCountJumped = Math.abs(graph.nodes.length - prevNodeCountRef.current) > 1;
    prevNodeCountRef.current = graph.nodes.length;
    const imageJustBecameReady = imageStatus === 'ready' && imagePath !== prevReadyImagePathRef.current;
    if (imageStatus === 'ready') prevReadyImagePathRef.current = imagePath;
    if (imageJustBecameReady || nodeCountJumped) pendingFitRef.current = true;
  }, [imagePath, imageStatus, graph.nodes.length]);
  // Consumed after `rfNodes` itself lands (not right when the trigger above
  // fires): React Flow's internal store syncs from the `nodes` prop via its
  // own child effect, which — effects fire children-first within a commit —
  // has already run by the time this effect (declared in the PARENT
  // component) executes, so fitView measures the NEW layout, not the stale
  // one.
  useEffect(() => {
    if (!pendingFitRef.current) return;
    pendingFitRef.current = false;
    rfInstanceRef.current?.fitView({ padding: 0.2, maxZoom: 1 });
  }, [rfNodes]);

  // Nodes React Flow actually renders: always the stored doc positions,
  // fully draggable — Arrange (below) is a real, undoable graph mutation now
  // (node-editor-ux.md's auto-layout-toggle prototype decided 2026-07-18),
  // not a view-only projection, so there's no second position source to pick
  // between anymore.
  const displayNodes = rfNodes;

  const edges: Edge[] = graph.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    targetHandle: e.targetHandle,
    selected: e.id === selectedEdgeId,
  }));

  // ⌥-click toggles inspect mode instead of selecting (per-node-preview pack,
  // tier 2) — the same node also has its own always-visible "eye" button
  // (NodeThumb above) for discoverability, per the brief.
  const onNodeClick: NodeMouseHandler = useCallback(
    (ev, node) => {
      if (ev.altKey) {
        setInspectNode(inspectNodeId === node.id ? null : node.id);
        return;
      }
      selectNode(node.id);
    },
    [selectNode, setInspectNode, inspectNodeId]
  );
  // Every intermediate position lands in local state only (see rfNodes above)
  // — applyNodeChanges is the same helper React Flow's own useNodesState uses.
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setRfNodes((nds) => applyNodeChanges(changes, nds));
  }, []);
  const onNodeDragStart: OnNodeDrag = useCallback(() => {
    draggingRef.current = true;
  }, []);
  // The ONE point the GraphDoc actually changes: one moveNode call, one
  // history entry, regardless of how many mouse-moves the drag contained.
  const onNodeDragStop: OnNodeDrag = useCallback(
    (_ev, node) => {
      draggingRef.current = false;
      moveNode(node.id, node.position);
    },
    [moveNode]
  );
  const onConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target) return;
      const handle =
        conn.targetHandle === 'a' || conn.targetHandle === 'b' || conn.targetHandle === 'mask'
          ? conn.targetHandle
          : undefined;
      connectEdge(conn.source, conn.target, handle);
    },
    [connectEdge]
  );
  // one unified delete handler: node deletion rewires its neighbors itself,
  // so the adjacent edges React Flow reports alongside must NOT be removed
  // separately (their freed ids may already be reused by the bypass edge)
  const onDelete = useCallback(
    ({ nodes: deletedNodes, edges: deletedEdges }: { nodes: Node[]; edges: Edge[] }) => {
      if (deletedNodes.length > 0) {
        for (const node of deletedNodes) removeOpNode(node.id);
      } else {
        for (const edge of deletedEdges) removeEdge(edge.id);
      }
      setSelectedEdgeId(null);
    },
    [removeOpNode, removeEdge]
  );
  const onEdgeClick = useCallback((_ev: React.MouseEvent, edge: Edge) => setSelectedEdgeId(edge.id), []);
  // "Arrange" (node-editor-ux.md's auto-layout-toggle successor, decided
  // 2026-07-18): runs the SAME dagre layout the view-only prototype used
  // (nodeAutoLayout.ts, unchanged) but WRITES the result into the doc via
  // arrangeNodes — a real graph mutation (dirty -> autosave, one `arrange`
  // undo entry), not a display-only projection. arrangeNodes itself is the
  // idempotence gate (1px tolerance, no entry/no dirty if nothing moved) —
  // ONLY request a fitView when it reports an actual move. Setting
  // pendingFitRef unconditionally would "bank" it on a no-op re-click: that
  // flag is only consumed by the effect watching `rfNodes`, which an
  // idempotent Arrange never changes, so it would sit there and get wrongly
  // consumed by some LATER, unrelated rfNodes change (e.g. a subsequent
  // undo/redo) — refitting the viewport against whatever positions happen
  // to be current at THAT point instead of doing nothing, as a true no-op
  // click should (found via the idempotent-re-click + undo/redo + drag
  // verify sequence in verify-ms4-graph.mjs).
  const onArrange = useCallback(() => {
    const layoutNodes: LayoutNodeInput[] = graph.nodes.map((n) => {
      const measured = rfNodes.find((rn) => rn.id === n.id)?.measured;
      return { id: n.id, kind: n.kind, width: measured?.width, height: measured?.height };
    });
    const layoutEdges: LayoutEdgeInput[] = graph.edges.map((e) => ({ source: e.source, target: e.target }));
    const moved = arrangeNodes(Object.fromEntries(computeAutoLayout(layoutNodes, layoutEdges)));
    if (moved) pendingFitRef.current = true;
  }, [graph.nodes, graph.edges, rfNodes, arrangeNodes]);

  return (
    <div className="node-editor">
      {graphBroken && (
        <div className="node-editor-banner" data-testid="broken-banner">
          input → output path is broken — preview shows the unedited image (pass-through)
        </div>
      )}
      {connectNotice && (
        <div className="node-editor-banner node-editor-banner--reject" data-testid="reject-banner">
          {connectNotice}
        </div>
      )}
      <ReactFlow
        nodes={displayNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        colorMode="dark"
        fitView
        fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
        onInit={onInit}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={['Backspace', 'Delete']}
        onNodeClick={onNodeClick}
        onNodesChange={onNodesChange}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        onDelete={onDelete}
        onEdgeClick={onEdgeClick}
        onConnect={onConnect}
        onPaneClick={() => {
          selectNode(null);
          setSelectedEdgeId(null);
        }}
      >
        <Background gap={16} />
      </ReactFlow>
      {/* Placed AFTER <ReactFlow> in the DOM (same trick CanvasView.tsx's
          .canvas-controls uses over the canvas element) so it isn't buried
          under React Flow's own panes despite both being position: absolute
          siblings inside .node-editor's stacking context. */}
      <div className="node-editor-controls">
        <Button
          onClick={onArrange}
          data-testid="node-editor-arrange"
          tip="Arrange nodes left-to-right (⌘Z to undo)"
        >
          Arrange
        </Button>
      </div>
    </div>
  );
}
