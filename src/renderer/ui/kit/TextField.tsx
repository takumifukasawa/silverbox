/**
 * TextField: one line of text (docs/design/guidelines/inputs.md "文字"). `numeric` for a number
 * that may be empty (an export's max dimension): NumberField cannot hold an empty value. The name
 * goes to `aria-label`; nothing is written inside the field.
 */
import { forwardRef } from 'react';
import { TextField as VnTextField, type TextFieldProps } from 'vernia-ui/experimental';

export type { TextFieldProps };

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(p, ref) {
  return <VnTextField ref={ref} {...p} />;
});
