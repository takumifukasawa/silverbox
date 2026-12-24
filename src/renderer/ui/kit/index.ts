/**
 * The renderer's UI kit (docs/design/silverbox.md "部品"): thin wrappers over vernia-ui, so the
 * app imports one place and a change of vernia-ui's props is fixed here. Raw <button> / <input> /
 * <select> and vernia-ui imports outside this folder fail scripts/check-ui-kit.mjs.
 */
export { Button, IconButton, type ButtonProps, type ButtonVariant, type IconButtonProps } from './Button';
export { Checkbox, Switch, type CheckboxProps } from './Checkbox';
export { Segmented, type SegmentedItem, type SegmentedProps } from './Segmented';
export { TextField, type TextFieldProps } from './TextField';
export { NumberField, type NumberChange, type NumberFieldProps } from './NumberField';
export { Select, type SelectProps } from './Select';
export { Row, type RowProps } from './Row';
export { ParamField, type ParamFieldProps } from './ParamField';
export { ParamRow, type ParamDef, type ParamRowProps } from './ParamRow';
export { Section, type SectionProps } from './Section';
export { Dialog, DialogRow, type DialogProps, type DialogRowProps } from './Dialog';
export { controlOwnsKey } from './keys';
export { installModalKeys, modalBlocksShortcut, useMenuEscape } from './modal';
export { applySilverboxTheme } from './theme';
