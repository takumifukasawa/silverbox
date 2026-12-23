/**
 * ParamRow: one parameter = a label and a number field (docs/design/guidelines/inputs.md, spec
 * docs/spec/vernia-ui.md "パラメータの行"); what a change commits is ParamField.tsx.
 *
 * - A ranged value shows its bar inside the field; there is no separate slider. A def with a
 *   `gradient` draws it as the field's track (the colour the value moves towards), and
 *   `scale: 'log'` lays the range out logarithmically (Kelvin).
 * - Double-click resets to `defaultValue ?? def.default` as one change: on the field vernia-ui
 *   does it (closing a text entry the first click opened, without committing it); on the label
 *   the row does it. Each double-click lands on one of the two, so it never resets twice.
 *   Backspace / Delete on the focused field reset too.
 * - The label is brighter while the value differs from the default.
 */
import type { MouseEvent } from 'react';
import { useText } from '../../i18n';
import { ParamField, resetValue, type ParamFieldProps } from './ParamField';
import type { ParamDef } from './paramRowModel';
import { Row } from './Row';

export type { ParamDef };

export type ParamRowProps = Omit<ParamFieldProps, 'className'> & {
  /** Hover text; default: that a double-click resets. */
  title?: string;
};

export function ParamRow({ title, ...p }: ParamRowProps) {
  const t = useText('kit');
  const resetTo = resetValue(p);
  const hasDefault = resetTo !== undefined;

  // the field handles a double-click on itself; this covers the rest of the row (the label)
  const resetFromRow = (ev: MouseEvent<HTMLDivElement>) => {
    if (!hasDefault || p.disabled || p.value === resetTo || (ev.target as Element).closest('.sb-num')) return;
    p.onChange(resetTo, 'reset');
  };

  return (
    <Row
      label={p.def.label}
      changed={hasDefault && p.value !== resetTo}
      title={title ?? (hasDefault ? t.resetTip : undefined)}
      onDoubleClick={resetFromRow}
    >
      <ParamField {...p} />
    </Row>
  );
}
