/**
 * Screens of src/renderer/i18n/notices.ts; the shape is in index.mjs. Each one makes the store
 * write its text in the language shown: a text made before a switch keeps its language. The rest
 * of the file is checked in src/renderer/store/appStore.notices.test.ts.
 */
const NAMES = [/^main( copy)?$/, /^Coast$/, /^[ab]\.JPG$/];

/** Calls the store like the UI does; `action` runs in the page with (store state, Develop node id). */
const act = (action) => ({ page }) =>
  page.evaluate(`(async () => {
    const s = window.__storeForVerify.getState();
    await (${action})(s, s.graph.nodes.find((n) => n.develop).id);
  })()`);
const clear = ({ setState }) => setState({ projectNotice: null, connectNotice: null });

const projectNotice = (name, action, ja) => ({ name, root: '[data-testid="project-notice"]', open: act(action), close: clear, ja: [ja] });

export const screens = [
  {
    name: 'undo label',
    root: '[data-testid="undo-button"]',
    open: act((s) => s.addOpNode('vibrance')),
    ja: ['取り消し: 自然な彩度のノードを追加（⌘Z）'],
    same: NAMES,
  },
  {
    name: 'refused connection',
    root: '[data-testid="reject-banner"]',
    open: act((s, dev) => s.connectEdge(dev, dev)),
    close: clear,
    ja: ['ノードのつながりが循環しています'],
  },
  projectNotice('notice: done', (s) => s.publishSharedLookToLibrary('Coast'), '「Coast」をライブラリに反映しました'),
  projectNotice('notice: refused', (s) => s.saveRepairSheet('Sensor'), 'ゴミ取りセットは、読み出し枠を持つ RAW 写真からのみ保存できます'),
];
