const WINDOW_MARGIN = 8;

/** Ref of a menu that opens to the right of its button: moved left when the window ends before it. */
export function keepInWindow(menu: HTMLElement | null): void {
  if (!menu) return;
  const over = menu.getBoundingClientRect().right - (window.innerWidth - WINDOW_MARGIN);
  if (over > 0) menu.style.marginLeft = `${-over}px`;
}
