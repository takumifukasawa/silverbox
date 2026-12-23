/** The save before a batch starts must not swallow an edit made while it writes (review finding 5). Stubs: batchExport.testStubs.ts. */
import { describe, it, expect, beforeEach } from 'vitest';
import { api, st, tick, resetStore, resetBatchTestState } from './batchExport.testStubs';

beforeEach(resetBatchTestState);

describe('the save before the start (finding 5)', () => {
  it('does not start when the photo is edited while it is being saved, and the edit stays unsaved', async () => {
    resetStore({ graphDirty: true });
    let release!: () => void;
    const writes: string[] = [];
    api.writeSidecar = (_path: string, content: string) =>
      new Promise<void>((resolve) => {
        writes.push(content);
        release = resolve;
      });
    const started = st().startBatchExport({ output: { kind: 'first' }, outDir: '/out', saveFirst: true });
    await tick();
    expect(writes.length).toBe(1); // the save is in flight
    st().updateNodeParam('dev', 'basic.ev', 0.9); // an edit lands during the write
    const edited = st().graph;
    release();
    const r = await started;
    expect(r.started).toBe(false);
    expect(!r.started && r.precondition.kind).toBe('cannot-save');
    expect(!r.started && r.precondition.kind === 'cannot-save' && /try again/i.test(r.precondition.reason)).toBe(true);
    expect(st().graph).toBe(edited);
    expect(st().graphDirty).toBe(true);
  });

  it('an ordinary save still marks the doc clean', async () => {
    resetStore({ graphDirty: true });
    api.writeSidecar = () => Promise.resolve();
    await st().saveGraph();
    expect(st().graphDirty).toBe(false);
  });
});
