import { useId } from 'react';
import { circleOutline, linearOutline } from '../engine/graph/anchorSpace';
import type { GeometryParams } from '../engine/graph/graphDoc';
import type { MaskShape } from '../engine/graph/maskNode';
import { areaPath, openPath } from './outlinePath';

/** Strength of the area fill at a linear mask's p0 end. */
const LINEAR_AREA_OPACITY = 0.3;

/**
 * Lightroom-style AREA preview for a mask shape (UX pack C §5), shared by the
 * live draw gesture (MaskDrawOverlay) and the post-create edit handles
 * (MaskOverlay) so both communicate WHAT the mask affects, not just its
 * outline. Coordinates are OUTPUT-frame normalized (0..1) — the caller
 * converts anchor→output before handing a shape here.
 *
 * Radial: a translucent fill inside the circle + a dashed "feather" circle at
 * radius·(1−feather) — the inner edge where the mask weight is still 1 before
 * it falls to 0 at `radius` (maskNode.ts's e0 = radius·(1−feather) falloff).
 * Linear: three parallel lines perpendicular to the axis (100% at p0, 50% at
 * the midpoint, 0% at p1) over a translucent gradient fading along the axis.
 * Every stroke carries a thin dark under-stroke so it reads on both bright and
 * dark image regions (the existing overlay convention).
 *
 * With perspective the map is not rigid and no output-frame circle or parallel
 * lines exist: MaskShapePerspectivePreview below draws the same picture from
 * the stored shape.
 */
export type PreviewShape =
  | { type: 'radial'; cx: number; cy: number; radius: number; feather: number }
  | { type: 'linear'; x0: number; y0: number; x1: number; y1: number; feather: number };

export function MaskShapePreview({
  shape,
  canvasWidth,
  canvasHeight,
}: {
  shape: PreviewShape;
  canvasWidth: number;
  canvasHeight: number;
}) {
  const rawId = useId();
  const gradId = `mask-grad-${rawId.replace(/:/g, '')}`;
  const maxDim = Math.max(canvasWidth, canvasHeight);

  if (shape.type === 'radial') {
    const cx = shape.cx * canvasWidth;
    const cy = shape.cy * canvasHeight;
    const r = shape.radius * maxDim;
    const rInner = Math.max(0, r * (1 - shape.feather));
    return (
      <g className="mask-area-preview" data-testid="mask-area-radial">
        <circle className="mask-area-fill" cx={cx} cy={cy} r={r} />
        <circle className="mask-area-outline-under" cx={cx} cy={cy} r={r} />
        <circle className="mask-area-outline" cx={cx} cy={cy} r={r} />
        <circle className="mask-area-feather" data-testid="mask-area-feather" cx={cx} cy={cy} r={rInner} />
      </g>
    );
  }

  const x0 = shape.x0 * canvasWidth;
  const y0 = shape.y0 * canvasHeight;
  const x1 = shape.x1 * canvasWidth;
  const y1 = shape.y1 * canvasHeight;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  // unit perpendicular to the axis, extended to span the whole frame so the
  // guide lines read as full-width gradient boundaries (LR behavior)
  const px = -dy / len;
  const py = dx / len;
  const half = maxDim; // generous — clipped by the SVG viewport
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const guide = (gx: number, gy: number, cls: string, testid: string) => (
    <>
      <line className="mask-area-line-under" x1={gx - px * half} y1={gy - py * half} x2={gx + px * half} y2={gy + py * half} />
      <line
        className={cls}
        data-testid={testid}
        x1={gx - px * half}
        y1={gy - py * half}
        x2={gx + px * half}
        y2={gy + py * half}
      />
    </>
  );

  return (
    <g className="mask-area-preview" data-testid="mask-area-linear">
      <defs>
        <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1={x0} y1={y0} x2={x1} y2={y1}>
          {/* red = affected area, matching .mask-area-fill / the 'O' overlay (a
              white wash was ambiguous against highlights — round-4 feedback) */}
          <stop className="mask-area-gradient-stop" offset="0%" stopOpacity={LINEAR_AREA_OPACITY} />
          <stop className="mask-area-gradient-stop" offset="100%" stopOpacity={0} />
        </linearGradient>
      </defs>
      <rect className="mask-area-gradient" x={0} y={0} width={canvasWidth} height={canvasHeight} fill={`url(#${gradId})`} />
      {guide(x0, y0, 'mask-area-line mask-area-line-100', 'mask-area-line-100')}
      {guide(mx, my, 'mask-area-line mask-area-line-50', 'mask-area-line-50')}
      {guide(x1, y1, 'mask-area-line mask-area-line-0', 'mask-area-line-0')}
    </g>
  );
}

/**
 * The same area preview under perspective, from the STORED (anchor-space)
 * shape: the outline, feather line and guide lines are the mapped ones, so
 * they lie on the edge the mask pass really produces.
 */
export function MaskShapePerspectivePreview({
  shape,
  geometry,
  orientedWidth,
  orientedHeight,
  canvasWidth,
  canvasHeight,
  zoom,
}: {
  shape: MaskShape;
  geometry: GeometryParams;
  orientedWidth: number;
  orientedHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  zoom: number;
}) {
  const canvas = { width: canvasWidth, height: canvasHeight };
  if (shape.type === 'radial') {
    const circle = (radius: number) => circleOutline(shape.cx, shape.cy, radius, geometry, orientedWidth, orientedHeight, canvas, zoom);
    const rim = circle(shape.radius);
    const outline = openPath(rim.lines);
    return (
      <g className="mask-area-preview" data-testid="mask-area-radial">
        <path className="mask-area-fill" d={areaPath(rim.area)} />
        <path className="mask-area-outline-under" d={outline} />
        <path className="mask-area-outline" d={outline} />
        <path
          className="mask-area-feather"
          data-testid="mask-area-feather"
          d={openPath(circle(shape.radius * (1 - shape.feather)).lines)}
        />
      </g>
    );
  }
  if (shape.type !== 'linear') return null;

  const { lines, steps } = linearOutline(shape, geometry, orientedWidth, orientedHeight, canvas, LINEAR_AREA_OPACITY);
  return (
    <g className="mask-area-preview" data-testid="mask-area-linear">
      <g className="mask-area-gradient">
        {steps.map((step, i) => (
          <path key={i} className="mask-area-gradient-step" d={areaPath(step.area)} fillOpacity={step.opacity} />
        ))}
      </g>
      {(['100', '50', '0'] as const).map((name, i) => {
        const line = lines[i];
        if (!line) return null;
        const ends = { x1: line[0].x, y1: line[0].y, x2: line[1].x, y2: line[1].y };
        return (
          <g key={name}>
            <line className="mask-area-line-under" {...ends} />
            <line className={`mask-area-line mask-area-line-${name}`} data-testid={`mask-area-line-${name}`} {...ends} />
          </g>
        );
      })}
    </g>
  );
}
