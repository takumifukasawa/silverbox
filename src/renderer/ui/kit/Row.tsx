/**
 * Row: a label and one control in the Inspector's label | value grid (docs/design/guidelines/
 * layout.md "行"). ParamRow is a Row around a number; use Row itself for a Select, a Segmented
 * or a read-only value. The classes `param-row` / `param-label` are the ones the verify scripts
 * count and read.
 */
import type { MouseEvent, ReactNode } from 'react';

export type RowProps = {
  label: string;
  children: ReactNode;
  /** The value is away from its default: the label is brighter. */
  changed?: boolean;
  /** Hover text of the whole row. */
  title?: string;
  onDoubleClick?: (ev: MouseEvent<HTMLDivElement>) => void;
};

export function Row({ label, children, changed, title, onDoubleClick }: RowProps) {
  return (
    <div className="param-row" title={title} onDoubleClick={onDoubleClick}>
      <span className={`param-label${changed ? ' changed' : ''}`}>{label}</span>
      {children}
    </div>
  );
}
