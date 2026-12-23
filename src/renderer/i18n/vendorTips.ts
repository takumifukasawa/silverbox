/**
 * Japanese for the texts vernia-ui writes itself, by their form (kit/vendorTips.ts applies them).
 * A text that no longer matches (a vernia-ui update) stays English; vendorTips.test.ts fails then.
 */

/** [vernia-ui's English, Japanese]. The first group is the control's own (already translated) name. */
const FORMS: readonly [RegExp, (name: string, ...rest: (string | undefined)[]) => string][] = [
  [/^(.*): decrease$/, (name) => `${name}: 減らす`],
  [/^(.*): increase$/, (name) => `${name}: 増やす`],
  [/^(.*) \(read-only\)$/, (name) => `${name}（変更できません）`],
  [/^(.*): a number or an expression in x$/, (name) => `${name}: 数値、または x を使った式`],
  [
    /^(.*): drag, or click to (type|set)(?:, double-click resets to (.*?))? \(dragging: Ctrl largest step, (\w+) smallest, Shift hold speed, Q snap(?:; (\w+)\+= expression)?\)$/,
    (name, click, resetTo, alt, command) =>
      `${name}: ドラッグで変更、クリックで${click === 'type' ? '入力' : '設定'}` +
      (resetTo ? `、ダブルクリックで ${resetTo} に戻す` : '') +
      `（ドラッグ中: Ctrl で最大の刻み、${alt} で最小の刻み、Shift で速さを固定、Q で吸着` +
      (command ? `。${command}+= で式を入力` : '') +
      '）',
  ],
  [
    /^(.*): click(, or drag right = on \/ left = off)? \(T Y 1 P on, F N 0 M off\)$/,
    (name, drag) =>
      `${name}: クリックで切り替え${drag ? '、右へドラッグでオン、左でオフ' : ''}（T Y 1 P でオン、F N 0 M でオフ）`,
  ],
];

/** The Japanese for one of vernia-ui's texts; null when it is not one of them. */
export function japaneseVendorTip(english: string): string | null {
  for (const [form, japanese] of FORMS) {
    const m = form.exec(english);
    if (m) return japanese(m[1]!, ...m.slice(2));
  }
  return null;
}
