/**
 * Button and IconButton: vernia-ui's (`vernia-ui/experimental`), one control height, no size prop
 * (docs/design/guidelines/inputs.md "ボタン"). `variant`: default / primary (one per group) /
 * danger / ghost / link. `aria-pressed` makes a mode toggle (an accent line under the box). `tip`
 * is the hover text; IconButton's `label` is its accessible name and tip. data-testid and
 * disabled pass through to the <button>.
 */
import { forwardRef } from 'react';
import {
  Button as VnButton,
  IconButton as VnIconButton,
  type ButtonProps,
  type ButtonVariant,
  type IconButtonProps,
} from 'vernia-ui/experimental';

export type { ButtonProps, ButtonVariant, IconButtonProps };

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ type = 'button', ...rest }, ref) {
  return <VnButton ref={ref} type={type} {...rest} />;
});

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { type = 'button', ...rest },
  ref
) {
  return <VnIconButton ref={ref} type={type} {...rest} />;
});
