/**
 * The defaults of the export dialog kept for the next time (rememberExportDefaults, and when
 * `onStart` says an export began), and the output node id each file's reproduction info asks for.
 * Stubs: batchExport.testStubs.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DEFAULT_SETTINGS, type ExportEncodeRequest, type ExportSettingsShape, type Settings } from '../../../shared/ipc';
import { defaultGraphDoc } from '../engine/graph/graphDoc';
import { api, st, tick, resetBatchTestState, resetStore } from './batchExport.testStubs';

vi.mock('../engine/decoder/imageLoader', () => ({
  loadImage: () => Promise.resolve({ width: 2, height: 1, data: new Float32Array(8) }),
}));

const VALUES: ExportSettingsShape = { quality: 71, maxDim: 1600, metadata: 'minimal', colorSpace: 'p3', sharpen: 'low' };
let updates: Partial<Settings>[];
let requests: ExportEncodeRequest[];

beforeEach(() => {
  resetBatchTestState();
  updates = [];
  requests = [];
  const g = defaultGraphDoc();
  const out = g.nodes.find((n) => n.kind === 'output')!;
  const feed = g.edges.find((e) => e.target === out.id)!;
  resetStore({
    filmstripSelection: [],
    activeOutputId: null,
    graph: { ...g, nodes: [...g.nodes, { ...out, id: 'output-1', name: 'web' }], edges: [...g.edges, { ...feed, id: 'e-web', target: 'output-1' }] },
    renderer: {
      renderToPixels: () => Promise.resolve({ data: new Uint8ClampedArray(8), width: 2, height: 1 }),
      onFailed: () => () => {},
    } as unknown as ReturnType<typeof st>['renderer'],
  });
  api.settingsUpdate = (partial: Partial<Settings>) => {
    updates.push(partial);
    const { settings } = st();
    return Promise.resolve({ ...settings, ...partial, export: { ...settings.export, ...partial.export } });
  };
  api.readFile = () => Promise.resolve(new ArrayBuffer(4));
  api.exportEncode = (req: ExportEncodeRequest) => {
    requests.push(req);
    return Promise.resolve({ path: req.outPath, width: 2, height: 1, bytes: 10 });
  };
});

describe('rememberExportDefaults', () => {
  it('stores the given fields in settings.export, and writes nothing when they are already there', async () => {
    st().rememberExportDefaults(VALUES);
    await tick();
    expect(updates).toEqual([{ export: VALUES }]);
    expect(st().settings.export).toEqual({ ...DEFAULT_SETTINGS.export, ...VALUES });
    st().rememberExportDefaults(VALUES);
    await tick();
    expect(updates).toHaveLength(1);
    st().rememberExportDefaults({ ...VALUES, format: 'tiff' });
    await tick();
    expect(updates).toHaveLength(2);
    expect(st().settings.export.format).toBe('tiff');
  });

  it('a failed save is only logged: the export goes on', async () => {
    api.settingsUpdate = () => Promise.reject(new Error('disk full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await st().exportSelectedOutputs('out', '/o/a.jpg', VALUES, () => st().rememberExportDefaults(VALUES));
    await tick();
    expect([st().exportStatus, requests.length, warn.mock.calls.length]).toEqual(['idle', 1, 1]);
    warn.mockRestore();
  });
});

describe('onStart', () => {
  it('a single export: once per export, not when the save dialog is cancelled', async () => {
    const onStart = vi.fn();
    api.exportImageDialog = () => Promise.resolve({ canceled: true });
    await st().exportSelectedOutputs('all', undefined, VALUES, onStart);
    expect(onStart).not.toHaveBeenCalled();
    api.exportImageDialog = () => Promise.resolve({ canceled: false, path: '/o/a.jpg' });
    await st().exportSelectedOutputs('all', undefined, VALUES, onStart);
    expect(requests).toHaveLength(2);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('a batch: when it starts, not when it is refused', async () => {
    const onStart = vi.fn();
    expect((await st().startBatchExport({ output: { kind: 'first' }, outDir: '/o', onStart })).started).toBe(false);
    expect(onStart).not.toHaveBeenCalled();
    resetStore({ filmstripSelection: ['/fake/b.jpg'] });
    delete api.readFile; // every photo fails at its first read; only the start matters here
    expect((await st().startBatchExport({ output: { kind: 'first' }, outDir: '/o', onStart })).started).toBe(true);
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});

describe('reproduction info: the output node id', () => {
  const ids = () => requests.map((r) => r.reproduction?.outputId);

  it('names the output each file was rendered from', async () => {
    await st().exportSelectedOutputs('all', '/o/a.jpg', { metadata: 'all' });
    await st().exportImage('/o/b.jpg');
    await st().exportImage('/o/c.jpg', { outputId: 'output-1' });
    expect(ids()).toEqual(['out', 'output-1', 'out', 'output-1']);
    expect(new Set(requests.map((r) => r.reproduction?.lookHash)).size).toBe(1);
  });

  it('an unknown output id falls back to the first output, and the file says so', async () => {
    await st().exportImage('/o/a.jpg', { outputId: 'gone' });
    expect(ids()).toEqual(['out']);
  });
});
