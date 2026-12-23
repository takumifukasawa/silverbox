/**
 * ParamField: a parameter's number field on its own, for a place without a label (a grading
 * wheel's luminance, an export override's quality). ParamRow is a label around it.
 *
 * - What a change commits is paramRowModel.ts `committedValue`: typed numbers and resets are only
 *   clamped, drags and key steps land on the step grid. Showing a field commits nothing, so a
 *   saved value between steps stays as it is until the user changes it, and onChange never
 *   reports the value it already has.
 * - `how` tells a drag from a typed value or a reset, for the callers whose undo entries differ.
 *   A drag is one run of onChange calls; the store coalesces a run on one key into one undo entry
 *   (pushHistory's coalesceKey), and Escape during a drag restores the value it started from.
 */
import { useRef } from 'react';
import type { DragEnd } from 'vernia-ui';
import { NumberField } from './NumberField';
import { clampToDef, committedValue, type NumberChange, type ParamDef } from './paramRowModel';

export type ParamFieldProps = {
  /** `def.label` is the field's accessible name. */
  def: ParamDef;
  value: number;
  /** The reset target when it is not `def.default` (white balance resets to the image's as-shot). */
  defaultValue?: number;
  /** A committed value, already clamped to the def's range. */
  onChange: (v: number, how: NumberChange) => void;
  /** On the number field (its wrapper, which survives typing). */
  'data-testid'?: string;
  disabled?: boolean;
  className?: string;
  onDragStart?: () => void;
  onDragEnd?: (end: DragEnd) => void;
};

/** The value a reset commits; undefined when the parameter has no default. */
export function resetValue(p: Pick<ParamFieldProps, 'def' | 'defaultValue'>): number | undefined {
  const v = p.defaultValue ?? p.def.default;
  return v === undefined ? undefined : clampToDef(p.def, v);
}

export function ParamField(p: ParamFieldProps) {
  const { def } = p;
  const dragStart = useRef<number | null>(null);
  return (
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
      defaultValue={resetValue(p)}
      disabled={p.disabled}
      className={p.className}
      data-testid={p['data-testid']}
      onChange={(raw, how) => {
        const v = committedValue(def, raw, how, dragStart.current);
        if (Number.isFinite(v) && v !== p.value) p.onChange(v, how);
      }}
      onDragStart={() => {
        dragStart.current = p.value;
        p.onDragStart?.();
      }}
      onDragEnd={(end) => {
        dragStart.current = null;
        p.onDragEnd?.(end);
      }}
    />
  );
}
