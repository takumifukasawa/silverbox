import { describe, expect, it } from 'vitest';
import { useCompareViewStore, wipeFraction } from './compareViewStore';

describe('wipe divider position', () => {
  it('is the pointer position as a fraction of the pane box', () => {
    expect(wipeFraction(400, 100, 1000)).toBeCloseTo(0.3);
  });

  it('stays inside the box', () => {
    expect(wipeFraction(0, 100, 1000)).toBe(0);
    expect(wipeFraction(2000, 100, 1000)).toBe(1);
  });

  it('keeps the current position when the box has no width', () => {
    useCompareViewStore.getState().setWipePosition(0.25);
    useCompareViewStore.getState().setWipePosition(wipeFraction(10, 0, 0));
    expect(useCompareViewStore.getState().wipePosition).toBe(0.25);
  });
});
