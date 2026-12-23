/**
 * Nothing changes unchecked between the last precondition check and the
 * lock: the destination check is an await, so the store is evaluated again
 * after it (review of FX1, defect A). Stubs: batchExport.testStubs.ts.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from './appStore';
import { DEFAULT_SETTINGS } from '../../../shared/ipc';
import { api, st, tick, resetStore, resetBatchTestState } from './batchExport.testStubs';

beforeEach(resetBatchTestState);

/** Hold every destination check until the test releases it. */
function holdChecks(unwritable: (dir: string) => string | null = () => null) {
  const calls: { dirs: string[]; release: () => void }[] = [];
  api.exportCheckWritable = (dirs: string[]) =>
    new Promise((resolve) => {
      calls.push({ dirs, release: () => resolve(dirs.map((dir) => ({ dir, error: unwritable(dir) }))) });
    });
  return calls;
}

async function batchFinished(): Promise<void> {
  for (let i = 0; i < 200 && st().batchExport?.running !== false; i++) await tick();
}

describe('the precondition is evaluated again after the destination check', () => {
  it('autosave off: an edit made during the check is not lost — the batch asks to save first', async () => {
    const calls = holdChecks();
    const started = st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    await tick();
    expect(calls.length).toBe(1);
    st().updateNodeParam('dev', 'basic.ev', 0.9);
    const edited = st().graph;
    calls[0]!.release();
    const r = await started;
    expect(r.started).toBe(false);
    expect(!r.started && r.precondition.kind).toBe('needs-save-confirmation');
    expect(st().graph).toBe(edited);
    expect(st().graphDirty).toBe(true);
    expect(st().batchExport).toBe(null);
  });

  it('autosave on: an edit made during the check is saved before the batch starts', async () => {
    resetStore({ settings: { ...DEFAULT_SETTINGS, autosaveSidecar: true } });
    const writes: string[] = [];
    api.writeSidecar = (_path: string, content: string) => {
      writes.push(content);
      return Promise.resolve();
    };
    const calls = holdChecks();
    const started = st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    await tick();
    st().updateNodeParam('dev', 'basic.ev', 0.9);
    calls[0]!.release();
    const r = await started;
    expect(r.started).toBe(true);
    expect(writes.length).toBeGreaterThan(0);
    expect(JSON.parse(writes[0]!).graph.nodes.find((n: { id: string }) => n.id === 'dev').develop.basic.ev).toBe(0.9);
    await batchFinished();
  });

  it('two starts during one check: exactly one batch starts', async () => {
    const calls = holdChecks();
    const a = st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    const b = st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    await tick();
    expect(calls.length).toBe(2);
    calls[0]!.release();
    calls[1]!.release();
    const results = await Promise.all([a, b]);
    expect(results.filter((r) => r.started).length).toBe(1);
    const refused = results.find((r) => !r.started);
    expect(refused && !refused.started && refused.precondition.kind).toBe('blocked');
    await batchFinished();
  });

  it('a selection change to another folder during the check checks that folder before starting', async () => {
    const calls = holdChecks((dir) => (dir === '/other' ? 'EROFS: read-only file system' : null));
    const started = st().startBatchExport({ output: { kind: 'first' }, outDir: null });
    await tick();
    expect(calls.map((c) => c.dirs)).toEqual([['/fake']]);
    useAppStore.setState({ filmstripSelection: ['/fake/b.jpg', '/other/c.jpg'] });
    calls[0]!.release();
    for (let i = 0; i < 5 && calls.length < 2; i++) await tick();
    expect(calls.map((c) => c.dirs)).toEqual([['/fake'], ['/fake', '/other']]);
    calls[1]!.release();
    const r = await started;
    expect(r.started).toBe(false);
    expect(!r.started && r.precondition.kind).toBe('destination-unwritable');
    expect(st().batchExport).toBe(null);
  });

  it('a selection change within the checked folders starts with the new selection', async () => {
    const calls = holdChecks();
    const started = st().startBatchExport({ output: { kind: 'first' }, outDir: null });
    await tick();
    useAppStore.setState({ filmstripSelection: ['/fake/b.jpg', '/fake/c.jpg'] });
    calls[0]!.release();
    const r = await started;
    expect(r.started).toBe(true);
    expect(calls.length).toBe(1);
    expect(st().batchExport?.total).toBe(3);
    await batchFinished();
  });
});
