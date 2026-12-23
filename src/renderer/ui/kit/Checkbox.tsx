/**
 * Checkbox and Switch (docs/design/guidelines/inputs.md "On / Off"): vernia-ui's toggles, an
 * 18 px box with a 12 px glyph. Checkbox for an On / Off value, Switch for a setting. The visible
 * text is `children` (a click on it toggles too); the accessible name is `aria-label`, else the
 * text. `id` and `data-testid` land on the element with role checkbox / switch.
 * Focused, they take T Y 1 P (on), F N 0 M (off), Space and Enter (kit/keys.ts keeps those keys
 * from the app's shortcuts). The `nokey` wrapper keeps React Flow's Backspace / Delete (delete the
 * selected node) away from a focused toggle, as it was for the native checkbox.
 */
import type { ReactNode } from 'react';
import { Checkbox as VnCheckbox, Switch as VnSwitch } from 'vernia-ui';

export type CheckboxProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The visible label; without it pass `aria-label`. */
  children?: ReactNode;
  disabled?: boolean;
  'aria-label'?: string;
  'data-testid'?: string;
  id?: string;
  /** Neither on nor off (a group whose rows differ); a click turns it on. Checkbox only. */
  mixed?: boolean;
};

const accessibleName = (p: CheckboxProps): string =>
  p['aria-label'] ?? (typeof p.children === 'string' ? p.children : '');

export function Checkbox(p: CheckboxProps) {
  return (
    <span className="sb-toggle nokey">
      <VnCheckbox
      label={accessibleName(p)}
      value={p.checked}
      mixed={p.mixed}
      disabled={p.disabled}
      onChange={(v) => p.onChange(p.mixed ? true : v)}
      id={p.id}
      data-testid={p['data-testid']}
    >
        {p.children}
      </VnCheckbox>
    </span>
  );
}

export function Switch(p: Omit<CheckboxProps, 'mixed'>) {
  return (
    <span className="sb-toggle nokey">
      <VnSwitch
      label={accessibleName(p)}
      value={p.checked}
      disabled={p.disabled}
      onChange={p.onChange}
      id={p.id}
      data-testid={p['data-testid']}
    >
        {p.children}
      </VnSwitch>
    </span>
  );
}
