/**
 * History jump (docs/spec/features-next-3.md W3): jumpToHistory lands where
 * the same number of undo() / redo() calls would, in one state update and one
 * autosave. Cross-photo jumps and rendered pixels are in scripts/verify-history.mjs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from './appStore';
import { emptyUndoStackState } from './undoStack';
import { defaultGraphDoc, DEVELOP_KIND } from '../engine/graph/graphDoc';
import type { PreparedImage } from '../engine/decoder/decodeWorker';

const files = new Map<string, string>();
/** Every look file write, in order. */
const writes: string[] = [];

(globalThis as unknown as { window: unknown }).window = {
  silverbox: new Proxy(
    {
      testFlags: { isTest: false, lensProfileAutoDefault: false, baseCurveDefault: false, forceDefaults: false },
      readSidecar: async (p: string) => files.get(p) ?? null,
      writeSidecar: async (p: string, content: string) => {
        files.set(p, content);
        writes.push(content);
      },
      projectPhotosStatus: async () => [],
      readFile: async () => {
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
const look = () => ({ graph: st().graph, rating: st().sidecarRating, flag: st().sidecarFlag });
const seqAt = (i: number) => [...st().undoStack.undo, ...st().undoStack.redo][i]!.seq;

beforeEach(() => {
  files.clear();
  writes.length = 0;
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
    sidecarRating: 0,
    sidecarFlag: null,
    historyJumping: false,
    selectedNodeId: null,
    activeOutputId: null,
  });
});

/** ev 1, ev 2 (coalesced drag), rating 3, snapshot-free toggle: four kinds of step. */
async function makeHistory(): Promise<void> {
  st().updateNodeParam('dev', 'basic.ev', 1);
  st().updateNodeParam('dev', 'basic.contrast', 10);
  st().updateNodeParam('dev', 'basic.contrast', 20);
  await st().setRating(3);
  st().updateNodeParam('dev', 'basic.ev', 2);
}

/** Store updates that replaced the graph, the rating or the flag while `run` ran. */
async function documentUpdates(run: () => Promise<void>): Promise<number> {
  let count = 0;
  const off = useAppStore.subscribe((s, p) => {
    if (s.graph !== p.graph || s.sidecarRating !== p.sidecarRating || s.sidecarFlag !== p.sidecarFlag) count++;
  });
  await run();
  off();
  return count;
}

describe('appStore history jump', () => {
  it('lands where the same number of undos would, keeps the stack, and can return', async () => {
    await makeHistory();
    const newest = look();
    const depth = st().undoStack.undo.length;
    expect(depth).toBe(4); // the contrast drag is one entry

    await st().undo();
    await st().undo();
    await st().undo();
    const byUndo = look();
    const stackByUndo = st().undoStack;
    await st().redo();
    await st().redo();
    await st().redo();

    await st().jumpToHistory(seqAt(0));
    expect(look()).toEqual(byUndo);
    expect(st().undoStack).toEqual(stackByUndo);
    await st().jumpToHistory(seqAt(3));
    expect(look()).toEqual(newest);
    expect(st().undoStack.undo).toHaveLength(depth);
    expect(st().undoStack.redo).toHaveLength(0);
  });

  it('jumps to before the first entry with null', async () => {
    await makeHistory();
    await st().jumpToHistory(null);
    expect(ev()).toBe(0);
    expect(st().sidecarRating).toBe(0);
    expect(st().undoStack.undo).toHaveLength(0);
    expect(st().undoStack.redo).toHaveLength(4);
  });

  it('is one document update however many steps it takes, in both directions', async () => {
    await makeHistory();
    expect(await documentUpdates(() => st().jumpToHistory(null))).toBe(1);
    expect(await documentUpdates(() => st().jumpToHistory(seqAt(3)))).toBe(1);
  });

  it('does nothing for the current position or an unknown entry', async () => {
    await makeHistory();
    const before = st().undoStack;
    await st().jumpToHistory(seqAt(3));
    await st().jumpToHistory(-1);
    expect(st().undoStack).toBe(before);
    expect(st().historyJumping).toBe(false);
  });

  it('ignores undo and redo pressed while a jump is running', async () => {
    await makeHistory();
    useAppStore.setState({ historyJumping: true });
    await st().undo();
    expect(st().undoStack.undo).toHaveLength(4);
    useAppStore.setState({ historyJumping: false });
  });
});

describe('appStore history jump autosave', () => {
  afterEach(() => vi.useRealTimers());

  it('saves the final state once', async () => {
    useAppStore.setState({ settings: { ...st().settings, autosaveSidecar: true } });
    await makeHistory();
    vi.useFakeTimers();
    await st().saveGraph();
    writes.length = 0;
    await st().jumpToHistory(seqAt(0));
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0]!).rating ?? 0).toBe(0);
  });
});
