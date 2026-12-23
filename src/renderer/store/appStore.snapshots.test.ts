/**
 * Snapshot actions of the store (docs/spec/features-next-3.md W2a): save,
 * apply (one undo step), rename, delete; the refusals; and that a save to
 * disk — the photo's own, or a batch writer's rewrite of a closed photo —
 * keeps the list. Rendered pixels and the linked-look flow are in
 * scripts/verify-snapshots.mjs.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from './appStore';
import { emptyUndoStackState } from './undoStack';
import { defaultGraphDoc, DEVELOP_KIND, parseGraphDoc, serializeGraphDoc } from '../engine/graph/graphDoc';
import { listSnapshots, MAX_SNAPSHOTS } from '../engine/graph/snapshots';
import { MASK_KIND } from '../engine/graph/maskNode';
import type { PreparedImage } from '../engine/decoder/decodeWorker';

const files = new Map<string, string>();
/** DCP files a profile refresh asked for. */
const profileReads: string[] = [];
/** Runs inside writeSidecar, before it resolves — for edits made while a save is in flight. */
let duringWrite: (() => void) | null = null;

(globalThis as unknown as { window: unknown }).window = {
  silverbox: new Proxy(
    {
      testFlags: { isTest: false, lensProfileAutoDefault: false, baseCurveDefault: false, forceDefaults: false },
      readSidecar: async (p: string) => files.get(p) ?? null,
      writeSidecar: async (p: string, content: string) => {
        files.set(p, content);
        duringWrite?.();
      },
      projectPhotosStatus: async () => [],
      readFile: async (p: string) => {
        profileReads.push(p);
        throw new Error('no such file');
      },
    } as Record<string, unknown>,
    { get: (t, k: string) => (k in t ? t[k] : async () => undefined) }
  ),
};

// a profile refresh mirrors its lattice into the render worker
(globalThis as unknown as { Worker: unknown }).Worker = class {
  postMessage(): void {}
};

const fakeImage: PreparedImage = { data: new Float32Array(4), width: 1, height: 1, fullWidth: 1, fullHeight: 1, flip: 0, decodeMs: 0 };
const LOOK = '/p/looks/a.jpg.json';
const st = () => useAppStore.getState();
const ev = () => st().graph.nodes.find((n) => n.kind === DEVELOP_KIND)?.develop?.basic.ev;
const names = () => listSnapshots(st().sidecarUnknownFields).map((s) => s.name);
const disk = () => JSON.parse(files.get(LOOK)!) as { snapshots?: { name: string }[] };

beforeEach(() => {
  files.clear();
  duringWrite = null;
  profileReads.length = 0;
  useAppStore.setState({
    imageStatus: 'ready',
    image: fakeImage,
    fileName: 'a.jpg',
    imagePath: '/photos/a.jpg',
    project: null,
    currentLookPath: LOOK,
    graph: defaultGraphDoc(),
    graphDirty: false,
    undoStack: emptyUndoStackState(),
    sidecarUnknownFields: null,
    sidecarUnreadable: false,
    selectedNodeId: null,
    activeOutputId: null,
  });
});

describe('appStore snapshots', () => {
  it('save marks the document dirty without an undo entry or a graph change', () => {
    const { graph } = st();
    expect(st().saveSnapshot('First')).toEqual({ ok: true });
    expect(names()).toEqual(['First']);
    expect(st().graphDirty).toBe(true);
    expect(st().graph).toBe(graph);
    expect(st().undoStack.undo).toHaveLength(0);
  });

  it('apply is one undo step, and never coalesces with the drag before or after it', async () => {
    st().updateNodeParam('dev', 'basic.ev', 1);
    st().saveSnapshot('ev 1');
    st().updateNodeParam('dev', 'basic.ev', 2);
    const depth = st().undoStack.undo.length;
    expect(st().applySnapshot(0)).toEqual({ ok: true });
    expect(ev()).toBe(1);
    expect(st().undoStack.undo).toHaveLength(depth + 1);
    expect(st().undoStack.undo.at(-1)!.label).toBe('Apply snapshot "ev 1"');
    st().updateNodeParam('dev', 'basic.ev', 3);
    expect(st().undoStack.undo).toHaveLength(depth + 2);
    await st().undo();
    expect(ev()).toBe(1);
    await st().undo();
    expect(ev()).toBe(2);
    await st().redo();
    expect(ev()).toBe(1);
    expect(names()).toEqual(['ev 1']); // the list is not part of the timeline
  });

  it('editing after an apply leaves the snapshot as it was saved', () => {
    st().updateNodeParam('dev', 'basic.ev', 1);
    st().saveSnapshot('ev 1');
    st().applySnapshot(0);
    st().updateNodeParam('dev', 'basic.ev', 4);
    st().applySnapshot(0);
    expect(ev()).toBe(1);
  });

  it('apply drops UI state that points at nodes the snapshot does not have', () => {
    st().saveSnapshot('plain');
    st().addOpNode(MASK_KIND);
    st().selectNode(st().graph.nodes.find((n) => n.kind === MASK_KIND)!.id);
    st().applySnapshot(0);
    expect(st().graph.nodes.map((n) => n.id)).toEqual(['in', 'dev', 'out']);
    expect(st().selectedNodeId).toBeNull();
  });

  it('loads the camera profile a restored graph names, on apply and on its undo', async () => {
    const withDcp = (dcpPath: string) => {
      const g = structuredClone(defaultGraphDoc());
      Object.assign(g.nodes.find((n) => n.kind === DEVELOP_KIND)!.develop!.profile, { source: 'dcp', dcpPath });
      return g;
    };
    st().saveSnapshot('builtin');
    useAppStore.setState({ graph: withDcp('/a.dcp') });
    st().saveSnapshot('a');
    useAppStore.setState({ graph: withDcp('/b.dcp') });
    st().applySnapshot(1);
    expect(profileReads).toEqual(['/a.dcp']);
    await st().undo();
    expect(profileReads).toEqual(['/a.dcp', '/b.dcp']);
    st().applySnapshot(0);
    expect(profileReads).toHaveLength(2); // the built-in profile needs no file
  });

  it('renames and deletes; refusals change nothing', () => {
    st().saveSnapshot('A');
    st().saveSnapshot('B');
    expect(st().renameSnapshot(1, 'B2')).toEqual({ ok: true });
    expect(st().deleteSnapshot(0)).toEqual({ ok: true });
    expect(names()).toEqual(['B2']);
    useAppStore.setState({ graphDirty: false });
    const fields = st().sidecarUnknownFields;
    for (const r of [st().renameSnapshot(5, 'x'), st().deleteSnapshot(5), st().applySnapshot(5), st().saveSnapshot(' ')]) {
      expect(r.ok).toBe(false);
    }
    expect(st().sidecarUnknownFields).toBe(fields);
    expect(st().graphDirty).toBe(false);
  });

  it(`refuses the one past ${MAX_SNAPSHOTS}`, () => {
    for (let i = 0; i < MAX_SNAPSHOTS; i++) expect(st().saveSnapshot(`s${i}`).ok).toBe(true);
    expect(st().saveSnapshot('over').ok).toBe(false);
    expect(names()).toHaveLength(MAX_SNAPSHOTS);
    expect(names()).not.toContain('over');
  });

  it('refuses to save when the look file could not be written later, or no photo is open', () => {
    useAppStore.setState({ sidecarUnreadable: true });
    expect(st().saveSnapshot('A').ok).toBe(false);
    useAppStore.setState({ sidecarUnreadable: false, imageStatus: 'idle' });
    expect(st().saveSnapshot('A').ok).toBe(false);
    expect(names()).toEqual([]);
  });

  it('a snapshot the file cannot give back is refused and the open graph stays', () => {
    useAppStore.setState({
      sidecarUnknownFields: { snapshots: [{ name: 'F', createdAt: '', graph: { nodes: [{ id: 'a', type: 'nope' }], edges: [] } }] },
    });
    const { graph } = st();
    expect(st().applySnapshot(0).ok).toBe(false);
    expect(st().graph).toBe(graph);
    expect(st().undoStack.undo).toHaveLength(0);
  });

  it('are written by saveGraph and stay dirty when saved while a write is in flight', async () => {
    st().saveSnapshot('A');
    duringWrite = () => {
      duringWrite = null;
      st().saveSnapshot('B');
    };
    await st().saveGraph();
    expect(disk().snapshots?.map((s) => s.name)).toEqual(['A']);
    expect(st().graphDirty).toBe(true); // B is not in the file yet
    await st().saveGraph();
    expect(disk().snapshots?.map((s) => s.name)).toEqual(['A', 'B']);
    expect(st().graphDirty).toBe(false);
  });

  it('a rating written to a closed photo keeps its snapshots', async () => {
    st().saveSnapshot('A');
    const other = '/p/looks/b.jpg.json';
    files.set(other, serializeGraphDoc(defaultGraphDoc(), null, null, st().sidecarUnknownFields!));
    useAppStore.setState({
      project: { dir: '/p', name: 'p', photos: [{ path: '/photos/b.jpg', look: 'b.jpg.json' }], unknown: null },
    } as never);
    await st().setRating(3, other);
    const parsed = parseGraphDoc(files.get(other)!);
    expect(parsed.rating).toBe(3);
    expect(listSnapshots(parsed.unknown).map((s) => s.name)).toEqual(['A']);
  });
});
