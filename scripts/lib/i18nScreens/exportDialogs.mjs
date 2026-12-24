/** Screens of src/renderer/i18n/exportDialogs.ts; the shape is in index.mjs. */
import { keep, putBack } from './keep.mjs';

const KEYS = [
  'graph',
  'graphDirty',
  'filmstripSelection',
  'exportDialogOpen',
  'batchExport',
  'exportStatus',
  'exportError',
  'exportInfo',
  'exportBatchInfo',
  'exportWarnings',
  'exportLutInfo',
];

/** The name of a color space is the same in every language. */
const ADOBE_RGB = /^Adobe RGB \(1998\) compatible$/;

/** The dialog in one state; `partial` are keys of the store, `then` works on the open dialog. */
const dialog = (name, partial, { then, ...rest }) => ({
  name: `export: ${name}`,
  root: '[data-testid="export-dialog"]',
  open: async (c) => {
    await keep(c.page, KEYS);
    await c.setState({ ...partial, exportDialogOpen: true });
    await c.byId('export-dialog').waitFor({ timeout: 5_000 });
    await then?.(c);
  },
  close: async ({ page, byId }) => {
    await putBack(page);
    await byId('export-dialog').waitFor({ state: 'detached', timeout: 5_000 });
  },
  ...rest,
  same: [/^main( copy)?$/, /^JPEG$/, /^PNG$/, /^sRGB$/, /^Display P3$/, ADOBE_RGB, ...(rest.same ?? [])],
});
const ONE = { filmstripSelection: [], batchExport: null };

/** The first output gets settings of its own. */
const withOverrides = ({ page }) =>
  page.evaluate(() => {
    const store = window.__storeForVerify;
    const { graph } = store.getState();
    const first = graph.nodes.find((n) => n.kind === 'output');
    const own = { quality: 80, maxDim: null, metadata: 'minimal', colorSpace: 'adobergb', sharpen: 'low' };
    store.setState({ graph: { ...graph, nodes: graph.nodes.map((n) => (n === first ? { ...n, export: own } : n)) } });
  });
const outputWithOwn = async (c) => {
  await withOverrides(c);
  const select = c.byId('export-output-target');
  await select.selectOption(await select.locator('option').first().getAttribute('value'));
};
const running = { running: true, total: 3, completed: 1, currentPath: '/photos/a.JPG', cancelRequested: false, summary: null };
const result = (input, status, over = {}) => ({ input, status, outputs: [], warnings: [], error: null, ...over });
const summary = {
  total: 4,
  succeeded: 1,
  warned: 1,
  failed: 1,
  skipped: 1,
  cancelled: false,
  restoreError: 'ENOENT',
  results: [
    result('/p/a.JPG', 'ok', { outputs: ['/out/a.jpg'] }),
    result('/q/a.JPG', 'warning', { outputs: ['/out/a-1.jpg'], warnings: ['1'] }),
    result('/p/b.JPG', 'failed', { error: 'no output named "web"' }),
    result('/p/c.JPG', 'skipped'),
  ],
};

export const screens = [
  dialog('one photo', ONE, {
    then: outputWithOwn,
    ja: ['書き出し', '画質', '長辺', 'メタデータ', '色空間', 'シャープ', '元のサイズ', '最小限', '弱', '→ 80（出力の設定）', '→ 最小限（出力の設定）', '→ 元のサイズ（出力の設定）', '→ Adobe RGB (1998) compatible（出力の設定）', '解除', 'すべての出力', 'プリセット名', 'プリセットを保存', '閉じる'],
  }),
  dialog('all outputs, done', { ...ONE, exportBatchInfo: { count: 2 }, exportWarnings: ['1'], exportLutInfo: { count: 4, paths: [], skipped: ['dev-1: custom shader node (no CPU reference)'] } }, {
    then: async (c) => {
      await withOverrides(c);
      await c.byId('export-output-target').selectOption('all');
    },
    ja: ['各出力で使う値（→ は出力の設定）', '2 ファイルを書き出しました', 'LUT: 4 ファイルを書き出しました', 'LUT に含まれないもの: dev-1: カスタムシェーダーのノード', '警告 1 件'],
    same: [/^→ $/],
  }),
  dialog('one photo, done', { ...ONE, exportBatchInfo: null, exportInfo: { width: 600, height: 400, bytes: 1048576 } }, { ja: ['600×400（1.0 MB）で書き出しました'] }),
  dialog('working', { ...ONE, exportStatus: 'working' }, { ja: ['書き出し中…'] }),
  dialog('error', { ...ONE, exportStatus: 'error', exportError: 'ENOSPC' }, { ja: ['書き出せませんでした: ENOSPC'], same: [/^ENOSPC$/] }),
  dialog('photos', {}, {
    then: async ({ page, byId }) => {
      await page.locator('[data-testid="batch-export-output"] [data-value="name"]').click();
      await page.locator('[data-testid="batch-export-format"] [data-value="tiff"]').click();
      await byId('batch-export-output-name').fill('');
    },
    ja: ['2 枚を書き出し', '先頭', '名前で指定', '出力の名前', '書き出し先', '各写真のフォルダ', '1 つのフォルダ', '形式', 'TIFF 16 ビット', 'TIFF では使いません', '書き出す出力の名前を入力してください。'],
  }),
  // autosave is off in the script: an unsaved edit is asked about instead of saved
  dialog('photos, unsaved edits', { graphDirty: true }, {
    then: async ({ byId, page }) => {
      await page.locator('[data-testid="batch-export-output"] [data-value="first"]').click();
      await byId('export-run-button').click();
      await byId('batch-export-confirm-save').waitFor({ timeout: 5_000 });
    },
    ja: ['保存して書き出し', 'キャンセル', 'に保存していない編集があります。写真は保存した編集で書き出すため、先に保存が必要です。'],
    same: [/^a\.JPG$/],
  }),
  dialog('photos, refused', { exportStatus: 'working' }, {
    then: async ({ byId }) => {
      await byId('export-run-button').click();
      await byId('batch-export-problem').waitFor({ timeout: 5_000 });
    },
    ja: ['書き出しは始まっていません。', 'ほかの書き出しを実行中です。', 'この状態が解消してから、もう一度書き出してください。'],
  }),
  dialog('photos, running', { batchExport: running }, { ja: ['3 枚を書き出し中', '3 枚中 1 枚が完了', '書き出した写真'], same: [/a\.JPG$/] }),
  dialog('photos, cancelling', { batchExport: { ...running, cancelRequested: true } }, { ja: ['キャンセル中…'], same: [/a\.JPG$/] }),
  dialog('photos, going back', { batchExport: { ...running, completed: 3, currentPath: null } }, { ja: ['開いていた写真に戻っています…'] }),
  dialog('photos, result', { batchExport: { running: false, total: 4, completed: 4, currentPath: null, cancelRequested: false, summary } }, {
    ja: ['書き出し完了', '完了 1 枚', '警告付きで完了 1 枚', '失敗 1 枚', '未実行 1 枚', 'フォルダ: /q', '「web」という名前の出力がありません'],
    same: [/[abc]\.JPG$/, /^a(-1)?\.jpg$/, /^ENOENT$/],
  }),
];
