/** Screens of src/renderer/i18n/filmstrip.ts; the shape is in index.mjs. */
import { keep, putBack } from './keep.mjs';

/** Badges of every kind on the two photos, and a third one whose file is gone. */
async function withBadges({ page }) {
  await keep(page, ['folderEntries']);
  await page.evaluate(() => {
    const store = window.__storeForVerify;
    const [a, b] = store.getState().folderEntries;
    const outputs = [{ name: 'main' }, { name: 'Web', quality: 80, maxDim: 2048, metadata: 'minimal', sharpen: 'low' }];
    store.setState({
      folderEntries: [
        { ...a, hasLook: true, rating: 3, flag: 'pick', outputCount: 2, outputs },
        { ...b, hasLook: true, rating: 1, flag: 'reject', outputCount: 2, outputs },
        { ...b, path: '/gone/c.JPG', name: 'c.JPG', missing: true, hasLook: false, rating: 0, flag: null, outputCount: 1, outputs: undefined },
      ],
    });
  });
  await page.locator('[data-testid="filmstrip-relink-button"]').waitFor({ timeout: 5_000 });
}
const NAMES = [/^[ab]\.JPG$/, /^main$/, /^Web$/];

export const screens = [
  {
    name: 'filmstrip',
    root: '[data-testid="filmstrip-wrap"]',
    open: withBadges,
    close: ({ page }) => putBack(page),
    ja: [
      '2 枚を選択中',
      'すべてのレーティング',
      '除外を隠す',
      '採用のみ',
      '採用',
      '除外',
      'レーティング 3',
      '保存した編集があります',
      'c.JPG — ファイルが見つかりません',
      '再リンク…',
      'フォルダから探す…',
      'プロジェクトから外す',
    ],
    same: NAMES,
  },
  {
    name: 'filmstrip menu',
    root: '[data-testid="filmstrip-cell-menu"]',
    open: ({ page }) => page.locator('button[data-testid="filmstrip-cell"]').first().click({ button: 'right' }),
    close: ({ page }) => page.locator('.filmstrip-popup-backdrop').click({ position: { x: 5, y: 5 } }),
    ja: ['プロジェクトから外す（2 枚）'],
  },
  {
    name: 'filmstrip outputs',
    root: '[data-testid="filmstrip-output-popover"]',
    open: async (c) => {
      await withBadges(c);
      await c.page.locator('[data-testid="filmstrip-output-badge"]').first().hover();
    },
    close: async ({ page }) => {
      await page.mouse.move(5, 5);
      await page.locator('[data-testid="filmstrip-output-popover"]').waitFor({ state: 'detached', timeout: 5_000 });
      await putBack(page);
    },
    ja: ['画質 80 · 2048 px · メタデータ: 最小限 · シャープ: 弱'],
    same: NAMES,
  },
];
