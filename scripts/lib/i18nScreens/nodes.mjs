/** Screens of src/renderer/i18n/nodes.ts; the shape is in index.mjs. */
import { keep, putBack } from './keep.mjs';

export const screens = [
  {
    name: 'node editor: every kind of node',
    root: '.node-editor',
    open: async ({ page }) => {
      await keep(page, ['graph', 'externalNodeRunning', 'denoiseNodeNeedsConsent', 'lutNodeMissing', 'imageNodeMissing']);
      await page.evaluate(() => {
        const store = window.__storeForVerify;
        const { graph } = store.getState();
        const kinds = ['custom', 'blend', 'mask', 'spots', 'image', 'external', 'denoise', 'lut', 'localtone', 'reroute', 'exposure', 'whitebalance'];
        const nodes = kinds.map((kind, i) => ({
          id: `i18n-${kind}`,
          kind,
          position: { x: (i % 6) * 130, y: 180 + Math.floor(i / 6) * 130 },
          // files that are not there: the app itself marks these two as missing
          ...(kind === 'image' ? { image: { path: '/gone/sky.png' } } : {}),
          ...(kind === 'lut' ? { lut: { path: '/gone/film.cube' } } : {}),
          ...(kind === 'exposure' ? { disabled: true } : {}),
        }));
        store.setState({
          graph: { ...graph, nodes: [...graph.nodes, ...nodes] },
          externalNodeRunning: { 'i18n-external': true },
          denoiseNodeNeedsConsent: { 'i18n-denoise': true },
        });
      });
      await page.locator('[data-testid="node-bypass-i18n-whitebalance"]').waitFor({ timeout: 5_000 });
      for (const badge of ['external-node-badge-i18n-lut', 'image-node-missing-i18n-image']) {
        await page.locator(`[data-testid="${badge}"]`).waitFor({ timeout: 5_000 });
      }
    },
    close: ({ page }) => putBack(page),
    ja: [
      '入力 — a.JPG',
      '出力（sRGB）— main',
      '現像',
      '共通ルック: Coast',
      'カスタムシェーダー',
      '外部コマンド',
      '中継点',
      '画像 — sky.png',
      'LUT — film.cube',
      'このノードを無効にする（M）',
      'このノードを有効に戻す（M）',
      '参照しているファイルが見つかりません',
      '参照している .cube ファイルが見つかりません',
      '外部コマンドを実行中です。数秒から数分かかります',
      '整列',
    ],
    same: [/^LUT — film\.cube$/],
  },
  {
    name: 'node editor: a broken path',
    root: '[data-testid="broken-banner"]',
    open: ({ setState }) => setState({ graphBroken: true }),
    close: ({ setState }) => setState({ graphBroken: false }),
    ja: ['入力から出力までの接続が切れているため、補正前の画像を表示しています'],
  },
  {
    name: 'node editor: a selected wire',
    root: '.node-wire-button',
    open: async ({ page }) => {
      await keep(page, ['filmstripSelection', 'compareMode']); // Escape below ends these too
      await page.locator('.react-flow__edge').first().focus();
      await page.keyboard.press('Enter');
    },
    close: async ({ page }) => {
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.activeElement?.blur());
      await putBack(page);
    },
    ja: ['中継点を追加（線のダブルクリックでも可）'],
  },
];
