/**
 * Select: the OS <select> in the kit's look (docs/design/silverbox.md "共通の規則からの差分").
 * vernia-ui has no menu part yet, and the native one already handles keys and placement at the
 * screen edge; Playwright's selectOption keeps working on it. Options are plain <option>
 * children. Replace it when vernia-ui ships a menu.
 */
import { forwardRef, type SelectHTMLAttributes } from 'react';

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size' | 'multiple'>;

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ className, ...rest }, ref) {
  return <select ref={ref} className={`sb-select${className ? ` ${className}` : ''}`} {...rest} />;
});
