import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Handle,
  Position,
  applyNodeChanges,
  useStoreApi,
  type Connection,
  type Node,
  type NodeChange,
  type NodeProps,
  type Edge,
  type EdgeChange,
  type EdgeMouseHandler,
  type NodeMouseHandler,
  type OnConnectEnd,
  type OnNodeDrag,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useAppStore } from '../store/appStore';
import { BLEND_KIND, CUSTOM_KIND, isOpKind } from '../engine/graph/ops';
import { DEVELOP_KIND, type AddableKind, type GraphDoc } from '../engine/graph/graphDoc';
import { MASK_KIND } from '../engine/graph/maskNode';
import { SPOTS_KIND } from '../engine/graph/spotsNode';
import { IMAGE_KIND } from '../engine/graph/imageNode';
import { EXTERNAL_KIND } from '../engine/graph/externalNode';
import { DENOISE_KIND } from '../engine/graph/denoiseNode';
import { LUT_KIND } from '../engine/graph/lutNode';
import { LOCALTONE_KIND } from '../engine/graph/localToneNode';
import { REROUTE_KIND } from '../engine/graph/rerouteNode';
import { addableKindsForPort, type InputHandle, type PortRef } from '../store/nodeEdits';
import { Button, IconButton, controlOwnsKey } from './kit';
import { computeAutoLayout, type LayoutEdgeInput, type LayoutNodeInput } from './nodeAutoLayout';
import { applySelectChanges, EMPTY_SELECTION, type NodeSelection } from './nodeSelection';
import { setNodeSelection, setNodeSelectionLive, useNodeSelection } from './nodeSelectionStore';
import { insertRerouteAt, NodeWire } from './NodeWire';
import { PortAddMenu, portAddMenuKey } from './PortAddMenu';
import { isTextEntry } from './textEntry';
import { nodeName } from './nodeText';
import { useText, type Texts } from '../i18n';
import { BypassIcon, InspectIcon } from './toolbarIcons';

/** The left button is not here: a left drag on empty space draws a selection box. */
const PAN_BUTTONS = [2];
/**
 * How far the view zooms out. React Flow's 0.5 cannot hold a graph of ten or
 * so nodes in the panel, and "Fit all" has to show all of it. The automatic
 * fit when a photo opens stays at 0.5, so its thumbnails stay readable.
 */
const MIN_ZOOM = 0.2;
const AUTO_FIT = { padding: 0.2, maxZoom: 1, minZoom: 0.5 };
const MANUAL_FIT = { padding: 0.2, maxZoom: 1, minZoom: MIN_ZOOM };

/** A node's own data, as `buildNodes` below packs it — thumbUrl/inspecting are per-node-preview pack additions, `missing` is the image node feature's own, `badge`/`badgeTitle` is the external-tool hook node's (needs-confirm/pending/error), `disabled` is the node bypass feature's, `linkedLook` is a linked Develop node's own (docs/brief-bank/linked-looks-stage-b.md semantic 8). */
interface OpNodeData {
  label: string;
  thumbUrl?: string;
  inspecting: boolean;
  missing?: boolean;
  badge?: string;
  badgeTitle?: string;
  disabled?: boolean;
  /** The shared look's name — set only for a Develop node carrying `link` (linked-looks-stage-b.md semantic 8: subtle but visible, no new node class — still a plain Develop node, DESIGN.md principle 4). */
  linkedLook?: string;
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
  const t = useText('nodes');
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
          label={disabled ? t.bypassOff : t.bypass}
          aria-pressed={disabled === true}
          data-testid={`node-bypass-${id}`}
          onClick={(ev) => {
            ev.stopPropagation();
            toggleNodeDisabled(id);
          }}
        >
          <BypassIcon bypassed={disabled === true} />
        </IconButton>
      )}
      <IconButton
        className={`op-node-eye${inspecting ? ' op-node-eye--active' : ''}`}
        label={inspecting ? t.inspectOff : t.inspect}
        aria-pressed={inspecting}
        data-testid={`node-inspect-${id}`}
        onClick={(ev) => {
          ev.stopPropagation();
          setInspectNode(inspecting ? null : id);
        }}
      >
        <InspectIcon inspecting={inspecting} />
      </IconButton>
    </div>
  );
}

/** Generic op-kind node: single in/out, live thumbnail + inspect eye (per-node-preview pack); an optional `badge` (external-tool hook node's needs-confirm/pending/error state, task #41) renders the same small corner glyph the image node's missing-file badge uses. `disabled` (node bypass feature) mutes the whole body and strikes the label. */
function OpNode({ id, data, selected }: NodeProps) {
  const { label, thumbUrl, inspecting, badge, badgeTitle, disabled, linkedLook } = data as unknown as OpNodeData;
  const t = useText('nodes');
  return (
    <div
      className={`op-node${selected ? ' selected' : ''}${inspecting ? ' op-node--inspecting' : ''}${disabled ? ' op-node--disabled' : ''}`}
    >
      <Handle type="target" position={Position.Left} />
      <NodeThumb id={id} thumbUrl={thumbUrl} inspecting={inspecting} disabled={disabled} bypassable />
      <span className="op-node-label">{label}</span>
      {linkedLook && (
        <span className="op-node-link-label" data-testid={`node-link-label-${id}`} title={t.sharedLookTip(linkedLook)}>
          🔗 {t.sharedLook(linkedLook)}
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
  const t = useText('nodes');
  return (
    <div className={`op-node${selected ? ' selected' : ''}${inspecting ? ' op-node--inspecting' : ''}`}>
      <NodeThumb id={id} thumbUrl={thumbUrl} inspecting={inspecting} />
      <span>{label}</span>
      {missing && (
        <span className="op-node-badge" data-testid={`image-node-missing-${id}`} title={t.imageMissing}>
          ⚠
        </span>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/** Reroute: a dot on the wire. No thumbnail, bypass or inspect, since it passes its input on. */
function RerouteNode({ selected }: NodeProps) {
  const t = useText('nodes');
  return (
    <div className={`reroute-node${selected ? ' selected' : ''}`} title={t.reroute}>
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { blend: BlendNode, op: OpNode, image: ImageSourceNode, reroute: RerouteNode };
const edgeTypes = { default: NodeWire };

function asInputHandle(id: string | null | undefined): InputHandle | undefined {
  return id === 'a' || id === 'b' || id === 'mask' ? id : undefined;
}

/** Drawn size of a freshly added node, near enough to put its port where the wire was dropped. */
const DROPPED_NODE = { width: 92, height: 82 };
const DROPPED_OUTPUT_HEIGHT = 38;

/** Where a node added from `port` goes, so that the port it connects with is at `drop`. */
function droppedNodePosition(kind: AddableKind, port: PortRef, drop: { x: number; y: number }): { x: number; y: number } {
  const height = kind === 'output' ? DROPPED_OUTPUT_HEIGHT : DROPPED_NODE.height;
  return { x: port.side === 'source' ? drop.x : drop.x - DROPPED_NODE.width, y: drop.y - height / 2 };
}

/** A wire dropped on empty space, waiting for the choice in the add menu. */
interface DroppedWire {
  port: PortRef;
  kinds: readonly AddableKind[];
  /** The drop in client coordinates (the menu) and in graph coordinates (the node). */
  at: { x: number; y: number };
  drop: { x: number; y: number };
  /** The graph the menu was opened on; any change to it (undo, another photo) closes the menu. */
  graph: GraphDoc;
}

/** Pure GraphDoc → React Flow Node[] projection, shared by the initial state and the resync effect below. */
function buildNodes(
  graph: GraphDoc,
  fileName: string | null,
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
  lutNodeMissing: Record<string, boolean>,
  /** The badges' tips and the nodes' names are in this language. */
  t: Texts<'nodes'>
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
        badgeTitle = t.externalRunning;
      } else if (externalNodeErrors[n.id]) {
        badge = '⚠';
        badgeTitle = externalNodeErrors[n.id];
      } else if (externalNodeNeedsConfirm[n.id]) {
        badge = '●';
        badgeTitle = t.externalConfirm;
      }
    }
    // In-engine ML denoise (denoise v2, stage 1): same priority ordering as
    // the external node's badge above (running > error > needs-something).
    if (n.kind === DENOISE_KIND) {
      if (denoiseNodeRunning[n.id]) {
        badge = '⟳';
        badgeTitle = t.denoiseRunning;
      } else if (denoiseNodeErrors[n.id]) {
        badge = '⚠';
        badgeTitle = denoiseNodeErrors[n.id];
      } else if (denoiseNodeNeedsConsent[n.id]) {
        badge = '●';
        badgeTitle = t.denoiseConsent;
      }
    }
    // LUT import node (docs/brief-bank/lut-import-node.md): same badge
    // mechanism as the image node's own missing-file glyph, reused via
    // OpNode's generic badge/badgeTitle (a LUT node is 1-in/1-out, unlike
    // the zero-input ImageSourceNode).
    if (n.kind === LUT_KIND && lutNodeMissing[n.id]) {
      badge = '⚠';
      badgeTitle = t.lutMissing;
    }
    return {
      id: n.id,
      type:
        n.kind === 'input' ? 'input' : n.kind === 'output' ? 'output' : n.kind === BLEND_KIND ? 'blend' : n.kind === IMAGE_KIND ? 'image' : n.kind === REROUTE_KIND ? 'reroute' : 'op',
      data: {
        label: nodeName(n, fileName),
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
        linkedLook: n.kind === DEVELOP_KIND ? n.link?.look : undefined,
      },
      position: n.position,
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
        n.kind === REROUTE_KIND ||
        (n.kind === 'output' && outputCount > 1),
    };
  }) as Node[];
}

/**
 * A rebuilt node without `measured` counts as unmeasured until React Flow has
 * observed it again: a selection box dragged over a thumbnail refresh would
 * then select every node, and the frame around the selection would collapse.
 * So the size is carried over, unless the text that sets it changed.
 */
function keepMeasured(next: Node[], prev: Node[]): Node[] {
  const byId = new Map(prev.map((n) => [n.id, n]));
  return next.map((n) => {
    const old = byId.get(n.id);
    const same = old?.measured && old.type === n.type && old.data.label === n.data.label && old.data.linkedLook === n.data.linkedLook;
    return same ? { ...n, measured: old.measured } : n;
  });
}

/**
 * React Flow keeps the frame of a box selection until the next click. When
 * the selection empties some other way (undo, another photo) the frame would
 * stay behind as a dot at the graph's origin.
 */
function SelectionFrameReset({ empty }: { empty: boolean }) {
  const rfStore = useStoreApi();
  useEffect(() => {
    if (empty) rfStore.setState({ nodesSelectionActive: false });
  }, [empty, rfStore]);
  return null;
}

/**
 * Node editor rendering the GraphDoc. The selection (nodeSelectionStore.ts)
 * feeds the inspector; ops can be inserted before the output (toolbar),
 * removed (Delete/Backspace), and rewired by dragging a connection onto an
 * input — the store validates and rejects wirings that break the DAG.
 */
export function NodeEditorPanel() {
  const t = useText('nodes');
  const fileName = useAppStore((s) => s.fileName);
  const imagePath = useAppStore((s) => s.imagePath);
  // Item 1's fitView trigger reads this too — see the doc comment below on
  // why it keys off 'ready' rather than the raw imagePath change.
  const imageStatus = useAppStore((s) => s.imageStatus);
  const graph = useAppStore((s) => s.graph);
  const moveNodes = useAppStore((s) => s.moveNodes);
  const arrangeNodes = useAppStore((s) => s.arrangeNodes);
  const addOpNode = useAppStore((s) => s.addOpNode);
  const connectEdge = useAppStore((s) => s.connectEdge);
  const addNodeFromPort = useAppStore((s) => s.addNodeFromPort);
  const removeNodesAndEdges = useAppStore((s) => s.removeNodesAndEdges);
  const connectNotice = useAppStore((s) => s.connectNotice);
  const graphBroken = useAppStore((s) => s.graphBroken);
  // Per-node-preview pack: RENDER OUTPUT, not doc input (kept out of
  // GraphDoc/history entirely — see appStore.ts's nodeThumbs/inspectNodeId
  // doc comments) but still flows through buildNodes/rfNodes below like any
  // other per-node display data, rather than a second, competing per-frame
  // write path into React Flow.
  const nodeThumbs = useAppStore((s) => s.nodeThumbs);
  const inspectNodeId = useAppStore((s) => s.inspectNodeId);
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
  const selection = useNodeSelection();
  // True from the press that may start a selection box to its release.
  const boxingRef = useRef(false);

  // React Flow's OWN, LOCAL node list — NOT derived fresh from `graph` on
  // every render. This is the fix for the node-drag lag (#pointer-drag-lag):
  // node.position is layout-only (graphDoc.ts's buildPlan never reads it), so
  // dragging must never write to the store per mouse-move — that would push
  // one history entry per pixel AND make CanvasView's render effect re-post
  // to the worker on every move. Instead, onNodesChange applies EVERY change
  // (including in-flight 'position' drag changes) to this local state only;
  // the GraphDoc is written exactly once, at drag end (onNodeDragStop below).
  // nodeThumbs/inspectNodeId resync the SAME way as graph/fileName
  // below (they change at most every ~300ms, via CanvasView's debounce — far
  // below drag-lag territory, so no extra guard is needed for them).
  const [rfNodes, setRfNodes] = useState<Node[]>(() =>
    buildNodes(
      graph,
      fileName,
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
      t
    )
  );
  // Suppressed while a drag is in flight: the store's node position is still
  // the PRE-drag value until drop, so resyncing from it mid-drag would fight
  // the local per-move state right back into the lag this exists to avoid.
  const draggingRef = useRef(false);
  // Bumped when a drag ends without the graph changing: a resync suppressed
  // during the drag would otherwise never run.
  const [resyncTick, setResyncTick] = useState(0);
  useEffect(() => {
    if (draggingRef.current) return;
    setRfNodes((prev) =>
      keepMeasured(
        buildNodes(
          graph,
          fileName,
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
          t
        ),
        prev
      )
    );
  }, [
    graph,
    fileName,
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
    t,
    resyncTick,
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
    rfInstanceRef.current?.fitView(AUTO_FIT);
  }, [rfNodes]);

  // Nodes React Flow actually renders: always the stored doc positions,
  // fully draggable — Arrange (below) is a real, undoable graph mutation now
  // (node-editor-ux.md's auto-layout-toggle prototype decided 2026-07-18),
  // not a view-only projection, so there's no second position source to pick
  // between anymore.
  const displayNodes = useMemo(() => {
    const selected = new Set(selection.nodeIds);
    return rfNodes.map((n) => (selected.has(n.id) ? { ...n, selected: true } : n));
  }, [rfNodes, selection.nodeIds]);

  const edges: Edge[] = graph.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    targetHandle: e.targetHandle,
    selected: selection.edgeIds.includes(e.id),
    ariaLabel: t.a11yWire(e.source, e.target),
  }));

  const ariaLabelConfig = useMemo(
    () => ({ 'node.a11yDescription.keyboardDisabled': t.a11yNode, 'edge.a11yDescription.default': t.a11yEdge }),
    [t]
  );

  // The one way a selection change reaches the store from React Flow.
  const commitSelection = useCallback((sel: NodeSelection) => {
    if (boxingRef.current) setNodeSelectionLive(sel);
    else setNodeSelection(sel);
  }, []);
  // React Flow has already applied its own rules (click selects one, ⌘-click
  // toggles, a click inside a group keeps the group) through onNodesChange.
  // What is left is which of the selected nodes the Inspector shows.
  const onNodeClick: NodeMouseHandler = useCallback((_ev, node) => {
    const sel = useNodeSelection.getState();
    if (sel.nodeIds.includes(node.id)) setNodeSelection({ ...sel, primary: node.id });
  }, []);
  // Every intermediate drag position lands in local state only (see rfNodes
  // above) — applyNodeChanges is the same helper React Flow's own
  // useNodesState uses. Not applied:
  //  - 'select': the selection lives in nodeSelectionStore.
  //  - 'remove': the graph decides (onDelete below). The store can refuse a
  //    deletion, and the node must then stay on screen.
  //  - 'position' outside a drag: React Flow moves a focused node with the
  //    arrow keys. Those keys step the filmstrip, and the move would never
  //    reach the graph.
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const selects = changes.filter((c) => c.type === 'select');
      if (selects.length > 0) {
        const sel = useNodeSelection.getState();
        const nodeIds = applySelectChanges(sel.nodeIds, selects);
        if (nodeIds !== sel.nodeIds) commitSelection({ ...sel, nodeIds });
      }
      const rest = changes.filter(
        (c) => c.type !== 'select' && c.type !== 'remove' && (c.type !== 'position' || draggingRef.current)
      );
      if (rest.length > 0) setRfNodes((nds) => applyNodeChanges(rest, nds));
    },
    [commitSelection]
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      // A box also selects every edge touching a boxed node. Ignored: with
      // only the input boxed, Delete would cut its wire.
      const selects = changes.filter((c) => c.type === 'select').filter((c) => !(boxingRef.current && c.selected));
      if (selects.length === 0) return;
      const sel = useNodeSelection.getState();
      const edgeIds = applySelectChanges(sel.edgeIds, selects);
      if (edgeIds !== sel.edgeIds) commitSelection({ ...sel, edgeIds });
    },
    [commitSelection]
  );
  // Both also fire when the selection's frame is dragged instead of a node.
  const onNodeDragStart: OnNodeDrag = useCallback(() => {
    draggingRef.current = true;
  }, []);
  // The ONE point the GraphDoc actually changes: one moveNodes call, one
  // history entry, however many nodes and mouse-moves the drag contained.
  const onNodeDragStop: OnNodeDrag = useCallback(
    (_ev, _node, nodes) => {
      draggingRef.current = false;
      const moved = moveNodes(Object.fromEntries(nodes.map((n) => [n.id, n.position])));
      if (!moved) setResyncTick((n) => n + 1);
    },
    [moveNodes]
  );
  const onConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target) return;
      connectEdge(conn.source, conn.target, asInputHandle(conn.targetHandle));
    },
    [connectEdge]
  );

  const [droppedWire, setDroppedWire] = useState<DroppedWire | null>(null);
  const openWire = droppedWire?.graph === graph ? droppedWire : null;
  const menuListRef = useRef<HTMLDivElement>(null);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = openWire !== null;
  const closeMenu = useCallback(() => setDroppedWire(null), []);
  const onConnectEnd: OnConnectEnd = useCallback((ev, { fromHandle, toHandle }) => {
    const rf = rfInstanceRef.current;
    const target = ev.target as HTMLElement;
    // `toHandle` is set near a port too, also one that refuses the wire.
    if (!rf || !fromHandle || toHandle || !target.closest('.react-flow__pane') || target.closest('.react-flow__node')) return;
    const pointer = 'changedTouches' in ev ? ev.changedTouches[0] : ev;
    if (!pointer) return;
    const { nodeId } = fromHandle;
    const port: PortRef =
      fromHandle.type === 'source' ? { nodeId, side: 'source' } : { nodeId, side: 'target', handle: asInputHandle(fromHandle.id) };
    const doc = useAppStore.getState().graph;
    const kinds = addableKindsForPort(doc, port);
    if (kinds.length === 0) return;
    const at = { x: pointer.clientX, y: pointer.clientY };
    setDroppedWire({ port, kinds, at, drop: rf.screenToFlowPosition(at), graph: doc });
  }, []);
  const onEdgeDoubleClick: EdgeMouseHandler = useCallback((ev, edge) => {
    const rf = rfInstanceRef.current;
    if (rf) insertRerouteAt(edge.id, rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY }));
  }, []);
  // One handler for nodes and edges, so a mixed selection is one undo entry.
  // React Flow leaves out nodes that are not `deletable` and adds the edges
  // touching the deleted ones; the store lets those go with their node.
  const onDelete = useCallback(
    ({ nodes: deletedNodes, edges: deletedEdges }: { nodes: Node[]; edges: Edge[] }) => {
      removeNodesAndEdges(
        deletedNodes.map((n) => n.id),
        deletedEdges.map((e) => e.id)
      );
    },
    [removeNodesAndEdges]
  );
  /** Frames the selected nodes, or the whole graph when none is selected. */
  const fitToSelection = useCallback(() => {
    const { nodeIds } = useNodeSelection.getState();
    void rfInstanceRef.current?.fitView({ ...MANUAL_FIT, nodes: nodeIds.length > 0 ? nodeIds.map((id) => ({ id })) : undefined });
  }, []);

  const editorRef = useRef<HTMLDivElement>(null);
  const lastPressInsideRef = useRef(false);
  useEffect(() => {
    const onPointerDown = (ev: PointerEvent) => {
      lastPressInsideRef.current = editorRef.current?.contains(ev.target as globalThis.Node) === true;
    };
    // On window, so it runs after React Flow has handled the release.
    const onPointerEnd = () => {
      if (!boxingRef.current) return;
      boxingRef.current = false;
      setNodeSelection(useNodeSelection.getState());
    };
    // `F` belongs to the editor only while the user is working in it. DOM
    // focus cannot tell: a press on empty space focuses nothing.
    const onKeyDown = (ev: KeyboardEvent) => {
      // Ahead of App.tsx's shortcuts on the same target and phase: a child's
      // effects run before its parent's, so this listener was added first.
      if (menuOpenRef.current) {
        portAddMenuKey(ev, menuListRef.current, closeMenu);
        return;
      }
      if (ev.key.toLowerCase() !== 'f' || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
      if (!lastPressInsideRef.current || controlOwnsKey(ev) || isTextEntry(ev.target)) return;
      ev.preventDefault();
      fitToSelection();
    };
    window.addEventListener('pointerdown', onPointerDown, { capture: true });
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [fitToSelection, closeMenu]);

  const onPointerDownCapture = useCallback((ev: React.PointerEvent) => {
    const target = ev.target as HTMLElement;
    if (ev.button === 0) {
      // Shift starts a box over a node too (React Flow's selectionKeyCode).
      boxingRef.current = target.classList.contains('react-flow__pane') || ev.shiftKey;
      return;
    }
    // React Flow pans only from empty space; with the right button there is
    // nothing else a drag from a node, an edge or the frame could mean.
    const rf = rfInstanceRef.current;
    if (ev.button !== 2 || !rf || !target.closest('.nopan')) return;
    const from = { x: ev.clientX, y: ev.clientY, view: rf.getViewport() };
    const onMove = (move: PointerEvent) =>
      void rf.setViewport({ ...from.view, x: from.view.x + move.clientX - from.x, y: from.view.y + move.clientY - from.y });
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }, []);
  const onClickCapture = useCallback((ev: React.MouseEvent) => {
    const target = ev.target as HTMLElement;
    // ⌥-click toggles inspect mode instead of selecting (per-node-preview
    // pack, tier 2) — taken here, before React Flow selects the node. The
    // node's always-visible "eye" button (NodeThumb above) does the same.
    const id = ev.altKey && !target.closest('button') ? target.closest<HTMLElement>('.react-flow__node')?.dataset.id : undefined;
    if (id !== undefined) {
      ev.stopPropagation();
      const app = useAppStore.getState();
      app.setInspectNode(app.inspectNodeId === id ? null : id);
      return;
    }
    // A click between the nodes of a box selection is a click on empty space.
    if (target.classList.contains('react-flow__nodesselection-rect')) setNodeSelection(EMPTY_SELECTION);
  }, []);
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
    <div className="node-editor" ref={editorRef} onPointerDownCapture={onPointerDownCapture} onClickCapture={onClickCapture}>
      {graphBroken && (
        <div className="node-editor-banner" data-testid="broken-banner">
          {t.broken}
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
        edgeTypes={edgeTypes}
        colorMode="dark"
        fitView
        fitViewOptions={AUTO_FIT}
        minZoom={MIN_ZOOM}
        selectionOnDrag
        panOnDrag={PAN_BUTTONS}
        panActivationKeyCode={null} // Space fits the preview (App.tsx)
        onInit={onInit}
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={ariaLabelConfig}
        deleteKeyCode={['Backspace', 'Delete']}
        onNodeClick={onNodeClick}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        onDelete={onDelete}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        onEdgeDoubleClick={onEdgeDoubleClick}
        onPaneClick={() => setNodeSelection(EMPTY_SELECTION)}
      >
        <Background gap={16} />
        <SelectionFrameReset empty={selection.nodeIds.length === 0} />
      </ReactFlow>
      {/* Placed AFTER <ReactFlow> in the DOM (same trick CanvasView.tsx's
          .canvas-controls uses over the canvas element) so it isn't buried
          under React Flow's own panes despite both being position: absolute
          siblings inside .node-editor's stacking context. */}
      <div className="node-editor-footer">
        <div className="node-editor-hint" data-testid="node-editor-hint">
          {t.hint}
        </div>
        <div className="node-editor-controls">
          <Button
            onClick={fitToSelection}
            data-testid="node-editor-fit"
            tip={selection.nodeIds.length > 0 ? t.fitSelectionTip : t.fitAllTip}
          >
            {selection.nodeIds.length > 0 ? t.fitSelection : t.fitAll}
          </Button>
          <Button
            onClick={onArrange}
            data-testid="node-editor-arrange"
            tip={t.arrangeTip}
          >
            {t.arrange}
          </Button>
        </div>
      </div>
      {openWire && (
        <PortAddMenu
          at={openWire.at}
          kinds={openWire.kinds}
          listRef={menuListRef}
          onClose={closeMenu}
          onPick={(kind) => {
            closeMenu();
            addNodeFromPort(kind, openWire.port, droppedNodePosition(kind, openWire.port, openWire.drop));
          }}
        />
      )}
    </div>
  );
}
