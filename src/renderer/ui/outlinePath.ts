import type { NormPoint } from '../engine/graph/anchorSpace';

const at = (p: NormPoint) => `${p.x.toFixed(3)} ${p.y.toFixed(3)}`;

/** SVG path data of open runs of points (canvas px). */
export function openPath(lines: NormPoint[][]): string {
  return lines.map((run) => `M${run.map(at).join('L')}`).join('');
}

/** SVG path data of one closed area; empty for no area. */
export function areaPath(area: NormPoint[]): string {
  return area.length > 2 ? `M${area.map(at).join('L')}Z` : '';
}
