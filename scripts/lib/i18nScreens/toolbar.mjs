/** The toolbar and its menus: src/renderer/i18n/{toolbar,menus,labels}.ts. */
const closeMenu = ({ page }) => page.locator('.add-node-menu-backdrop').click({ position: { x: 700, y: 700 } });
const NAMES = [/^main( copy)?$/, /^Sunset$/, /^Coast$/, /^[ab]\.JPG$/];
const NO_NOTICES = {
  sidecarHotReloadNotice: null,
  sharedLookHotReloadNotice: null,
  legacySidecarImportNotice: null,
  relinkMismatchNotice: null,
  projectNotice: null,
  sidecarUnreadable: false,
};

/** The scope dialog over a menu: type a name, press the button that opens it. */
const scopeDialog = (menuButton, nameField, button) => ({
  root: '[data-testid="family-scope-dialog"]',
  open: async ({ byId }) => {
    await byId(menuButton).click();
    if (nameField) await byId(nameField).fill('Dusk');
    await byId(button).click();
  },
  close: async (c) => {
    await c.byId('family-scope-cancel').click();
    if (nameField) await c.byId(nameField).fill('');
    await closeMenu(c);
  },
  same: [/^HSL$/, /^HSL: /],
});

export const screens = [
  {
    name: 'toolbar',
    root: '.toolbar',
    open: ({ setState }) => setState(NO_NOTICES),
    ja: ['開く…', '保存', '自動トーン', '切り抜き', '比較', '比較の並べ方', '左右に並べる', 'ワイプ', '比較対象', '補正前', 'ノードを追加', '共通ルック', '書き出し…', '設定…'],
    // an undo label stays in the language it was made in (docs/spec/i18n.md)
    same: [...NAMES, /^\+ LUT…$/, /^(取り消し|やり直し): /],
  },
  {
    name: "the notices' buttons",
    root: '.toolbar-info',
    open: ({ setState }) =>
      setState({
        sidecarHotReloadNotice: { kind: 'pending', message: '1' },
        sharedLookHotReloadNotice: { kind: 'pending', slug: 'coast', message: '2', label: '', lookTextBefore: '', lookTextAfter: '' },
        legacySidecarImportNotice: { imagePath: '', sidecarPath: '', lookPath: '' },
        relinkMismatchNotice: { playlistIndex: 0, newPath: '', message: '3' },
        sidecarUnreadable: true,
      }),
    close: ({ setState }) => setState(NO_NOTICES),
    ja: ['差分を表示', '再読み込み', '反映', 'サイドカーを取り込む', 'このファイルにリンク'],
    same: NAMES,
  },
  {
    name: 'open menu',
    root: '[data-testid="open-menu"]',
    open: ({ byId }) => byId('open-menu-toggle').click(),
    close: closeMenu,
    ja: ['フォルダを開く…', '新規プロジェクト'],
  },
  {
    name: 'add node menu',
    root: '[data-testid="add-node-menu"]',
    open: ({ byId }) => byId('add-node-button').click(),
    close: closeMenu,
    ja: ['露光量', 'トーンカーブ', 'マスク', '出力を複製'],
    same: [/^LUT$/],
  },
  {
    name: 'presets menu',
    root: '[data-testid="presets-menu"]',
    open: ({ byId }) => byId('presets-button').click(),
    close: closeMenu,
    ja: ['適用', '選択中の 2 枚に適用', 'プロジェクトに取り込む', 'ライブラリに取り込む…'],
    same: NAMES,
  },
  { name: 'save preset', ...scopeDialog('presets-button', 'preset-save-name', 'preset-save'), ja: ['プリセットを保存', '基本補正', 'カラーグレーディング', 'キャンセル'] },
  {
    name: 'shared look menu',
    root: '[data-testid="shared-look-menu"]',
    open: ({ byId }) => byId('shared-look-button').click(),
    close: closeMenu,
    ja: ['共通ルックを使う', 'この写真の調整を共通ルックに反映', '作成'],
    same: NAMES,
  },
  { name: 'create shared look', ...scopeDialog('shared-look-button', 'shared-look-create-name', 'shared-look-create'), ja: ['共通ルックを作成', '作成'] },
  { name: 'publish to shared look', ...scopeDialog('shared-look-button', null, 'shared-look-publish'), ja: ['共通ルックに反映', '反映'] },
  {
    name: 'port add menu', // a wire dropped on empty space in the node editor
    root: '[data-testid="port-add-menu"]',
    open: async ({ page }) => {
      const port = await page.locator('.react-flow__handle.source').first().boundingBox();
      const editor = await page.locator('.node-editor').boundingBox();
      await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
      await page.mouse.down();
      await page.mouse.move(editor.x + 60, editor.y + editor.height - 60, { steps: 10 });
      await page.mouse.up();
    },
    close: async ({ page }) => {
      await page.keyboard.press('Escape');
      await page.locator('[data-testid="port-add-menu"]').waitFor({ state: 'detached', timeout: 5_000 });
    },
    ja: ['接続したノードを追加', '露光量'],
    same: [/^LUT$/],
  },
];
