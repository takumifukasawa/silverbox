/** Actions with side effects outside the store's `set` do nothing while a batch runs (review finding 6). Stubs: batchExport.testStubs.ts. */
import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from './appStore';
import { defaultGraphDoc } from '../engine/graph/graphDoc';
import { CUSTOM_KIND } from '../engine/graph/ops';
import { createDefaultCustomShaderParams } from '../engine/graph/customShaderNode';
import { api, st, tick, resetBatchTestState } from './batchExport.testStubs';

beforeEach(resetBatchTestState);

describe('actions refused while a batch runs (finding 6)', () => {
  it('applyShaderSource, savePreset, saveRepairSheet do nothing; an export whose dialog closes mid-batch writes nothing', async () => {
    const never = () => new Promise<never>(() => {});
    // The batch parks on its first photo's file read with the lock held.
    api.readFile = never;
    const dialogs: ((v: { canceled: false; path: string; fileName: string }) => void)[] = [];
    api.exportImageDialog = () => new Promise((resolve) => dialogs.push(resolve));
    // A custom node, so applyShaderSource has a shader to validate.
    const g = defaultGraphDoc();
    useAppStore.setState({
      graph: { ...g, nodes: [...g.nodes, { id: 'cs', kind: CUSTOM_KIND, position: { x: 0, y: 0 }, shader: createDefaultCustomShaderParams() }] },
    });
    const encodes: unknown[] = [];
    api.exportEncode = (req: unknown) => {
      encodes.push(req);
      return never();
    };
    const presetWrites: unknown[] = [];
    api.presetWrite = (...args: unknown[]) => {
      presetWrites.push(args);
      return Promise.resolve();
    };
    api.presetsList = () => Promise.resolve([]);
    api.repairSheetWrite = (...args: unknown[]) => {
      presetWrites.push(args);
      return Promise.resolve();
    };
    // The single export's dialog is open when the batch starts.
    const single = st().exportImage();
    const multi = st().exportSelectedOutputs('all');
    await tick();
    void st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    await tick();
    expect(st().batchExport?.running).toBe(true);
    expect(dialogs.length).toBe(2);
    for (const close of dialogs) close({ canceled: false, path: '/out/single.jpg', fileName: 'single.jpg' });
    // Not awaited: a refused export returns at once, a started one parks on the stubbed file read.
    void single;
    void multi;
    for (let i = 0; i < 5; i++) await tick();
    expect(st().exportStatus).toBe('idle');
    expect(encodes).toEqual([]);

    await st().savePreset('P', ['basic-tone']);
    await st().saveRepairSheet('S');
    expect(presetWrites).toEqual([]);
    const errorsBefore = st().shaderErrors;
    const revBefore = st().shaderRev;
    await st().applyShaderSource('cs', 'return color * 0.5;');
    expect(st().shaderErrors).toBe(errorsBefore);
    expect(st().shaderRev).toBe(revBefore);
  });
});
