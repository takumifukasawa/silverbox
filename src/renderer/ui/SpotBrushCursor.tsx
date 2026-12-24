import { circleOutline, hasPerspective, outputPointerToAnchor, outputRadiusToAnchor } from '../engine/graph/anchorSpace';
import type { GeometryParams } from '../engine/graph/graphDoc';
import { openPath } from './outlinePath';
import type { ViewportState } from './useCanvasViewport';

interface Props {
  /** Pointer position, normalized 0..1 against the render output — same convention as spotsNode.ts's Spot / SpotDrawOverlay. */
  pos: { x: number; y: number };
  /** Current NEXT-spot brush radius, normalized by max(canvasWidth, canvasHeight) — same convention as SpotDrawOverlay. */
  radius: number;
  view: ViewportState;
  canvasWidth: number;
  canvasHeight: number;
  /** The committed input-node geometry + decoded oriented dims: with perspective the ring is the photo's circle, not the canvas's. */
  geometry: GeometryParams;
  orientedWidth: number;
  orientedHeight: number;
}

/**
 * Round-12 fix pack item 5 ("調整はできるけど十字カーソルだとサイズが伝わらない"): LR's
 * brush-cursor treatment for spot mode — a circle outline at the CURRENT
 * brush radius plus a small center cross, following the pointer whenever it
 * is over the canvas in spot mode AND no drag is in progress (CanvasView.tsx
 * only renders this while `spotDraft` is null; SpotDrawOverlay above takes
 * over the instant a drag actually starts). The `[`/`]`/wheel radius
 * adjustments resize it for free — it just reads the same `spotBrushRadius`
 * store value SpotOverlay's own next-spot slider does, no extra wiring.
 *
 * Two-tone (white + dark) stroke — the same idea as .crop-rect's box-shadow
 * halo (round-10 fix pack item 5), reimplemented as a paired dark-under /
 * white-over stroke since an SVG shape can't take a box-shadow (same
 * double-stroke trick CropOverlay.tsx's rotate glyph uses).
 */
export function SpotBrushCursor({
  pos,
  radius,
  view,
  canvasWidth,
  canvasHeight,
  geometry,
  orientedWidth,
  orientedHeight,
}: Props) {
  const maxDim = Math.max(canvasWidth, canvasHeight);
  const rPx = radius * maxDim;
  const cx = pos.x * canvasWidth;
  const cy = pos.y * canvasHeight;
  // Under perspective: the outline a spot placed here would have.
  const c = outputPointerToAnchor(pos.x, pos.y, geometry, orientedWidth, orientedHeight);
  const ring = hasPerspective(geometry)
    ? circleOutline(
        c.x,
        c.y,
        outputRadiusToAnchor(radius, geometry, orientedWidth, orientedHeight),
        geometry,
        orientedWidth,
        orientedHeight,
        { width: canvasWidth, height: canvasHeight },
        view.scale
      ).lines
    : null;
  const inner = ring ? Math.min(...ring.flat().map((p) => Math.hypot(p.x - cx, p.y - cy))) : rPx;
  // Small fixed-ish cross, capped so it never outgrows a tiny brush circle.
  const crossHalf = Math.min(6, inner * 0.4);
  return (
    <svg
      className="spot-brush-cursor"
      data-testid="spot-brush-cursor"
      width={canvasWidth}
      height={canvasHeight}
      style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}
    >
      {ring ? (
        <>
          <path className="spot-brush-cursor-ring-under" d={openPath(ring)} />
          <path className="spot-brush-cursor-ring" d={openPath(ring)} />
        </>
      ) : (
        <>
          <circle className="spot-brush-cursor-ring-under" cx={cx} cy={cy} r={rPx} />
          <circle className="spot-brush-cursor-ring" cx={cx} cy={cy} r={rPx} />
        </>
      )}
      <line className="spot-brush-cursor-cross-under" x1={cx - crossHalf} y1={cy} x2={cx + crossHalf} y2={cy} />
      <line className="spot-brush-cursor-cross-under" x1={cx} y1={cy - crossHalf} x2={cx} y2={cy + crossHalf} />
      <line className="spot-brush-cursor-cross" x1={cx - crossHalf} y1={cy} x2={cx + crossHalf} y2={cy} />
      <line className="spot-brush-cursor-cross" x1={cx} y1={cy - crossHalf} x2={cx} y2={cy + crossHalf} />
    </svg>
  );
}
