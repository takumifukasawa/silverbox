import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { japaneseVendorTip } from './vendorTips';

it.each([
  ['露光量: decrease', '露光量: 減らす'],
  ['露光量: increase', '露光量: 増やす'],
  ['画質 (read-only)', '画質（変更できません）'],
  ['露光量: a number or an expression in x', '露光量: 数値、または x を使った式'],
  [
    '露光量: drag, or click to type, double-click resets to 0.00EV (dragging: Ctrl largest step, Option smallest, Shift hold speed, Q snap; Cmd+= expression)',
    '露光量: ドラッグで変更、クリックで入力、ダブルクリックで 0.00EV に戻す（ドラッグ中: Ctrl で最大の刻み、Option で最小の刻み、Shift で速さを固定、Q で吸着。Cmd+= で式を入力）',
  ],
  [
    'X: drag, or click to set (dragging: Ctrl largest step, Alt smallest, Shift hold speed, Q snap)',
    'X: ドラッグで変更、クリックで設定（ドラッグ中: Ctrl で最大の刻み、Alt で最小の刻み、Shift で速さを固定、Q で吸着）',
  ],
  [
    'HSL: click, or drag right = on / left = off (T Y 1 P on, F N 0 M off)',
    'HSL: クリックで切り替え、右へドラッグでオン、左でオフ（T Y 1 P でオン、F N 0 M でオフ）',
  ],
])('%s', (english, japanese) => {
  expect(japaneseVendorTip(english)).toBe(japanese);
});

it("leaves the app's own texts alone, and its own result", () => {
  expect(japaneseVendorTip('Double-click to reset')).toBeNull();
  expect(japaneseVendorTip('露光量: 減らす')).toBeNull();
});

it('vernia-ui still writes these forms (a failure here: update FORMS in i18n/vendorTips.ts)', () => {
  const dir = 'node_modules/vernia-ui/dist';
  const code = readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(`${dir}/${f}`, 'utf8')).join('\n');
  for (const part of [
    ': decrease`',
    ': increase`',
    ' (read-only)`',
    ': a number or an expression in x`',
    ': drag, or click to type${',
    ' (dragging: Ctrl largest step, ${',
    ' smallest, Shift hold speed, Q snap; ${',
    ', double-click resets to ${',
    ': click, or drag right = on / left = off (${',
    '"T Y 1 P on, F N 0 M off"',
  ])
    expect(code, part).toContain(part);
});
