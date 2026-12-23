/**
 * lutSource.ts's awaitable entry (review finding 3): a one-shot render waits
 * for every LUT its document refers to — shared with the preview's
 * fire-and-forget syncLutSources, never loading a path twice — and learns
 * which ones did not load.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { defaultGraphDoc, type GraphDoc, type GraphNode } from './graphDoc';
import { clearLutSourceCache, loadLutSources, lutSourceDecodeCount, syncLutSources } from './lutSource';
import { LUT_KIND } from './lutNode';

const CUBE = 'LUT_3D_SIZE 2\n1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n';
const reads: string[] = [];
let release: (() => void) | null = null;
(globalThis as unknown as { window: unknown }).window = {
  silverbox: {
    readFile: async (path: string): Promise<ArrayBuffer> => {
      reads.push(path);
      // Held until the test releases it: a slow disk.
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      if (path.includes('missing')) throw new Error('ENOENT');
      return new TextEncoder().encode(CUBE).buffer as ArrayBuffer;
    },
  },
};

function docWithLuts(...paths: string[]): GraphDoc {
  const doc = defaultGraphDoc();
  return {
    ...doc,
    nodes: [
      ...doc.nodes,
      ...paths.map((path, i): GraphNode => ({ id: `lut${i}`, kind: LUT_KIND, position: { x: 0, y: 0 }, lut: { path, inputSpace: 'srgb', amount: 1 } })),
    ],
  };
}

const posted: { path: string; ok: boolean }[] = [];
const client = { setLutTable: (path: string, table: unknown) => posted.push({ path, ok: table !== null }) };
const fresh = () => false;
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  clearLutSourceCache();
  reads.length = 0;
  posted.length = 0;
  release = null;
});

describe('loadLutSources', () => {
  it('resolves only after the table has been handed to the worker', async () => {
    let done = false;
    const wait = loadLutSources(docWithLuts('/a.cube'), null, client, fresh, () => {}).then((bad) => {
      done = true;
      return bad;
    });
    await tick();
    expect(done).toBe(false);
    expect(posted).toEqual([]);
    release!();
    expect(await wait).toEqual([]);
    expect(posted).toEqual([{ path: '/a.cube', ok: true }]);
  });

  it('joins a load the preview already started instead of loading again', async () => {
    const before = lutSourceDecodeCount();
    syncLutSources(docWithLuts('/a.cube'), null, client, fresh, () => {}, () => {});
    const wait = loadLutSources(docWithLuts('/a.cube'), null, client, fresh, () => {});
    await tick();
    release!();
    expect(await wait).toEqual([]);
    expect(reads).toEqual(['/a.cube']);
    expect(lutSourceDecodeCount()).toBe(before + 1);
  });

  it('reports a file that does not load', async () => {
    const wait = loadLutSources(docWithLuts('/missing.cube'), null, client, fresh, () => {});
    await tick();
    release!();
    expect(await wait).toEqual(['/missing.cube']);
    expect(posted).toEqual([{ path: '/missing.cube', ok: false }]);
  });

  it('an already settled path resolves at once, and a doc without LUTs has nothing to wait for', async () => {
    const first = loadLutSources(docWithLuts('/a.cube'), null, client, fresh, () => {});
    await tick();
    release!();
    await first;
    expect(await loadLutSources(docWithLuts('/a.cube'), null, client, fresh, () => {})).toEqual([]);
    expect(await loadLutSources(defaultGraphDoc(), null, client, fresh, () => {})).toEqual([]);
    expect(reads).toEqual(['/a.cube']);
  });
});
