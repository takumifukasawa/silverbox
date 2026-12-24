import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { AddableKind } from '../engine/graph/graphDoc';
import { addKindLabel } from './labels';
import { Button, useMenuEscape } from './kit';
import { useText } from '../i18n';

const WINDOW_MARGIN = 8;

/**
 * The add menu a wire dropped on empty space opens (docs/spec/features-next.md
 * D4), at the pointer and kept inside the window. The backdrop takes the
 * outside press, so that press closes the menu and does nothing else. Keys
 * come through portAddMenuKey, except Escape (useMenuEscape).
 */
export function PortAddMenu({
  at,
  kinds,
  listRef,
  onPick,
  onClose,
}: {
  /** Client coordinates of the pointer. */
  at: { x: number; y: number };
  kinds: readonly AddableKind[];
  listRef: RefObject<HTMLDivElement | null>;
  onPick: (kind: AddableKind) => void;
  onClose: () => void;
}) {
  const t = useText('menus');
  const firstRef = useRef<HTMLButtonElement>(null);
  useMenuEscape(true, onClose);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const { width, height } = list.getBoundingClientRect();
    const inside = (pointer: number, size: number, windowSize: number) =>
      Math.max(WINDOW_MARGIN, Math.min(pointer, windowSize - size - WINDOW_MARGIN));
    list.style.left = `${inside(at.x, width, window.innerWidth)}px`;
    list.style.top = `${inside(at.y, height, window.innerHeight)}px`;
    firstRef.current?.focus({ preventScroll: true });
  }, [at, listRef]);
  return (
    <>
      <div
        className="add-node-menu-backdrop"
        data-testid="port-add-menu-backdrop"
        onClick={onClose}
        onContextMenu={(ev) => {
          ev.preventDefault();
          onClose();
        }}
      />
      <div ref={listRef} className="add-node-menu-list port-add-menu" role="menu" aria-label={t.portAddMenu} data-testid="port-add-menu">
        {kinds.map((kind, i) => (
          <Button
            key={kind}
            ref={i === 0 ? firstRef : undefined}
            role="menuitem"
            data-testid={`port-add-${kind}`}
            // One highlighted row, whether the mouse or the arrow keys chose it.
            onPointerMove={(ev) => ev.currentTarget.focus({ preventScroll: true })}
            onClick={() => onPick(kind)}
          >
            {addKindLabel(kind)}
          </Button>
        ))}
      </div>
    </>
  );
}

/**
 * A key press while the menu is open. The menu owns every plain key, so none
 * of the app's shortcuts runs behind it; Enter and Space still activate the
 * focused row. Chords such as ⌘Z pass.
 */
export function portAddMenuKey(ev: KeyboardEvent, list: HTMLElement | null, onClose: () => void): void {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  ev.stopImmediatePropagation();
  if (ev.key === 'Tab') {
    ev.preventDefault();
    onClose();
    return;
  }
  const rows = [...(list?.querySelectorAll('button') ?? [])];
  const at = rows.findIndex((row) => row === document.activeElement);
  const next =
    ev.key === 'ArrowDown'
      ? (at + 1) % rows.length
      : ev.key === 'ArrowUp'
        ? (at <= 0 ? rows.length : at) - 1
        : ev.key === 'Home'
          ? 0
          : ev.key === 'End'
            ? rows.length - 1
            : null;
  if (next === null) return;
  ev.preventDefault();
  rows[next]?.focus();
}
