/**
 * ParamRow: one parameter = a label and a NumberField (docs/design/guidelines/inputs.md, spec
 * docs/spec/vernia-ui.md "パラメータの行"). The row keeps the class `param-row` the verify
 * scripts and the inspector's layout look for.
 *
 * - A ranged value shows its bar inside the field; there is no separate slider. A def with a
 *   `gradient` draws it as the field's track (the colour the value moves towards), and
 *   `scale: 'log'` lays the range out logarithmically (Kelvin).
 * - Double-click resets to `defaultValue ?? def.default` as one change: on the field vernia-ui
 *   does it (closing a text entry the first click opened, without committing it); on the label
 *   the row does it. Each double-click lands on one of the two, so it never resets twice.
 *   Backspace / Delete on the focused field reset too.
 * - The label is brighter while the value differs from the default.
 * - What a change commits is paramRowModel.ts `committedValue`: typed numbers and resets are only
 *   clamped, drags and key steps land on the step grid. Showing a row commits nothing, so a saved
 *   value between steps stays as it is until the user changes it. A drag is one run of onChange
 *   calls; the store coalesces a run on one parameter into one undo entry (pushHistory's
 *   coalesceKey), and Escape during a drag restores the value it started from.
 */
import { useRef, type MouseEvent } from 'react';
import type { DragEnd } from 'vernia-ui';
import { NumberField } from './NumberField';
import { clampToDef, committedValue, type ParamDef } from './paramRowModel';

export type { ParamDef };

export type ParamRowProps = {
  def: ParamDef;
  value: number;
  /** The reset target when it is not `def.default` (white balance resets to the image's as-shot). */
  defaultValue?: number;
  /** A committed value, already clamped to the def's range. */
  onChange: (v: number) => void;
  /** On the number field (its wrapper, which survives typing). */
  'data-testid'?: string;
  disabled?: boolean;
  onDragStart?: () => void;
  onDragEnd?: (end: DragEnd) => void;
};

export function ParamRow(p: ParamRowProps) {
  const { def } = p;
  const dragStart = useRef<number | null>(null);
  const resetTo = clampToDef(def, p.defaultValue ?? def.default);
  const changed = p.value !== resetTo;

  const commit = (v: number) => {
    if (Number.isFinite(v) && v !== p.value) p.onChange(v);
  };

  // the field handles a double-click on itself; this covers the rest of the row (the label)
  const resetFromRow = (ev: MouseEvent<HTMLDivElement>) => {
    if (p.disabled || (ev.target as Element).closest('.sb-num')) return;
    commit(resetTo);
  };

  return (
    <div className="param-row sb-param-row" title="Double-click to reset" onDoubleClick={resetFromRow}>
      <span className={`param-label${changed ? ' changed' : ''}`}>{def.label}</span>
      <NumberField
        label={def.label}
        value={p.value}
        step={def.step}
        min={def.min}
        max={def.max}
        precision={def.precision}
        unit={def.unit}
        scale={def.scale}
        track={def.gradient}
        defaultValue={resetTo}
        disabled={p.disabled}
        data-testid={p['data-testid']}
        onChange={(v, how) => commit(committedValue(def, v, how, dragStart.current))}
        onDragStart={() => {
          dragStart.current = p.value;
          p.onDragStart?.();
        }}
        onDragEnd={(end) => {
          dragStart.current = null;
          p.onDragEnd?.(end);
        }}
      />
    </div>
  );
}
