/**
 * The toolbar's and the graph nodes' icons: 12 px glyphs in `currentColor` for the kit's IconButton
 * (docs/design/guidelines/inputs.md "ボタン"). Drawn here rather than typed as
 * characters (↩ ⚑ ★ ✕): the bundled Geist has none of them, so each came out in
 * whatever size and weight the OS fallback face had.
 */
import type { ReactNode } from 'react';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const STAR = 'M12 2.5l2.9 6.2 6.6.8-4.9 4.6 1.3 6.7L12 17.5l-5.9 3.3 1.3-6.7L2.5 9.5l6.6-.8z';

export const UndoIcon = () => (
  <Icon>
    <path d="M8.5 3.5L3.5 8.5l5 5" />
    <path d="M3.5 8.5H14a6 6 0 0 1 0 12H8" />
  </Icon>
);

export const RedoIcon = () => (
  <Icon>
    <path d="M15.5 3.5l5 5-5 5" />
    <path d="M20.5 8.5H10a6 6 0 0 0 0 12h6" />
  </Icon>
);

export const StarIcon = () => (
  <Icon>
    <path d={STAR} fill="currentColor" stroke="none" />
  </Icon>
);

/** The slashed outline star of "clear rating". */
export const StarClearIcon = () => (
  <Icon>
    <path d={STAR} strokeWidth="1.8" />
    <path d="M2.5 21.5l19-19" strokeWidth="1.8" />
  </Icon>
);

/** Outline = unflagged, filled = picked. */
export const FlagIcon = ({ filled }: { filled: boolean }) => (
  <Icon>
    <path d="M5 22V3" />
    <path d="M5 3.5h14l-3.5 5 3.5 5H5z" fill={filled ? 'currentColor' : 'none'} />
  </Icon>
);

export const CrossIcon = () => (
  <Icon>
    <path d="M5 5l14 14M19 5L5 19" />
  </Icon>
);

/** The "opens a menu" caret of an icon-only button. */
export const CaretIcon = () => (
  <Icon>
    <path d="M6 9l6 7 6-7z" fill="currentColor" stroke="none" />
  </Icon>
);

/** A node's bypass button: a ring with a dot, struck through while the node is bypassed. */
export const BypassIcon = ({ bypassed }: { bypassed: boolean }) => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    {bypassed ? <path d="M5.6 18.4L18.4 5.6" /> : <circle cx="12" cy="12" r="1.6" fill="currentColor" />}
  </Icon>
);

/** A node's inspect button: an empty ring, filled while the canvas shows that node's output. */
export const InspectIcon = ({ inspecting }: { inspecting: boolean }) => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    {inspecting && <circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none" />}
  </Icon>
);
