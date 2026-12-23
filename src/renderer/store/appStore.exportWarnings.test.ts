/** A single-photo export keeps the warnings of its files for the export dialog. Stubs: batchExport.testStubs.ts. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { defaultGraphDoc } from '../engine/graph/graphDoc';
import { api, st, resetBatchTestState, resetStore } from './batchExport.testStubs';

vi.mock('../engine/decoder/imageLoader', () => ({
  loadImage: () => Promise.resolve({ width: 2, height: 1, data: new Float32Array(8) }),
}));

/** Warnings main reports per output path; an Error rejects that write. */
let replies: Record<string, string[] | Error>;

beforeEach(() => {
  resetBatchTestState();
  replies = {};
  const g = defaultGraphDoc();
  const out = g.nodes.find((n) => n.kind === 'output')!;
  const feed = g.edges.find((e) => e.target === out.id)!;
  resetStore({
    filmstripSelection: [],
    exportWarnings: [],
    graph: {
      ...g,
      nodes: [...g.nodes, { ...out, id: 'out2', name: 'web' }],
      edges: [...g.edges, { ...feed, id: 'e-web', target: 'out2' }],
    },
    renderer: {
      renderToPixels: () => Promise.resolve({ data: new Uint8ClampedArray(8), width: 2, height: 1 }),
      onFailed: () => () => {},
    } as unknown as ReturnType<typeof st>['renderer'],
  });
  api.readFile = () => Promise.resolve(new ArrayBuffer(4));
  api.exportEncode = (req: { outPath: string }) => {
    const reply = replies[req.outPath];
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve({ path: req.outPath, width: 2, height: 1, bytes: 10, ...(reply ? { warnings: reply } : {}) });
  };
});

describe('exportWarnings', () => {
  it('exportImage and a single output keep them as they are; the next clean export clears them', async () => {
    replies['/o/a.jpg'] = ['no XMP'];
    await st().exportImage('/o/a.jpg');
    expect([st().exportStatus, st().exportError, st().exportWarnings]).toEqual(['idle', null, ['no XMP']]);
    await st().exportImage('/o/b.jpg');
    expect(st().exportWarnings).toEqual([]);
    await st().exportSelectedOutputs('out2', '/o/a.jpg');
    expect(st().exportWarnings).toEqual(['no XMP']);
    expect(st().exportInfo).not.toHaveProperty('warnings');
  });

  it('"all" names the output each came from, and keeps them when a later output fails', async () => {
    replies['/o/a-main.jpg'] = ['first', 'second'];
    replies['/o/a-web.jpg'] = ['third'];
    await st().exportSelectedOutputs('all', '/o/a.jpg');
    expect(st().exportWarnings).toEqual(['main: first', 'main: second', 'web: third']);
    replies['/o/a-web.jpg'] = new Error('disk full');
    await st().exportSelectedOutputs('all', '/o/a.jpg');
    expect([st().exportStatus, st().exportError]).toEqual(['error', 'disk full']);
    expect(st().exportWarnings).toEqual(['main: first', 'main: second']);
  });
});
