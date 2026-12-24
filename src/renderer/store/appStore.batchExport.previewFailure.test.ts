/**
 * A preview that fails to hand the render worker its image, or a renderer
 * that cannot start, ends a one-shot render's wait for it: the photo fails
 * with the message and the batch goes on (review of FX1, defect B).
 * Stubs: batchExport.testStubs.ts; the photo open is replaced by one that
 * commits a stand-in image at once, so each photo reaches the wait.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { useAppStore, notePreviewImageFailed, notePreviewRendererFailed } from './appStore';
import type { PreparedImage } from '../engine/decoder/decodeWorker';
import { st, tick, resetBatchTestState } from './batchExport.testStubs';

// The profile refreshes mirror their (empty) lattices to the render worker.
(globalThis as unknown as { Worker: unknown }).Worker = class {
  onmessage: unknown = null;
  postMessage(): void {}
};

const realOpen = useAppStore.getState().openImageByPath;

beforeEach(() => {
  resetBatchTestState();
  useAppStore.setState({
    image: { width: 1, height: 1 } as PreparedImage,
    openImageByPath: async (path: string) => {
      useAppStore.setState({
        imagePath: path,
        fileName: path.slice(path.lastIndexOf('/') + 1),
        imageStatus: 'ready',
        image: { width: 1, height: 1 } as PreparedImage,
      });
    },
  });
});
afterEach(() => {
  notePreviewRendererFailed(null);
  useAppStore.setState({ openImageByPath: realOpen });
});

async function batchFinished(): Promise<void> {
  for (let i = 0; i < 200 && st().batchExport?.running !== false; i++) await tick();
}

function expectReleasedAndRestored(): void {
  expect(st().batchExport?.running).toBe(false);
  expect(st().imagePath).toBe('/fake/a.jpg');
  const before = st().graph;
  st().updateNodeParam('dev', 'basic.ev', 0.4);
  expect(st().graph).not.toBe(before); // the lock is released: edits apply again
}

describe('a preview failure ends the wait of a one-shot render', () => {
  it('the image of this photo was not posted: the photo fails with the message, the batch finishes', async () => {
    // startBatchExport resolves when the whole run has ended.
    let ended = false;
    const run = st()
      .startBatchExport({ output: { kind: 'first' }, outDir: '/out' })
      .finally(() => (ended = true));
    const failed = new Set<PreparedImage>();
    for (let i = 0; i < 200 && !ended; i++) {
      const image = st().image;
      if (image && !failed.has(image) && st().batchExport?.currentPath) {
        failed.add(image);
        notePreviewImageFailed(image, 'createTexture failed');
      }
      await tick();
    }
    expect((await run).started).toBe(true);
    const results = st().batchExport?.summary?.results ?? [];
    expect(results.map((x) => x.status)).toEqual(['failed', 'failed']);
    for (const x of results) expect(x.error).toContain('createTexture failed');
    expectReleasedAndRestored();
  });

  it('a renderer that could not start fails every photo at once', async () => {
    notePreviewRendererFailed('no GPU adapter');
    const r = await st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    expect(r.started).toBe(true);
    await batchFinished();
    const results = st().batchExport?.summary?.results ?? [];
    expect(results.map((x) => x.status)).toEqual(['failed', 'failed']);
    for (const x of results) expect(x.error).toContain('no GPU adapter');
    expectReleasedAndRestored();
  });
});
