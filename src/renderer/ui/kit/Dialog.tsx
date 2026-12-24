/**
 * Dialog: the frame the modal dialogs share (backdrop, title, body, footer), and DialogRow, one
 * "label | field" row of its body. The caller mounts it only while open and owns what closes it.
 *
 * - `onBackdropClick` runs for a click that also BEGAN on the backdrop: a NumberField drag or a
 *   text selection released outside the box must not close the dialog.
 * - Escape runs `onEscape` (absent: the same as a backdrop click), and while the dialog is open no
 *   shortcut of the app acts on the photo or the graph behind it: see modal.ts.
 * - Enter or Escape in a NumberField's text entry removes the focused <input>, and focus would
 *   fall to <body>; the frame gives it back to the field.
 * - Clicks inside do not bubble out: FamilyScopeDialog is rendered inside a toolbar menu.
 * - role="dialog" is also what keys.ts looks for: a control in a dialog keeps the unmodified keys
 *   from the app behind it.
 */
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useModalKeys } from './modal';

export type DialogProps = {
  title: string;
  /** Lands on the box; the backdrop gets `<testId>-backdrop`. */
  testId: string;
  onBackdropClick: () => void;
  onEscape?: () => void;
  /** The dialog changes the document: undo, redo and save (⌘Z, ⌘⇧Z, ⌘S) work while it is open. */
  editsDocument?: boolean;
  /** Below the title: what the dialog acts on. */
  subtitle?: ReactNode;
  footer: ReactNode;
  className?: string;
  children: ReactNode;
};

/** After the text entry is gone, focus the number field it belonged to (see the header). */
function keepNumberFieldFocus(ev: KeyboardEvent) {
  if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
  const field = ev.target instanceof HTMLInputElement ? ev.target.closest('.sb-num') : null;
  if (!field) return;
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    field.querySelector<HTMLElement>('[role="spinbutton"]')?.focus();
  });
}

export function Dialog({
  title,
  testId,
  onBackdropClick,
  onEscape = onBackdropClick,
  editsDocument,
  subtitle,
  footer,
  className,
  children,
}: DialogProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  useModalKeys(boxRef, { onEscape, editsDocument });
  const titleId = useId();
  const pressedBackdrop = useRef(false);
  return (
    <div
      className="sb-dialog-backdrop"
      data-testid={`${testId}-backdrop`}
      onPointerDown={(ev) => {
        pressedBackdrop.current = ev.target === ev.currentTarget;
      }}
      onClick={() => {
        if (pressedBackdrop.current) onBackdropClick();
      }}
    >
      <div
        ref={boxRef}
        className={`sb-dialog${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={testId}
        onClick={(ev) => ev.stopPropagation()}
        onKeyDown={(ev) => {
          // React Flow deletes the selected nodes from a listener on document. Only these two keys:
          // a number field being dragged listens on window for its modifiers.
          if (ev.key === 'Backspace' || ev.key === 'Delete') ev.stopPropagation();
          keepNumberFieldFocus(ev);
        }}
      >
        <div className="sb-dialog-header">
          <h3 id={titleId}>{title}</h3>
          {subtitle}
        </div>
        <div className="sb-dialog-body">{children}</div>
        <div className="sb-dialog-footer">{footer}</div>
      </div>
    </div>
  );
}

export type DialogRowProps = {
  /** Absent: the field still sits in the value column. */
  label?: string;
  /** The longer description, on hover. */
  title?: string;
  /** The id of a TextField / Select: a click on the label focuses it. The other parts have no
   *  labelable element, so their label is plain text. */
  htmlFor?: string;
  /** The field (it takes the width left), then whatever trails it: a note, a button. */
  children: ReactNode;
};

export function DialogRow({ label, title, htmlFor, children }: DialogRowProps) {
  return (
    <div className="sb-dialog-row" title={title}>
      {label !== undefined &&
        (htmlFor ? (
          <label className="sb-dialog-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="sb-dialog-label">{label}</span>
        ))}
      <div className="sb-dialog-field">{children}</div>
    </div>
  );
}
