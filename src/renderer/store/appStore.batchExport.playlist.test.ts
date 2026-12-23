/** A playlist refresh that lands while a batch runs is not undone by the restore (A10). Stubs: batchExport.testStubs.ts. */
import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from './appStore';
import { api, resetBatchTestState, resetStore, st, tick } from './batchExport.testStubs';

beforeEach(resetBatchTestState);

const entry = (name: string) => ({ path: `/fake/${name}.jpg`, name: `${name}.jpg` }) as unknown as ReturnType<typeof st>['folderEntries'][number];

describe('folderEntries across a batch', () => {
  // Opening a photo that is new to the playlist refreshes the list in the background.
  it.each(['while the batch runs', 'after it'])('keeps the photo a slow refresh adds %s', async (when) => {
    resetStore({
      project: { dir: '/fake/project', name: 'p', photos: [], unknown: null },
      folderDir: '/fake/project',
      folderEntries: [entry('b')],
    });
    let answer = (_entries: unknown) => {};
    api.projectPhotosStatus = () => new Promise((r) => (answer = r));
    const undoBefore = st().undoStack;
    const refresh = st().refreshPlaylistStatus();
    const reply = () => answer([entry('b'), entry('a')]);
    const unsub = useAppStore.subscribe((s) => {
      if (when === 'while the batch runs' && s.batchExport?.running) reply();
    });
    const result = await st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    unsub();
    expect(result.started).toBe(true);
    if (when === 'after it') reply();
    await refresh;
    await tick();
    expect(st().folderEntries.map((e) => e.path)).toEqual(['/fake/b.jpg', '/fake/a.jpg']);
    expect(st().filmstripSelection).toEqual(['/fake/b.jpg']);
    expect(st().undoStack).toBe(undoBefore);
  });
});
