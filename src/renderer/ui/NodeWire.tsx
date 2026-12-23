import { BezierEdge, EdgeLabelRenderer, getBezierPath, useStore, type EdgeProps } from '@xyflow/react';
import { useAppStore } from '../store/appStore';
import { IconButton } from './kit';
import { useText } from '../i18n';
import { REROUTE_NODE_SIZE } from './nodeAutoLayout';
import { selectOnly } from './nodeSelection';
import { setNodeSelection, useNodeSelection } from './nodeSelectionStore';

/** How far above the wire the button sits, in screen px: a double-click on the wire's middle must not land on it. */
const BUTTON_OFFSET = 20;

/** Splits a wire with a reroute node centred on `at` (graph coordinates) and selects it. */
export function insertRerouteAt(edgeId: string, at: { x: number; y: number }): void {
  const id = useAppStore
    .getState()
    .insertReroute(edgeId, { x: at.x - REROUTE_NODE_SIZE / 2, y: at.y - REROUTE_NODE_SIZE / 2 });
  if (id !== null) setNodeSelection(selectOnly(id));
}

function RerouteButton({ edgeId, x, y }: { edgeId: string; x: number; y: number }) {
  const t = useText('nodes');
  // Scaled back to its normal size at any zoom.
  const zoom = useStore((s) => s.transform[2]);
  return (
    <EdgeLabelRenderer>
      <div
        className="node-wire-button nodrag nopan"
        style={{ transform: `translate(${x}px, ${y}px) scale(${1 / zoom}) translate(-50%, -50%) translateY(${-BUTTON_OFFSET}px)` }}
      >
        <IconButton
          label={t.addReroute}
          data-testid="add-reroute"
          onClick={() => insertRerouteAt(edgeId, { x, y })}
        >
          <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
            <path d="M0.5 6H3.5M8.5 6H11.5" />
            <circle cx="6" cy="6" r="2.5" />
          </svg>
        </IconButton>
      </div>
    </EdgeLabelRenderer>
  );
}

/** React Flow's default wire, plus the reroute button while it is the only thing selected. */
export function NodeWire(props: EdgeProps) {
  const only = useNodeSelection((s) => s.nodeIds.length === 0 && s.edgeIds.length === 1 && s.edgeIds[0] === props.id);
  const [, x, y] = getBezierPath(props);
  return (
    <>
      <BezierEdge {...props} />
      {only && <RerouteButton edgeId={props.id} x={x} y={y} />}
    </>
  );
}
