/** A batch whose destination cannot be written does not start (review finding 9). Stubs: batchExport.testStubs.ts. */
import { describe, it, expect, beforeEach } from 'vitest';
import { api, st, resetStore, resetBatchTestState } from './batchExport.testStubs';

beforeEach(resetBatchTestState);

describe('destination check (finding 9)', () => {
  it('does not start when the destination folder is not writable, and renders nothing', async () => {
    const asked: string[][] = [];
    api.exportCheckWritable = (dirs: string[]) => {
      asked.push(dirs);
      return Promise.resolve(dirs.map((dir) => ({ dir, error: 'EACCES: permission denied' })));
    };
    let opened = 0;
    api.readFile = () => {
      opened++;
      return Promise.reject(new Error('stub'));
    };
    const r = await st().startBatchExport({ output: { kind: 'first' }, outDir: '/readonly' });
    expect(r.started).toBe(false);
    expect(!r.started && r.precondition.kind).toBe('destination-unwritable');
    expect(!r.started && r.precondition.kind === 'destination-unwritable' && r.precondition.reason.includes('/readonly')).toBe(true);
    expect(asked).toEqual([['/readonly']]);
    expect(opened).toBe(0);
    expect(st().batchExport).toBe(null);
  });

  it("checks each photo's own folder once when there is no destination folder", async () => {
    resetStore({ filmstripSelection: ['/fake/b.jpg', '/other/c.jpg'] });
    const asked: string[][] = [];
    api.exportCheckWritable = (dirs: string[]) => {
      asked.push(dirs);
      return Promise.resolve(dirs.map((dir) => ({ dir, error: dir === '/other' ? 'EROFS: read-only file system' : null })));
    };
    const r = await st().startBatchExport({ output: { kind: 'first' }, outDir: null });
    expect(asked).toEqual([['/fake', '/other']]);
    expect(r.started).toBe(false);
    expect(!r.started && r.precondition.kind === 'destination-unwritable' && r.precondition.reason.includes('/other')).toBe(true);
  });

  it('starts when every destination is writable', async () => {
    const r = await st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    expect(r.started).toBe(true);
  });
});
