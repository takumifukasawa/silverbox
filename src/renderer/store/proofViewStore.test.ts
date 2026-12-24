import { describe, expect, it } from 'vitest';
import { useProofViewStore } from './proofViewStore';

const proof = () => useProofViewStore.getState().proof;

describe('proof view', () => {
  it('is off until a colour space is picked, and then warns', () => {
    expect(proof()).toBeNull();
    useProofViewStore.getState().setSpace('p3');
    expect(proof()).toEqual({ space: 'p3', gamutWarning: true });
  });

  it('keeps the warning switch across turning the proof off and on', () => {
    useProofViewStore.getState().setSpace('srgb');
    useProofViewStore.getState().toggleGamutWarning();
    useProofViewStore.getState().setSpace(null);
    expect(proof()).toBeNull();
    useProofViewStore.getState().setSpace('srgb');
    expect(proof()).toEqual({ space: 'srgb', gamutWarning: false });
  });
});
