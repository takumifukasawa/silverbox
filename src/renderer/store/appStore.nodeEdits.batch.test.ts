/**
 * Batch-export freeze (docs/spec/features-next.md A11) for the node
 * editor's multi-node actions: while a batch runs, moveNodes /
 * removeNodesAndEdges / toggleNodesDisabled / addNodeFromPort /
 * insertReroute change nothing, record no undo entry and report failure
 * (not success). Its own
 * file because the batch started here never finishes: every preload call is
 * stubbed to a promise that never settles, so the batch sits on its first
 * photo's open with the lock held for the rest of this module.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { useAppStore } from './appStore';
import { defaultGraphDoc } from '../engine/graph/graphDoc';
import { emptyUndoStackState } from './undoStack';

const testFlags = { isTest: false, lensProfileAutoDefault: false, baseCurveDefault: false, forceDefaults: false };
const never = () => new Promise<never>(() => {});
(globalThis as unknown as { window: unknown }).window = {
  silverbox: new Proxy(
    {
      testFlags,
      // the destination check before the start passes; everything after it parks
      exportCheckWritable: (dirs: string[]) => Promise.resolve(dirs.map((dir) => ({ dir, error: null }))),
    } as Record<string, unknown>,
    {
      get: (target, key) => (key in target ? target[key as string] : never),
    }
  ),
};

describe('node edits during a batch export', () => {
  beforeAll(async () => {
    useAppStore.setState({
      imageStatus: 'ready',
      fileName: 'a.jpg',
      imagePath: '/fake/a.jpg',
      filmstripSelection: ['/fake/a.jpg', '/fake/b.jpg'],
      graph: defaultGraphDoc(),
      undoStack: emptyUndoStackState(),
      graphDirty: false,
      renderer: {} as ReturnType<typeof useAppStore.getState>['renderer'],
    });
    void st().startBatchExport({ output: { kind: 'first' }, outDir: null });
    await new Promise((r) => setTimeout(r, 0)); // past the destination check
    expect(st().batchExport?.running).toBe(true);
  });

  const st = () => useAppStore.getState();

  it('every multi-node action is refused and changes nothing', () => {
    const graph = st().graph;
    const undoStack = st().undoStack;
    expect(st().moveNodes({ dev: { x: 1, y: 1 } })).toBe(false);
    expect(st().removeNodesAndEdges(['dev'], ['e0'])).toBeNull();
    expect(st().toggleNodesDisabled(['dev'])).toBe(false);
    expect(st().addNodeFromPort('exposure', { nodeId: 'dev', side: 'source' }, { x: 0, y: 0 })).toBeNull();
    expect(st().insertReroute('e0', { x: 0, y: 0 })).toBeNull();
    expect(st().graph).toBe(graph);
    expect(st().undoStack).toBe(undoStack);
    expect(st().graphDirty).toBe(false);
  });
});
