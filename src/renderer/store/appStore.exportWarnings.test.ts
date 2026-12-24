/** A single-photo export: its warnings for the export dialog, and one document for all its files. Stubs: batchExport.testStubs.ts. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { defaultGraphDoc, type GraphDoc } from '../engine/graph/graphDoc';
import { useAppStore } from './appStore';
import { api, st, resetBatchTestState, resetStore } from './batchExport.testStubs';

vi.mock('../engine/decoder/imageLoader', () => ({
  loadImage: () => Promise.resolve({ width: 2, height: 1, data: new Float32Array(8) }),
}));

/** Warnings main reports per output path; an Error rejects that write. */
let replies: Record<string, string[] | Error>;
/** Per written file: the photo read for it and the document rendered. */
let written: { outPath: string; photo: string; graph: GraphDoc }[];
/** Runs while the first file is being written. */
let duringFirst: () => void;

beforeEach(() => {
  resetBatchTestState();
  replies = {};
  written = [];
  duringFirst = () => {};
  let photo = '';
  let rendered = defaultGraphDoc();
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
      renderToPixels: (_image: unknown, graph: GraphDoc) => {
        rendered = graph;
        return Promise.resolve({ data: new Uint8ClampedArray(8), width: 2, height: 1 });
      },
      onFailed: () => () => {},
    } as unknown as ReturnType<typeof st>['renderer'],
  });
  api.readFile = (path: string) => {
    photo = path;
    return Promise.resolve(new ArrayBuffer(4));
  };
  api.exportEncode = (req: { outPath: string }) => {
    written.push({ outPath: req.outPath, photo, graph: rendered });
    if (written.length === 1) duringFirst();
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

describe('"all outputs" when the store moves on during the export', () => {
  it('writes every file from the document it started with', async () => {
    const start = st().graph;
    duringFirst = () => useAppStore.setState({ graph: { ...start, nodes: start.nodes.filter((n) => n.id !== 'out2') } });
    await st().exportSelectedOutputs('all', '/o/a.jpg');
    expect(st().exportStatus).toBe('idle');
    expect(written.map((w) => w.outPath)).toEqual(['/o/a-main.jpg', '/o/a-web.jpg']);
    expect(written.every((w) => w.graph === start)).toBe(true);
  });

  it('stops with an error once another photo is open', async () => {
    duringFirst = () => useAppStore.setState({ imagePath: '/fake/other.jpg', fileName: 'other.jpg' });
    await st().exportSelectedOutputs('all', '/o/a.jpg');
    expect(written.map((w) => [w.outPath, w.photo])).toEqual([['/o/a-main.jpg', '/fake/a.jpg']]);
    expect(st().exportStatus).toBe('error');
    expect(st().exportError).toMatch(/another photo was opened/);
  });
});
