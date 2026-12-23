/**
 * What the UI calls a node and an output's own export settings. In English that is the engine's
 * wording as it is; the engine knows no other language (docs/spec/i18n.md), so the Japanese is
 * composed here. Call these while rendering, like ui/labels.ts.
 */
import {
  describeExportOverridesRaw,
  nodeLabel,
  outputName,
  type AddableKind,
  type ExportOverrides,
  type GraphNode,
  type GraphNodeKind,
} from '../engine/graph/graphDoc';
import { currentLanguage, text } from '../i18n';
import { OVERRIDE_BADGE_JA } from '../i18n/exportDialogs';
import { NODE_NAMES_JA, outputNodeNameJa } from '../i18n/nodes';

const isNotAddable = (kind: GraphNodeKind): kind is Exclude<GraphNodeKind, AddableKind> => kind in NODE_NAMES_JA;

/** A node's name on its body and in the inspect badge: its kind, then the file or output it stands for. */
export function nodeName(node: GraphNode, fileName: string | null): string {
  if (currentLanguage() !== 'ja') return nodeLabel(node, fileName);
  const { kind } = node;
  if (kind === 'output') return outputNodeNameJa(outputName(node));
  const name = isNotAddable(kind) ? NODE_NAMES_JA[kind] : text('labels').kinds[kind];
  const path = kind === 'input' ? fileName : kind === 'image' ? node.image?.path : kind === 'lut' ? node.lut?.path : null;
  return path ? `${name} — ${path.split(/[\\/]/).pop()}` : name;
}

/** An output's own export settings in short ("q80 · 2048px"); null when it has none. */
export function overridesBadge(e: ExportOverrides | null | undefined): string | null {
  if (currentLanguage() !== 'ja' || !e) return describeExportOverridesRaw(e);
  const t = OVERRIDE_BADGE_JA;
  const parts: string[] = [];
  if (e.quality !== undefined) parts.push(t.quality(e.quality));
  if (e.maxDim !== undefined) parts.push(t.maxDim(e.maxDim));
  if (e.metadata !== undefined) parts.push(t.metadata(e.metadata));
  if (e.colorSpace !== undefined) parts.push(COLOR_SPACES[e.colorSpace] ?? e.colorSpace);
  if (e.sharpen !== undefined) parts.push(t.sharpen(e.sharpen));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** The same in every language. */
export const COLOR_SPACES: Record<string, string> = { srgb: 'sRGB', p3: 'Display P3' };
