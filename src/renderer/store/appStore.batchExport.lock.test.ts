/** The batch lock is released whatever throws after it is taken (review finding 7). Stubs: batchExport.testStubs.ts. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { useAppStore } from './appStore';
import { st, resetBatchTestState } from './batchExport.testStubs';

beforeEach(resetBatchTestState);

describe('the lock (finding 7)', () => {
  let unsub: (() => void) | null = null;
  afterEach(() => {
    unsub?.();
    unsub = null;
  });

  it('is released even when setting the running state throws', async () => {
    let thrown = false;
    unsub = useAppStore.subscribe((s) => {
      if (s.batchExport?.running && !thrown) {
        thrown = true;
        throw new Error('listener failure');
      }
    });
    await st()
      .startBatchExport({ output: { kind: 'first' }, outDir: '/out' })
      .catch(() => {});
    expect(thrown).toBe(true);
    unsub();
    unsub = null;
    // Not frozen any more: a new batch is not refused as "already running"
    // and an ordinary edit lands.
    const pre = st().batchExportPrecondition();
    expect(pre.kind === 'blocked' && /already running/.test(pre.reason)).toBe(false);
    const before = st().graph;
    st().updateNodeParam('dev', 'basic.ev', 0.7);
    expect(st().graph).not.toBe(before);
  });
});
