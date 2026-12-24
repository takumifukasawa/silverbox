/** The toolbar's star and flag buttons act on the open document, so they are off whenever its photo is not the one shown (same condition as their keys in App.tsx). */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/ipc';
import type { PreparedImage } from '../engine/decoder/decodeWorker';

(globalThis as unknown as { window: unknown }).window = {
  silverbox: new Proxy({ testFlags: {}, settingsGet: async () => DEFAULT_SETTINGS } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : async () => undefined) }),
};
// imported after the stub: the store reads window.silverbox when it loads
const { useAppStore } = await import('../store/appStore');
const { Toolbar } = await import('./Toolbar');

/** The opening tags of the star and flag buttons, with the photo open in `imageStatus`. */
const ratingButtons = (imageStatus: 'ready' | 'loading' | 'error'): string[] => {
  // a static render reads the store's initial state
  Object.assign(useAppStore.getInitialState(), {
    imageStatus,
    fileName: 'b.jpg',
    currentLookPath: '/p/looks/a.jpg.json',
    image: { width: 1, height: 1, fullWidth: 1, fullHeight: 1 } as PreparedImage,
  });
  return renderToStaticMarkup(createElement(Toolbar)).match(/<button[^>]*data-testid="toolbar-(?:star-(?:\d|clear)|flag)"[^>]*>/g) ?? [];
};

it.each(['loading', 'error', 'ready'] as const)('star and flag buttons while the photo is %s', (status) => {
  const buttons = ratingButtons(status);
  expect(buttons).toHaveLength(7);
  for (const tag of buttons) expect(/\sdisabled(?:=|\s|>)/.test(tag)).toBe(status !== 'ready');
});
