/** Screens of src/renderer/i18n/canvas.ts; the shape is in index.mjs. */
import { chooseSegment } from '../ui.mjs';
import { keep, putBack } from './keep.mjs';

/** A state of the canvas that a few keys of the store make. */
const state = (name, partial, rest) => ({
  name: `canvas: ${name}`,
  root: '.canvas-view',
  open: async ({ page, setState }) => {
    await keep(page, Object.keys(partial));
    await setState(partial);
  },
  close: ({ page }) => putBack(page),
  ...rest,
  same: [/^A\/B$/, ...(rest.same ?? [])],
});

export const screens = [
  state('compare', { compareMode: true, compareOutputId: null }, { ja: ['現在', '補正前', '白黒表示', '全体表示', '波形', 'ベクトル', 'スコープ'] }),
  {
    ...state('compare, wipe', { compareMode: true, compareOutputId: null }, { ja: ['現在', '補正前', 'ワイプの位置'] }),
    open: async ({ page, byId, setState }) => {
      await keep(page, ['compareMode', 'compareOutputId']);
      await setState({ compareMode: true, compareOutputId: null });
      await chooseSegment(byId('compare-layout'), 'wipe');
      await byId('wipe-divider').waitFor({ timeout: 5_000 });
    },
    close: async ({ page, byId }) => {
      await chooseSegment(byId('compare-layout'), 'split');
      await putBack(page);
    },
  },
  {
    ...state('soft proof', {}, { ja: ['プルーフ: Display P3', '色域警告', 'プルーフの色空間に収まらない画素をマゼンタで塗ります'] }),
    open: async ({ page, byId, setState }) => {
      await keep(page, ['compareMode', 'grayscaleView']);
      await setState({ compareMode: false, grayscaleView: false });
      await byId('proof-space').selectOption('p3');
      await byId('proof-gamut-warning').waitFor({ timeout: 5_000 });
    },
    close: async ({ page, byId }) => {
      await byId('proof-space').selectOption('');
      await putBack(page);
    },
  },
  state('before', { compareMode: false, showBefore: true }, { ja: ['補正前'] }),
  {
    ...state('inspecting a node', { inspectNodeId: null }, { ja: ['ノードの出力を表示中: 現像', 'ノードの出力の表示を終了（Esc）'] }),
    open: async ({ page }) => {
      await keep(page, ['inspectNodeId', 'compareMode']);
      await page.evaluate(() => {
        const { graph, setInspectNode } = window.__storeForVerify.getState();
        setInspectNode(graph.nodes.find((n) => n.kind === 'Develop').id);
      });
      await page.locator('[data-testid="inspect-badge"]').waitFor({ timeout: 5_000 });
    },
  },
  state('crop', { compareMode: false, cropMode: true }, { ja: ['角度', '垂直方向', '水平方向', '縦横比', '元画像', '左に 90° 回転', '左右反転', '⌥ = 中心から拡大・縮小', '完了'] }),
  state('spots', { compareMode: false, spotMode: true, selectedSpotIndex: null }, { ja: ['ブラシの半径'] }),
  {
    ...state('a selected spot', {}, { ja: ['スポットの半径'] }),
    open: async ({ page }) => {
      await keep(page, ['compareMode', 'spotMode', 'selectedSpotIndex', 'selectedNodeId', 'graph']);
      await page.evaluate(() => {
        const store = window.__storeForVerify;
        const { graph, activeOutputId } = store.getState();
        const shown = activeOutputId ?? graph.nodes.find((n) => n.kind === 'output').id;
        const output = graph.edges.find((e) => e.target === shown);
        const spot = { dx: 0.5, dy: 0.5, sx: 0.6, sy: 0.5, radius: 0.03, feather: 0.5 };
        const node = { id: 'spots-i18n', kind: 'spots', position: { x: 0, y: 0 }, spots: { spots: [spot] } };
        const edges = graph.edges.flatMap((e) =>
          e === output ? [{ id: 'i18n-1', source: e.source, target: node.id }, { id: 'i18n-2', source: node.id, target: e.target }] : [e]
        );
        store.setState({
          graph: { ...graph, nodes: [...graph.nodes, node], edges },
          compareMode: false,
          spotMode: true,
          selectedNodeId: node.id,
        });
      });
      // a change of the selected node clears the chosen spot
      await page.evaluate(() => window.__storeForVerify.setState({ selectedSpotIndex: 0 }));
    },
  },
  state('no photo', { imageStatus: 'idle' }, { ja: ['RAW か JPEG のファイルを開いて始めます（⌘O または「開く…」ボタン）'] }),
  state('opening a RAW', { imageStatus: 'loading', fileName: 'a.ARW' }, { ja: ['RAW を読み込み中…'] }),
  state('opening a JPEG', { imageStatus: 'loading' }, { ja: ['読み込み中…'] }),
  state('decode error', { imageStatus: 'error', imageError: 'ENOENT' }, { ja: ['画像を読み込めませんでした: ENOENT'] }),
];
