/**
 * Shared preload stub for the store-level batch export tests
 * (appStore.batchExport.*.test.ts) — no decoded image, no GPU. Every
 * preload call not overridden in `api` rejects, so a photo open fails fast
 * at its first IPC call and a batch runs to completion with every photo
 * `failed`: enough to watch what happens around the loop. One test file per
 * concern, so a lock a test leaves held never leaks into another file.
 */
import { useAppStore } from './appStore';
import { defaultGraphDoc } from '../engine/graph/graphDoc';
import { emptyUndoStackState } from './undoStack';
import { DEFAULT_SETTINGS } from '../../../shared/ipc';

const testFlags = { isTest: false, lensProfileAutoDefault: false, baseCurveDefault: false, forceDefaults: false };
/** Overridable preload stubs, cleared by resetBatchTestState. */
export const api: Record<string, unknown> = {};
(globalThis as unknown as { window: unknown }).window = {
  silverbox: new Proxy({ testFlags, reportUnsavedWork: () => {} } as Record<string, unknown>, {
    get: (target, key) => {
      if (key in api) return api[key as string];
      if (key in target) return target[key as string];
      return () => Promise.reject(new Error(`stub: ${String(key)}`));
    },
  }),
};

type Store = ReturnType<typeof useAppStore.getState>;
export const st = (): Store => useAppStore.getState();
export const tick = () => new Promise((r) => setTimeout(r, 0));

export function resetStore(over: Partial<Store> = {}): void {
  useAppStore.setState({
    imageStatus: 'ready',
    fileName: 'a.jpg',
    imagePath: '/fake/a.jpg',
    currentLookPath: '/fake/project/looks/a.jpg.json',
    sidecarUnreadable: false,
    project: null,
    filmstripSelection: ['/fake/b.jpg'],
    graph: defaultGraphDoc(),
    undoStack: emptyUndoStackState(),
    graphDirty: false,
    exportStatus: 'idle',
    batchExport: null,
    settings: { ...DEFAULT_SETTINGS, autosaveSidecar: false },
    renderer: {} as Store['renderer'],
    ...over,
  });
}

/** Clear every stub and put the store back to "one clean photo open, one more selected". */
export function resetBatchTestState(): void {
  for (const k of Object.keys(api)) delete api[k];
  // Destination check (finding 9): writable unless a test says otherwise.
  api.exportCheckWritable = (dirs: string[]) => Promise.resolve(dirs.map((dir) => ({ dir, error: null })));
  resetStore();
}
