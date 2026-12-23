import type { AddableKind } from '../engine/graph/graphDoc';
import { CUSTOM_KIND, isOpKind, OPS } from '../engine/graph/ops';

/** A node kind as the two add menus (Toolbar, PortAddMenu) name it: in words, like every menu. */
export function addKindLabel(kind: AddableKind): string {
  if (kind === CUSTOM_KIND) return 'Custom shader';
  if (kind === 'lut') return 'LUT';
  if (kind === 'localtone') return 'Local tone';
  return capitalized(isOpKind(kind) ? OPS[kind].label.toLowerCase() : kind);
}

/** An option whose id is also its name ('minimal', 'red'), as a control shows it. */
export function capitalized(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}
