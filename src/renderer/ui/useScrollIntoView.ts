import { useEffect, useRef } from 'react';

/** For a message at the end of a dialog: scrolls it into view when it appears and when `content` changes. */
export function useScrollIntoView<T extends HTMLElement>(content: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => {
    // braces: scrollIntoView returns a promise in this Chromium, which React would take for a cleanup
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [content]);
  return ref;
}
