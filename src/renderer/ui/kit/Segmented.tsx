/**
 * Segmented: 2-4 mutually exclusive choices as a strip of tabs (docs/design/guidelines/inputs.md
 * "選択肢"); five or more go in a Select. Each item may carry its own `data-testid` (it lands on
 * the item's button, next to `data-value`, the item's id); the strip's `data-testid` lands on the strip. The chosen item has
 * aria-checked="true".
 */
import { Segmented as VnSegmented, type SegmentedItem, type SegmentedProps } from 'vernia-ui';

export type { SegmentedItem, SegmentedProps };

export function Segmented(p: SegmentedProps) {
  return <VnSegmented {...p} items={p.items.map((item) => ({ ...item, 'data-value': item.id }))} />;
}
