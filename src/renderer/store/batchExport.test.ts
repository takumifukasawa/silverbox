import { describe, it, expect } from 'vitest';
import {
  batchDestinationDirs,
  batchExportPhotoPaths,
  resolveDestinationCheck,
  isBlockedBatchUpdate,
  resolveBatchPrecondition,
  resolveBatchTargets,
  summarizeBatchResults,
  type BatchPreconditionInput,
} from './batchExport';

describe('batchExportPhotoPaths', () => {
  it('puts the open photo first and drops duplicates', () => {
    expect(batchExportPhotoPaths('/a.ARW', ['/b.ARW', '/a.ARW', '/c.JPG', '/b.ARW'])).toEqual(['/a.ARW', '/b.ARW', '/c.JPG']);
  });
  it('works without an open photo', () => {
    expect(batchExportPhotoPaths(null, ['/b.ARW', '/c.JPG'])).toEqual(['/b.ARW', '/c.JPG']);
  });
});

describe('resolveBatchPrecondition', () => {
  const base: BatchPreconditionInput = {
    photoCount: 3,
    running: false,
    imageLoading: false,
    exportBusy: false,
    hasRenderer: true,
    graphDirty: false,
    autosave: false,
    saveBlockedReason: null,
  };
  it('is ready with a clean doc', () => {
    expect(resolveBatchPrecondition(base)).toEqual({ kind: 'ready' });
  });
  it('asks to save first when autosave is off and the doc is dirty', () => {
    expect(resolveBatchPrecondition({ ...base, graphDirty: true })).toEqual({ kind: 'needs-save-confirmation' });
  });
  it('waits for the save when autosave is on', () => {
    expect(resolveBatchPrecondition({ ...base, graphDirty: true, autosave: true })).toEqual({ kind: 'will-autosave' });
  });
  it('cannot start when the dirty doc cannot be saved, whatever autosave says', () => {
    for (const autosave of [true, false]) {
      expect(resolveBatchPrecondition({ ...base, graphDirty: true, autosave, saveBlockedReason: 'unreadable' })).toEqual({
        kind: 'cannot-save',
        reason: 'unreadable',
      });
    }
  });
  it('ignores a save block when there is nothing to save', () => {
    expect(resolveBatchPrecondition({ ...base, saveBlockedReason: 'unreadable' })).toEqual({ kind: 'ready' });
  });
  it('is blocked with a reason for fewer than 2 photos, a running batch, a loading photo, a busy export, no renderer', () => {
    for (const patch of [
      { photoCount: 1 },
      { running: true },
      { imageLoading: true },
      { exportBusy: true },
      { hasRenderer: false },
    ] satisfies Partial<BatchPreconditionInput>[]) {
      const r = resolveBatchPrecondition({ ...base, ...patch });
      expect(r.kind).toBe('blocked');
      expect(r.kind === 'blocked' && r.reason.length > 0).toBe(true);
    }
  });
});

describe('resolveBatchTargets', () => {
  const outs = [
    { id: 'out', name: 'main' },
    { id: 'out2', name: 'web' },
  ];
  it('first: the doc first output, no name suffix', () => {
    expect(resolveBatchTargets(outs, { kind: 'first' })).toEqual({ targets: [{ id: 'out', suffix: null }] });
  });
  it('all: every output, suffixed with its name when there are 2 or more', () => {
    expect(resolveBatchTargets(outs, { kind: 'all' })).toEqual({
      targets: [
        { id: 'out', suffix: 'main' },
        { id: 'out2', suffix: 'web' },
      ],
    });
    expect(resolveBatchTargets(outs.slice(0, 1), { kind: 'all' })).toEqual({ targets: [{ id: 'out', suffix: null }] });
  });
  it('name: only the outputs carrying that name; a missing name is an error, never a fallback', () => {
    expect(resolveBatchTargets(outs, { kind: 'name', name: 'web' })).toEqual({ targets: [{ id: 'out2', suffix: null }] });
    const missing = resolveBatchTargets(outs, { kind: 'name', name: 'print' });
    expect('error' in missing && missing.error).toContain('"print"');
  });
  it('a doc without outputs is an error', () => {
    expect('error' in resolveBatchTargets([], { kind: 'first' })).toBe(true);
  });
});

describe('summarizeBatchResults', () => {
  it('counts each status and carries cancel and restore state', () => {
    const s = summarizeBatchResults(
      [
        { input: '/a', status: 'ok', outputs: ['/o/a.jpg'], warnings: [], error: null },
        { input: '/b', status: 'warning', outputs: ['/o/b.jpg'], warnings: ['w'], error: null },
        { input: '/c', status: 'failed', outputs: [], warnings: [], error: 'boom' },
        { input: '/d', status: 'skipped', outputs: [], warnings: [], error: null },
      ],
      true,
      null
    );
    expect(s).toMatchObject({ total: 4, succeeded: 1, warned: 1, failed: 1, skipped: 1, cancelled: true, restoreError: null });
  });
});

describe('isBlockedBatchUpdate', () => {
  const graph = { nodes: [] };
  const undoStack = { entries: [] };
  const prev = { graph, undoStack };
  it('blocks a graph edit (new graph marked dirty)', () => {
    expect(isBlockedBatchUpdate(prev, { graph: { nodes: [] }, graphDirty: true })).toBe(true);
  });
  it('blocks a dirty mark without a graph change (rating, flag)', () => {
    expect(isBlockedBatchUpdate(prev, { graphDirty: true })).toBe(true);
  });
  it('blocks anything that touches the undo stack', () => {
    expect(isBlockedBatchUpdate(prev, { undoStack: { entries: [1] } })).toBe(true);
  });
  it('blocks a graph replacement that does not say it is clean', () => {
    expect(isBlockedBatchUpdate(prev, { graph: { nodes: [] } })).toBe(true);
  });
  it('lets an open through (new graph, explicitly clean) and plain UI state', () => {
    expect(isBlockedBatchUpdate(prev, { graph: { nodes: [] }, graphDirty: false })).toBe(false);
    expect(isBlockedBatchUpdate(prev, { graph, undoStack })).toBe(false);
    expect(isBlockedBatchUpdate(prev, { selectedNodeId: 'x' } as object)).toBe(false);
    expect(isBlockedBatchUpdate(prev, { graphDirty: false })).toBe(false);
  });
});

describe('batchDestinationDirs', () => {
  it('is the chosen folder alone', () => {
    expect(batchDestinationDirs(['/a/1.jpg', '/b/2.jpg'], '/out')).toEqual(['/out']);
  });
  it("is each photo's own folder once without one", () => {
    expect(batchDestinationDirs(['/a/1.jpg', '/b/2.jpg', '/a/3.jpg', '/4.jpg'], null)).toEqual(['/a', '/b', '/']);
  });
});

describe('resolveDestinationCheck', () => {
  it('is null when every folder is writable', () => {
    expect(resolveDestinationCheck([{ dir: '/out', error: null }], '/out')).toBe(null);
  });
  it('names the folder and the error', () => {
    const r = resolveDestinationCheck([{ dir: '/out', error: 'EACCES: permission denied' }], '/out');
    expect(r?.kind).toBe('destination-unwritable');
    expect(r?.reason).toContain('/out');
    expect(r?.reason).toContain('EACCES');
    expect(r?.dirs).toEqual([{ dir: '/out', error: 'EACCES: permission denied' }]);
  });
  it('a missing chosen folder stops the run; a missing photo folder does not (that photo fails alone)', () => {
    expect(resolveDestinationCheck([{ dir: '/out', error: 'ENOENT: no such file or directory' }], '/out')?.kind).toBe('destination-unwritable');
    expect(resolveDestinationCheck([{ dir: '/gone', error: 'ENOENT: no such file or directory' }], null)).toBe(null);
    expect(resolveDestinationCheck([{ dir: '/ro', error: 'EROFS: read-only file system' }], null)?.kind).toBe('destination-unwritable');
  });
});
