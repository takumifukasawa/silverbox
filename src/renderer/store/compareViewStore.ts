import { create } from 'zustand';

/** How the compare view lays out its two renders: side by side, or one pane wiped over the other. */
export type CompareLayout = 'split' | 'wipe';

interface CompareViewState {
  layout: CompareLayout;
  /** The wipe divider, as a fraction of the pane width. */
  wipePosition: number;
  setLayout(layout: CompareLayout): void;
  setWipePosition(position: number): void;
}

export function wipeFraction(clientX: number, left: number, width: number): number {
  if (width <= 0) return NaN;
  return Math.min(1, Math.max(0, (clientX - left) / width));
}

/**
 * Screen layout only, never saved: it lasts for the session, across photos and
 * across turning compare off and on. Whether compare is on stays in appStore.
 */
export const useCompareViewStore = create<CompareViewState>()((set) => ({
  layout: 'split',
  wipePosition: 0.5,
  setLayout: (layout) => set({ layout }),
  setWipePosition: (position) => {
    if (Number.isFinite(position)) set({ wipePosition: position });
  },
}));
