/**
 * Settings a batch's renders depend on stay as they were when it started:
 * baselineExposureEV feeds every photo's decode, so a change to it waits for
 * the batch to end; denoise model consent is refused while it runs (review
 * of FX1, the updateSettings item). Stubs: batchExport.testStubs.ts.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { Settings } from '../../../shared/ipc';
import { api, st, tick, resetBatchTestState } from './batchExport.testStubs';

beforeEach(resetBatchTestState);

describe('settings while a batch runs', () => {
  it('drops baselineExposureEV from an update and refuses denoise model consent', async () => {
    const updates: Partial<Settings>[] = [];
    api.settingsUpdate = (partial: Partial<Settings>) => {
      updates.push(partial);
      return Promise.resolve({ ...st().settings, ...partial });
    };
    // The batch parks on its first photo's file read with the lock held.
    api.readFile = () => new Promise<never>(() => {});
    void st().startBatchExport({ output: { kind: 'first' }, outDir: '/out' });
    await tick();
    await tick();
    expect(st().batchExport?.running).toBe(true);
    const ev = st().settings.baselineExposureEV;

    await st().updateSettings({ baselineExposureEV: ev + 1 });
    await st().updateSettings({ baselineExposureEV: ev + 1, previewLongEdge: 1234 });
    expect(updates).toEqual([{ previewLongEdge: 1234 }]);
    expect(st().settings.baselineExposureEV).toBe(ev);
    expect(st().settings.previewLongEdge).toBe(1234);

    await st().consentDenoiseModel('dn');
    expect(updates).toEqual([{ previewLongEdge: 1234 }]);
  });
});
