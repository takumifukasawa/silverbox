/**
 * NumberField: vernia-ui's drag-to-adjust number (docs/design/guidelines/inputs.md "数値") under
 * the kit's contract.
 *
 * - `data-testid` and `data-value` sit on a wrapper span that stays put: vernia-ui 0.3.6 swaps its
 *   root for a different element while the user types and drops `data-*` from it, so a test id on
 *   the field itself would vanish mid-edit.
 * - `onChange(v, how)` says where the value came from: `drag` (between onDragStart and
 *   onDragEnd, including the Escape that restores the start value), `reset` (`defaultValue`: a
 *   double-click, or Backspace / Delete while focused), `type` (text committed with Enter or
 *   blur) or `step` (↑ ↓, PageUp / PageDown, Home / End, the ◂ ▸ buttons). ParamRow keeps typed
 *   and reset values as they are and puts the others on its step grid.
 * - One press of ↑ ↓ or one click on ◂ ▸ moves by `step`, not by vernia-ui's 1 % of the range; Shift
 *   and PageUp / PageDown stay ten times that 1 % (paramRowModel.ts `steppedValue`).
 * - `track` draws a colour ramp along the range instead of the accent bar; `scale: 'log'` lays
 *   the range out logarithmically (0 < min < max).
 * - Opening the text entry and leaving it without typing changes nothing: vernia-ui commits the shown
 *   text on blur, which would round a value finer than `precision` (a mask dragged on the photo).
 * - The wrapper has React Flow's `nokey` class: Backspace / Delete in a focused field must not delete
 *   the selected graph node (a focused number input never did).
 * - `precision` defaults to the decimals of `step`, `snap` to ten key steps.
 */
import { useRef, type KeyboardEvent } from 'react';
import { clampValue, NumberField as VnNumberField, stepSize, tidy, type DragEnd, type NumberSpec } from 'vernia-ui';
import { decimalsOf, steppedValue, type NumberChange, type StepSize } from './paramRowModel';

export type { NumberChange };

export type NumberFieldProps = {
  /** Accessible name. */
  label: string;
  value: number;
  /** One key step or ◂ ▸ click, and the value change per dragged pixel when there is no range; the grid ParamRow rounds to. */
  step: number;
  /** Both given: the range is drawn as a bar inside the field and values are clamped to it. */
  min?: number;
  max?: number;
  /** Decimals shown; default: the decimals of `step`. */
  precision?: number;
  /** Shown after the value in the inert grey ("°", "EV"). */
  unit?: string;
  /** Snap interval (Q while dragging, Shift + ↑ ↓); default ten key steps. */
  snap?: number;
  /** Logarithmic positions (needs 0 < min < max); typed values and steps stay in real units. */
  scale?: 'log';
  /** A CSS background along the range (min → max), drawn at the bottom edge instead of the bar. */
  track?: string;
  /** What a double-click on the field, or Backspace / Delete while it is focused, resets to. */
  defaultValue?: number;
  disabled?: boolean;
  invalid?: boolean;
  'data-testid'?: string;
  className?: string;
  onChange: (v: number, how: NumberChange) => void;
  onDragStart?: () => void;
  onDragEnd?: (end: DragEnd) => void;
};

/** The vernia-ui spec for the kit props. */
export function numberSpec(
  p: Pick<NumberFieldProps, 'step' | 'min' | 'max' | 'precision' | 'unit' | 'snap' | 'scale'>
): NumberSpec {
  const precision = p.precision ?? decimalsOf(p.step);
  const base: NumberSpec = {
    step: p.step,
    snap: 1,
    precision,
    ...(p.min !== undefined && p.max !== undefined ? { min: p.min, max: p.max } : {}),
    ...(p.unit ? { unit: p.unit } : {}),
    ...(p.scale ? { scale: p.scale } : {}),
  };
  return { ...base, snap: p.snap ?? tidy(stepSize(base) * 10) };
}

const ARROW_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown']);
const LONG_STEP_KEYS: ReadonlySet<string> = new Set(['PageUp', 'PageDown', 'Home', 'End']);

/** What a keydown on the focused field steps by (Shift before Alt, as in vernia-ui); null = no step. */
function keyStep(ev: KeyboardEvent): StepSize | null {
  if (ev.target instanceof HTMLInputElement) return null; // typing
  if (LONG_STEP_KEYS.has(ev.key)) return 'coarse';
  if (!ARROW_KEYS.has(ev.key)) return null;
  return ev.shiftKey ? 'coarse' : ev.altKey ? 'fine' : 'step';
}

export function NumberField(p: NumberFieldProps) {
  const root = useRef<HTMLSpanElement>(null);
  const dragging = useRef(false);
  /** The open text entry was edited (reset when it opens, i.e. takes focus). */
  const edited = useRef(false);
  /** Inside a double-click's event, where vernia-ui resets. */
  const doubleClick = useRef(false);
  /** Inside the event of a step key or a ◂ ▸ button: its size. */
  const stepping = useRef<StepSize | null>(null);
  const spec = numberSpec(p);
  return (
    <span
      ref={root}
      className={`sb-num nokey${p.className ? ` ${p.className}` : ''}`}
      data-testid={p['data-testid']}
      data-value={p.value}
      onFocusCapture={(ev) => {
        if (ev.target instanceof HTMLInputElement) edited.current = false;
      }}
      onInputCapture={() => {
        edited.current = true;
      }}
      onKeyDownCapture={(ev) => {
        stepping.current = keyStep(ev);
      }}
      onKeyDown={() => {
        stepping.current = null;
      }}
      onClickCapture={(ev) => {
        stepping.current = (ev.target as Element).closest('.vn-num-step') ? 'step' : null;
      }}
      onClick={() => {
        stepping.current = null;
      }}
      onDoubleClickCapture={() => {
        doubleClick.current = true;
      }}
      onDoubleClick={() => {
        doubleClick.current = false;
      }}
    >
      <VnNumberField
        label={p.label}
        value={p.value}
        spec={spec}
        disabled={p.disabled}
        invalid={p.invalid}
        track={p.track}
        defaultValue={p.defaultValue}
        onChange={(v) => {
          // vernia-ui commits typed text while its input is still mounted (it clears the typing
          // state and calls onChange in the same handler), so the input marks a typed value; a
          // double-click that closes the entry resets instead
          const typing = !doubleClick.current && !!root.current?.querySelector('[data-typing]');
          if (typing && !edited.current) return;
          if (stepping.current && !dragging.current) {
            p.onChange(steppedValue(p, p.value, v, stepping.current), 'step');
            return;
          }
          // a reset is the one other non-drag change to exactly the (clamped) default
          const how: NumberChange = dragging.current
            ? 'drag'
            : p.defaultValue !== undefined && v === clampValue(spec, p.defaultValue)
              ? 'reset'
              : typing
                ? 'type'
                : 'step';
          p.onChange(v, how);
        }}
        onDragStart={() => {
          dragging.current = true;
          p.onDragStart?.();
        }}
        onDragEnd={(end) => {
          dragging.current = false;
          p.onDragEnd?.(end);
        }}
      />
    </span>
  );
}
