/**
 * Snapshot format (docs/sidecar-spec.md §3.4): the pure list operations, and
 * the promise that `snapshots` survives every parse/serialize round trip
 * while no per-look format (preset, shared look, look hash, diff) carries it.
 */
import { describe, expect, it } from 'vitest';
import { defaultGraphDoc, DEVELOP_KIND, parseGraphDoc, serializeGraphDoc, type GraphDoc } from './graphDoc';
import { defaultDevelopParams } from './developNode';
import { lookHash } from './lookHash';
import { parsePresetFile, serializePreset } from './presetDoc';
import { diffLook } from '../look/diffLook';
import { addSnapshot, listSnapshots, MAX_SNAPSHOTS, removeSnapshot, renameSnapshot, snapshotGraphAt, type WrapperFields } from './snapshots';

const AT = '2026-12-24T00:00:00.000Z';
const LINK = { look: 'sunset-warm', follows: ['basic-tone' as const], materializedFrom: 'ab'.repeat(32) };

/** The default chain with `ev`, a linked Develop node and a non-identity crop. */
function editedGraph(ev: number): GraphDoc {
  const base = defaultGraphDoc();
  return {
    ...base,
    nodes: base.nodes.map((n) => {
      if (n.kind === DEVELOP_KIND) {
        const develop = defaultDevelopParams();
        return { ...n, develop: { ...develop, basic: { ...develop.basic, ev } }, link: LINK };
      }
      if (n.kind === 'input') return { ...n, geometry: { ...n.geometry!, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } } };
      return n;
    }),
  };
}

function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
}

/** Wrapper fields holding `n` snapshots named s0, s1, … */
function withSnapshots(n: number): WrapperFields {
  let fields: WrapperFields = null;
  for (let i = 0; i < n; i++) fields = ok(addSnapshot(fields, `s${i}`, editedGraph(i / 10), AT)).fields;
  return fields;
}

describe('snapshot list operations', () => {
  it('saves the whole graph (geometry and link included) and gives it back unchanged', () => {
    const { fields } = ok(addSnapshot(null, '  Warm  ', editedGraph(1.5), AT));
    expect(listSnapshots(fields)).toEqual([{ index: 0, name: 'Warm', createdAt: AT }]);
    const { graph } = ok(snapshotGraphAt(fields, 0));
    // same bytes as the document's own save + load of that graph
    expect(graph).toEqual(parseGraphDoc(serializeGraphDoc(editedGraph(1.5), null, null)).graph);
    expect(graph.nodes.find((n) => n.kind === DEVELOP_KIND)?.link).toEqual(LINK);
  });

  it('stores the graph in the file form of `graph` (type / from / to), detached from the live one', () => {
    const live = editedGraph(1);
    const { fields } = ok(addSnapshot(null, 'A', live, AT));
    live.nodes.find((n) => n.kind === DEVELOP_KIND)!.develop!.basic.ev = 9;
    const stored = (fields!.snapshots as { graph: { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] } }[])[0]!;
    expect(stored.graph.nodes.map((n) => n.type)).toEqual(['input', DEVELOP_KIND, 'output']);
    expect(stored.graph.edges[0]).toMatchObject({ from: 'in', to: 'dev' });
    expect(ok(snapshotGraphAt(fields, 0)).graph.nodes.find((n) => n.kind === DEVELOP_KIND)?.develop?.basic.ev).toBe(1);
  });

  it(`refuses the one past ${MAX_SNAPSHOTS} and drops none`, () => {
    expect(MAX_SNAPSHOTS).toBe(32);
    const full = withSnapshots(MAX_SNAPSHOTS);
    const r = addSnapshot(full, 'one more', editedGraph(0), AT);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('32') });
    expect(listSnapshots(full)).toHaveLength(MAX_SNAPSHOTS);
    // deleting one makes room again
    const freed = ok(removeSnapshot(full, 0)).fields;
    expect(listSnapshots(ok(addSnapshot(freed, 'one more', editedGraph(0), AT)).fields)).toHaveLength(MAX_SNAPSHOTS);
  });

  it('renames and removes by index, leaves the other entries alone and never mutates its input', () => {
    const fields = withSnapshots(3);
    const before = structuredClone(fields);
    expect(listSnapshots(ok(renameSnapshot(fields, 1, ' New ')).fields).map((s) => s.name)).toEqual(['s0', 'New', 's2']);
    expect(listSnapshots(ok(removeSnapshot(fields, 1)).fields).map((s) => s.name)).toEqual(['s0', 's2']);
    expect(fields).toEqual(before);
  });

  it('drops the key with the last snapshot, keeping the other unknown wrapper keys', () => {
    expect(ok(removeSnapshot(withSnapshots(1), 0)).fields).toBeNull();
    const { fields } = ok(addSnapshot({ future: 1 }, 'A', editedGraph(0), AT));
    expect(ok(removeSnapshot(fields, 0)).fields).toEqual({ future: 1 });
  });

  it('refuses an empty name and an index with no snapshot', () => {
    const fields = withSnapshots(1);
    expect(addSnapshot(fields, '  ', editedGraph(0), AT).ok).toBe(false);
    expect(renameSnapshot(fields, 0, '').ok).toBe(false);
    for (const i of [-1, 1, 0.5]) {
      expect(renameSnapshot(fields, i, 'x').ok).toBe(false);
      expect(removeSnapshot(fields, i).ok).toBe(false);
      expect(snapshotGraphAt(fields, i).ok).toBe(false);
    }
  });

  it('hides malformed entries without deleting them, and indexes the rest by file position', () => {
    const good = (withSnapshots(1)!.snapshots as Record<string, unknown>[])[0]!;
    const fields = { snapshots: [null, { name: 7 }, { ...good, note: 'kept', createdAt: 5 }] };
    expect(listSnapshots(fields)).toEqual([{ index: 2, name: 's0', createdAt: '' }]);
    const renamed = ok(renameSnapshot(fields, 2, 'R')).fields!.snapshots as unknown[];
    expect(renamed.slice(0, 2)).toEqual([null, { name: 7 }]);
    expect(renamed[2]).toMatchObject({ name: 'R', note: 'kept' });
    expect(renameSnapshot(fields, 0, 'x').ok).toBe(false);
  });

  it('refuses to save over a `snapshots` value that is not a list', () => {
    expect(listSnapshots({ snapshots: 'x' })).toEqual([]);
    expect(addSnapshot({ snapshots: 'x' }, 'A', editedGraph(0), AT).ok).toBe(false);
  });

  it('reports a graph this build cannot read instead of throwing', () => {
    const graph = { nodes: [{ id: 'a', type: 'from-the-future' }], edges: [] };
    const r = snapshotGraphAt({ snapshots: [{ name: 'F', createdAt: AT, graph }] }, 0);
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('from-the-future') });
  });
});

describe('snapshots in the look file', () => {
  const plain = JSON.parse(serializeGraphDoc(editedGraph(0.5), null, AT)) as Record<string, unknown>;
  const textWith = JSON.stringify({ ...plain, ...withSnapshots(2) });

  it('survive a load and save as an unknown wrapper key (what a build without them does)', () => {
    const parsed = parseGraphDoc(textWith);
    const saved = JSON.parse(serializeGraphDoc(parsed.graph, null, AT, parsed.unknown)) as Record<string, unknown>;
    expect(saved.snapshots).toEqual(withSnapshots(2)!.snapshots);
    expect(saved.schemaVersion).toBe(4);
  });

  it('do not change the current graph, the look hash or the diff', async () => {
    const a = parseGraphDoc(JSON.stringify(plain));
    const b = parseGraphDoc(textWith);
    expect(b.graph).toEqual(a.graph);
    expect(await lookHash(b.graph)).toBe(await lookHash(a.graph));
    expect(diffLook(a, b)).toEqual([]);
  });

  it('are not in a preset or shared look, not even when the embedded look has them', () => {
    const text = serializePreset('P', parseGraphDoc(textWith).graph, AT, undefined, ['basic-tone']);
    expect(text).not.toContain('snapshots');
    const wrapper = JSON.parse(text) as Record<string, unknown>;
    const parsed = parsePresetFile(JSON.stringify({ ...wrapper, look: JSON.parse(textWith) }));
    expect(serializePreset('P', parsed.look, AT, parsed.unknown, parsed.includes)).not.toContain('snapshots');
  });
});
