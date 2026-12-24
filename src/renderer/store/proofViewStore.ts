import { create } from 'zustand';
import type { ProofView } from '../engine/color/softProof';

interface ProofViewState {
  /** What the canvas proofs; null = off, the normal view. */
  proof: ProofView | null;
  /** The warning switch, kept while the proof is off. */
  gamutWarning: boolean;
  setSpace(space: ProofView['space'] | null): void;
  toggleGamutWarning(): void;
}

/** A way of looking at the photo, like the grayscale view: never saved, and never part of an export. */
export const useProofViewStore = create<ProofViewState>()((set) => ({
  proof: null,
  gamutWarning: true,
  setSpace: (space) => set((s) => ({ proof: space && { space, gamutWarning: s.gamutWarning } })),
  toggleGamutWarning: () =>
    set((s) => {
      const gamutWarning = !s.gamutWarning;
      return { gamutWarning, proof: s.proof && { ...s.proof, gamutWarning } };
    }),
}));
