/** Settings, the dialogs and the panel splitters: src/renderer/i18n/{settings,dialogs,shell}.ts. */
export const screens = [
  {
    name: 'settings',
    root: '[data-testid="settings-dialog"]',
    open: ({ byId }) => byId('settings-button').click(),
    close: ({ byId }) => byId('settings-close-button').click(),
    ja: ['設定', '言語', 'システム', 'サイドカーを自動保存', '基準の露光量', '閉じる'],
    same: [/^English$/, /^日本語$/, /^Sunset$/, /^EV$/, /^px$/],
  },
  {
    name: 'sidecar diff',
    root: '[data-testid="sidecar-diff-dialog"]',
    open: ({ page }) =>
      page.evaluate(() => {
        const store = window.__storeForVerify;
        store.setState({ sidecarDiffDialog: { lines: ['dev: basic.ev 0 → +0.5'], externalGraph: store.getState().graph } });
      }),
    close: ({ byId }) => byId('sidecar-diff-close-button').click(),
    ja: ['サイドカーの差分 — 現在の編集とディスク', '現在の編集を残す', '写真で比較'],
    same: [/^dev: basic\.ev/], // the keys of the file, as the CLI prints them
  },
  {
    name: 'no sidecar diff',
    root: '[data-testid="sidecar-diff-dialog"]',
    open: ({ page }) =>
      page.evaluate(() => {
        const store = window.__storeForVerify;
        store.setState({ sidecarDiffDialog: { lines: [], externalGraph: store.getState().graph } });
      }),
    close: ({ byId }) => byId('sidecar-diff-close-button').click(),
    ja: ['差分はありません。現在の編集とディスクの内容は同じ見た目になります。'],
  },
  { name: 'inspector splitter', root: '[data-testid="inspector-splitter"]', ja: ['ドラッグでインスペクターの幅を変更（ダブルクリックで元に戻す）'] },
  { name: 'node editor bar', root: '[data-testid="node-editor-bar"]', ja: ['▾ ノードを隠す'] },
  {
    name: 'node editor bar, closed',
    root: '[data-testid="node-editor-bar"]',
    open: ({ byId }) => byId('node-editor-toggle').click(),
    close: ({ byId }) => byId('node-editor-toggle').click(),
    ja: ['▸ ノードを表示'],
  },
];
