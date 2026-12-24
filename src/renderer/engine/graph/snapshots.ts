/**
 * Snapshots (docs/sidecar-spec.md §3.4): named copies of a photo's whole
 * graph, stored on the look file's wrapper as
 * `snapshots: [{ name, createdAt, graph }]`.
 *
 * The list deliberately stays an UNKNOWN wrapper key to graphDoc.ts: it rides
 * in `SidecarDoc.unknown`, which every writer of a look file (the open
 * photo's save, ratings, batch apply, shared-look publish, undo of a batch)
 * already round-trips verbatim. So no writer can drop it, and nothing that
 * takes only a graph (presets, shared looks, the look hash, diffs, the CLI)
 * ever sees it. The functions here are the only readers and writers of the
 * key; all are pure and return new wrapper fields.
 */
import { parseGraphDoc, serializeGraphDoc, SIDECAR_SCHEMA_VERSION, type GraphDoc } from './graphDoc';

/** Most snapshots one look file may hold; saving past it is refused, nothing is evicted. */
export const MAX_SNAPSHOTS = 32;

/** The wrapper's unknown fields, as the store holds them (`sidecarUnknownFields`). */
export type WrapperFields = Record<string, unknown> | null | undefined;

export interface SnapshotInfo {
  /** Position in the file's array — what the other functions take. Skips over malformed entries. */
  index: number;
  name: string;
  /** ISO-8601; '' when the file has none. */
  createdAt: string;
}

type Refused = { ok: false; reason: string };
export type SnapshotFieldsResult = { ok: true; fields: Record<string, unknown> | null } | Refused;
export type SnapshotGraphResult = { ok: true; name: string; graph: GraphDoc } | Refused;

const EMPTY_NAME: Refused = { ok: false, reason: 'a snapshot needs a name' };
const NOT_FOUND: Refused = { ok: false, reason: 'that snapshot does not exist' };

function rawList(fields: WrapperFields): unknown[] {
  return Array.isArray(fields?.snapshots) ? fields.snapshots : [];
}

/** The entry at `index` when it is usable (a named object with a graph object), else null. */
function entryAt(list: unknown[], index: number): (Record<string, unknown> & { name: string }) | null {
  const e = list[index];
  if (typeof e !== 'object' || e === null) return null;
  const rec = e as Record<string, unknown>;
  return typeof rec.name === 'string' && typeof rec.graph === 'object' && rec.graph !== null ? (rec as Record<string, unknown> & { name: string }) : null;
}

/** `fields` with its list replaced; an empty list drops the key, and no keys at all is null. */
function withList(fields: WrapperFields, list: unknown[]): Record<string, unknown> | null {
  const { snapshots: _old, ...rest } = fields ?? {};
  if (list.length > 0) return { ...rest, snapshots: list };
  return Object.keys(rest).length > 0 ? rest : null;
}

/** The usable snapshots in file order. Malformed entries are left out here but stay in the file. */
export function listSnapshots(fields: WrapperFields): SnapshotInfo[] {
  const list = rawList(fields);
  return list.flatMap((_, index) => {
    const e = entryAt(list, index);
    return e ? [{ index, name: e.name, createdAt: typeof e.createdAt === 'string' ? e.createdAt : '' }] : [];
  });
}

/** Append a snapshot of `graph`, geometry and `link` included. Refused at MAX_SNAPSHOTS. */
export function addSnapshot(fields: WrapperFields, name: string, graph: GraphDoc, createdAt: string): SnapshotFieldsResult {
  const trimmed = name.trim();
  if (trimmed === '') return EMPTY_NAME;
  if (fields?.snapshots !== undefined && !Array.isArray(fields.snapshots)) {
    return { ok: false, reason: 'the look file holds a "snapshots" value this version cannot read' };
  }
  const list = rawList(fields);
  if (list.length >= MAX_SNAPSHOTS) {
    return { ok: false, reason: `a photo can hold ${MAX_SNAPSHOTS} snapshots — delete one first` };
  }
  // Through the look file's own writer: the stored graph has the file form of
  // `graph` and shares nothing with the live document.
  const wrapper = JSON.parse(serializeGraphDoc(graph, null, null)) as { graph: unknown };
  return { ok: true, fields: withList(fields, [...list, { name: trimmed, createdAt, graph: wrapper.graph }]) };
}

export function renameSnapshot(fields: WrapperFields, index: number, name: string): SnapshotFieldsResult {
  const trimmed = name.trim();
  if (trimmed === '') return EMPTY_NAME;
  const list = rawList(fields);
  const entry = entryAt(list, index);
  if (!entry) return NOT_FOUND;
  return { ok: true, fields: withList(fields, list.map((e, i) => (i === index ? { ...entry, name: trimmed } : e))) };
}

export function removeSnapshot(fields: WrapperFields, index: number): SnapshotFieldsResult {
  const list = rawList(fields);
  if (!entryAt(list, index)) return NOT_FOUND;
  return { ok: true, fields: withList(fields, list.filter((_, i) => i !== index)) };
}

/**
 * The snapshot's graph, through the look file's own reader — so it is
 * validated and filled in exactly like a graph loaded from disk, and a graph
 * this build cannot read is refused with the reader's reason.
 */
export function snapshotGraphAt(fields: WrapperFields, index: number): SnapshotGraphResult {
  const entry = entryAt(rawList(fields), index);
  if (!entry) return NOT_FOUND;
  try {
    const { graph } = parseGraphDoc(JSON.stringify({ schemaVersion: SIDECAR_SCHEMA_VERSION, graph: entry.graph }));
    return { ok: true, name: entry.name, graph };
  } catch (err) {
    return { ok: false, reason: `the snapshot could not be read: ${err instanceof Error ? err.message : String(err)}` };
  }
}
