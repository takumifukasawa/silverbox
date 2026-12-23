/**
 * Screens of src/renderer/i18n/inspector.ts; the shape is in index.mjs. The Inspector is shown at
 * its minimum width (260 px); a row label or a control that does not fit there throws, in either
 * language.
 *
 * `show` puts the app in the state of one screen (a node that is not wired, so nothing renders
 * anew) and `restore` puts back the graph, the undo history and whatever else it replaced.
 */
const ROOT = '.inspector';
/** Stands for what a command or a file reader reported: that part is never translated. */
const DETAIL = '42';

const show = (c, { node, select, patch, develop, link, state = {} }) =>
  c.page.evaluate(
    ({ node, select, patch, develop, link, state }) => {
      const store = window.__storeForVerify;
      const s = store.getState();
      const kept = { graph: s.graph, selectedNodeId: s.selectedNodeId, undoStack: s.undoStack, graphDirty: s.graphDirty };
      for (const key of Object.keys(state)) kept[key] = s[key];
      window.__i18nKept = kept;
      // of the two Develop nodes (one per output), the one linked to the shared look
      const target = node ? null : (s.graph.nodes.find((n) => n.kind === select && n.link) ?? s.graph.nodes.find((n) => n.kind === select));
      const nodes = s.graph.nodes.map((n) =>
        n === target
          ? { ...n, ...patch, ...(develop && { develop: { ...n.develop, ...develop } }), ...(link && { link: { ...n.link, ...link } }) }
          : n
      );
      if (node) nodes.push({ id: 'i18n', position: { x: 0, y: 300 }, ...node });
      const selected = node ? 'i18n' : (target?.id ?? null);
      store.setState({ graph: { ...s.graph, nodes }, selectedNodeId: selected, ...state });
      document.querySelector('.inspector').style.flexBasis = '260px';
    },
    { node, select, patch, develop, link, state }
  );

const restore = (c) =>
  c.page.evaluate(() => {
    window.__storeForVerify.setState(window.__i18nKept);
    delete window.__i18nKept;
    document.querySelector('.inspector').style.flexBasis = '';
  });

/** Texts cut or pushed out at 260 px. */
const assertFits = async (c, name) => {
  const wrong = await c.page.evaluate((root) => {
    const panel = document.querySelector(root);
    const right = panel.getBoundingClientRect().left + panel.clientWidth;
    const cut = [...panel.querySelectorAll('.param-label')].filter((el) => el.scrollWidth > el.clientWidth);
    const out = [...panel.querySelectorAll('button, .sb-num, select, input, [role="radio"], .inspector-section-header, .family-fork-badge')].filter(
      (el) => !el.closest('.shader-editor') && el.getBoundingClientRect().right > right + 0.5
    );
    return [...cut, ...out].map((el) => el.textContent || el.getAttribute('aria-label'));
  }, ROOT);
  if (wrong.length > 0) throw new Error(`${name}: does not fit the Inspector at 260 px: ${JSON.stringify(wrong)}`);
};

const screen = (name, setup, ja, { same = [], after, before } = {}) => ({
  name: `inspector: ${name}`,
  root: ROOT,
  open: async (c) => {
    await show(c, setup);
    await after?.(c);
    await c.page.waitForTimeout(50); // the render after the state change
    await assertFits(c, name);
  },
  close: async (c) => {
    await before?.(c);
    await restore(c);
  },
  ja,
  same,
});

const op = (kind, ja, same) => screen(kind, { node: { kind, params: {} } }, ja, { same });
const mask = (shape) => ({ node: { kind: 'mask', mask: { shapes: [shape] } } });
const wheel = { hue: 0, sat: 0, lum: 0 };
const line = [[0, 0], [255, 255]];
const REGION_CURVE = {
  rgb: line, r: line, g: line, b: line,
  parametric: { highlights: -100, lights: 40, darks: -40, shadows: 100, shadowSplit: 15, midtoneSplit: 50, highlightSplit: 85 },
};

/** The History section over this timeline, opened (it starts closed) and closed again. */
const history = (name, undoStack, ja) => {
  const toggle = (c) => c.page.locator('.inspector-section', { has: c.page.locator('.history-list') }).locator('.inspector-section-header').click();
  return screen(`history, ${name}`, { select: null, state: { undoStack } }, ja, {
    same: [/^Label \d/, /^b\.JPG$/], // an undo label stays in the language it was made in (docs/spec/i18n.md)
    after: async (c) => {
      await c.page.locator('.inspector-section-header').last().click();
      await c.byId('history-list').waitFor({ timeout: 5_000 });
    },
    before: toggle,
  });
};
const entry = (seq, rest) => ({ seq, at: 0, kind: 'rating', label: `Label ${seq}`, target: '/b.JPG', before: 0, after: 1, ...rest });

/** Names every language writes in Latin letters. */
const DEVELOP_SAME = [/^HSL$/, /^RGB$/];
const LUT_SAME = [/^LUT$/, /^sRGB$/, /^Rec\.709$/];

export const screens = [
  screen('nothing selected', { select: null }, ['ノードを選択すると、ここで編集できます。', '履歴']),
  history('empty', { undo: [], redo: [] }, ['履歴', '最初の状態', '一番古い履歴より前の状態です']),
  history(
    'entries of another photo and of several, one undone',
    { undo: [entry(1), entry(2, { kind: 'sync', targets: ['/a.JPG', '/b.JPG'], before: {}, after: {} })], redo: [entry(3)] },
    ['最初の状態', '2 枚', 'Label 1（b.JPG）', 'Label 2（2 枚）', 'Label 3（b.JPG）']
  ),

  screen(
    'develop',
    { select: 'Develop', develop: { bw: { enabled: true, mix: [0, 0, 0, 0, 0, 0, 0, 0] }, grading: { shadows: wheel, midtones: wheel, highlights: wheel, global: wheel, blending: 50, balance: 0 } } },
    [
      '現像', '現像をリセット', '共通ルック: Coast', '共通ルックにリセット', '共通ルックから外す',
      'プロファイル', '種類', '内蔵', '適用量', 'ベーストーン', 'なし', '基本補正', 'スポイト', '色温度', '色かぶり補正',
      '露光量', 'コントラスト', 'ハイライト', 'シャドウ', '白レベル', '黒レベル', '彩度', '自然な彩度', 'トーンカーブ',
      '点をダブルクリックで削除', '範囲', 'ライト', 'ダーク', 'シャドウの分割点', '中間調の分割点', 'ハイライトの分割点', '色相', '輝度', 'レッド', '白黒に変換', 'カラーグレーディング', '中間調', 'ブレンド',
      'ディテール', 'シャープ', '半径', 'マスク', 'ノイズ軽減', '輝度コントラスト', 'カラーの滑らかさ', '効果', 'かすみの除去',
      '明瞭度', 'テクスチャ', '粒子', '周辺光量補正', '中心点',
    ],
    { same: DEVELOP_SAME }
  ),
  screen(
    'develop, every family edited on this photo, picking white balance',
    { select: 'Develop', link: { follows: [] }, state: { wbPicking: true } },
    ['この写真だけ個別調整中', '合わせる', '写真をクリック…'],
    { same: DEVELOP_SAME, after: (c) => c.page.locator('.family-fork-badge').first().waitFor({ timeout: 5_000 }) }
  ),
  screen(
    'develop, a DCP with a tone curve under a base tone, the list open',
    {
      select: 'Develop',
      develop: { profile: { amount: 100, source: 'dcp', dcpPath: '', baseTone: 'agx' } },
      state: { dcpHasToneCurve: true, dcpProfileStatus: 'ready' },
    },
    ['DCP ファイルを選択…', '未選択', 'なし'],
    {
      same: [...DEVELOP_SAME, /^(Reinhard|Sigmoid|AgX|AgX Punchy|ACES)$/],
      after: (c) => c.byId('base-tone-select').click(),
      // not Escape: that also leaves the compare view the toolbar's screen needs
      before: (c) => c.page.locator('.add-node-menu-backdrop').click({ position: { x: 5, y: 5 } }),
    }
  ),
  screen(
    'develop, a DCP that cannot be read',
    {
      select: 'Develop',
      develop: { profile: { amount: 100, source: 'dcp', dcpPath: `/${DETAIL}`, baseTone: 'none' } },
      state: { dcpProfileStatus: 'error', dcpProfileError: DETAIL },
    },
    [`読み込めません: ${DETAIL}`],
    { same: DEVELOP_SAME }
  ),
  screen(
    'develop, a DCP being read',
    {
      select: 'Develop',
      develop: { profile: { amount: 100, source: 'dcp', dcpPath: `/${DETAIL}`, baseTone: 'none' } },
      state: { dcpProfileStatus: 'loading' },
    },
    ['読み込み中…'],
    { same: DEVELOP_SAME }
  ),
  screen(
    'develop, the Region sliders moved',
    { select: 'Develop', develop: { toneCurve: REGION_CURVE } },
    ['範囲', 'ハイライト', 'ライト', 'ダーク', 'シャドウ', 'シャドウの分割点', '中間調の分割点', 'ハイライトの分割点'],
    { same: DEVELOP_SAME, after: (c) => c.byId('curve-points-line').waitFor({ state: 'attached', timeout: 5_000 }) }
  ),
  screen(
    'develop, dragging a curve point',
    { select: 'Develop' },
    ['入力 128 / 出力 255'],
    {
      same: DEVELOP_SAME,
      after: async ({ page, byId }) => {
        await byId('curve-editor').scrollIntoViewIfNeeded();
        const box = await byId('curve-editor').boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2, box.y - 5, { steps: 3 });
      },
      before: ({ page }) => page.mouse.up(),
    }
  ),

  op('exposure', ['露光量', '露光量（EV）']),
  op('whitebalance', ['ホワイトバランス', '色温度', '色かぶり補正']),
  op('contrast', ['コントラスト']),
  op('tonecurve', ['トーンカーブ', 'シャドウ', 'ダーク', 'ライト', 'ハイライト']),
  op('saturation', ['彩度']),
  op('vibrance', ['自然な彩度']),
  op('brightness', ['明るさ']),

  screen(
    'custom shader',
    {
      node: {
        kind: 'custom',
        shader: {
          code: { src: 'fn shade() {}', lastValidSrc: 'fn shade() {}' },
          params: [{ name: 'gain', min: 0, max: 1, default: 0, value: 0 }],
        },
      },
    },
    ['カスタムシェーダー — i18n', 'パラメータ', 'gain を削除', 'パラメータ名', '最小値', '+ 追加', 'コンパイル済み ✓'],
    // the parameter's own name; the code in the editor
    { same: [/^gain$/, /^(fn|shade)/], after: (c) => c.page.locator('.shader-editor .view-lines').waitFor({ timeout: 15_000 }) }
  ),
  screen('blend', { node: { kind: 'blend', params: {} } }, ['合成', 'モード', '通常', '比較（暗）', '混合（a → b）']),
  screen('blend, a mode of a newer version', { node: { kind: 'blend', params: {}, blendMode: '4x' } }, ['4x（不明。「通常」で表示）']),

  screen('radial mask', mask({ type: 'radial', cx: 0.5, cy: 0.5, radius: 0.3, feather: 0.5, invert: false }), ['マスク', '円形', '線形', 'カラー範囲', '中心 X', '半径', 'ぼかし', '反転']),
  screen('linear mask', mask({ type: 'linear', x0: 0, y0: 0, x1: 1, y1: 1, feather: 0.5, invert: false }), ['始点 X', '終点 Y']),
  screen(
    'color key mask',
    mask({ type: 'colorKey', hue: 0, hueRange: 30, sat: 0.5, satRange: 0.5, lum: 0.5, lumRange: 0.5, softness: 0.2, invert: false }),
    ['スポイト', '色相', '色相の範囲', '彩度の範囲', '輝度の範囲', '境界のぼかし']
  ),

  screen(
    'spots and dust sets',
    {
      node: { kind: 'spots', spots: { spots: [{ dx: 0.5, dy: 0.5, sx: 0.6, sy: 0.6, radius: 0.02, feather: 0.5 }] } },
      state: { selectedSpotIndex: 0, repairSheets: [{ slug: 'dust', name: 'Dust 1', createdAt: '' }] },
    },
    ['スポット修正', 'スポット', '1 個（最大 32 個）', 'スポット 1 / 1', '半径', 'ぼかし', 'すべて削除', 'ゴミ取りセット', 'セット名', '保存', '適用', '削除', '読み出し枠を持つ RAW 写真でのみ保存できます'],
    { same: [/^Dust 1$/] }
  ),

  screen('image', { node: { kind: 'image', image: { path: '' } } }, ['画像', '参照ファイル', 'ファイル', '未選択', '選択…']),
  screen(
    'image, the file is gone',
    { node: { kind: 'image', image: { path: `/${DETAIL}` } }, state: { imageNodeMissing: {} } },
    ['ファイルが見つかりません。元の場所に戻すか選び直すまで、グレー一色で表示します。'],
    { after: (c) => c.byId('image-node-missing-notice').waitFor({ timeout: 10_000 }) }
  ),
  screen(
    'external command',
    {
      node: { kind: 'external', external: { command: '', encoded: true } },
      state: { externalNodeNeedsConfirm: { i18n: DETAIL }, externalNodeRunning: { i18n: true }, externalNodeErrors: { i18n: DETAIL } },
    },
    ['外部コマンド', 'コマンド', 'sRGB で受け渡し', '実行の確認', '外部コマンドを実行', '外部コマンドを実行中…', 'コピー', `失敗しました。成功するまで入力をそのまま表示します: ${DETAIL}`],
    { same: [/^gmic \{in\}/] } // an example command
  ),
  screen('external command, linear', { node: { kind: 'external', external: { command: '', encoded: false } } }, ['sRGB で受け渡し'], { same: [/^gmic \{in\}/] }),
  screen(
    'denoise',
    {
      node: { kind: 'denoise', denoise: { strength: 0 } },
      state: { denoiseNodeNeedsConsent: { i18n: true }, denoiseNodeRunning: { i18n: true }, denoiseNodeErrors: { i18n: DETAIL } },
    },
    ['ノイズ除去', '強さ', 'モデルのダウンロード', 'ノイズを除去中…']
  ),
  screen('lut', { node: { kind: 'lut', lut: { path: '', inputSpace: 'srgb', amount: 1 } } }, ['参照ファイル', '未選択', '入力色空間', '適用量', '選択…'], { same: LUT_SAME }),
  screen(
    'lut, the file is gone',
    { node: { kind: 'lut', lut: { path: `/${DETAIL}`, inputSpace: 'srgb', amount: 1 } }, state: { lutNodeMissing: {} } },
    ['ファイルが見つかりません。元の場所に戻すか選び直すまで、元の色のまま表示します。'],
    { same: LUT_SAME, after: (c) => c.byId('lut-node-missing-notice').waitFor({ timeout: 10_000 }) }
  ),
  screen('local tone', { node: { kind: 'localtone' } }, ['ローカルトーン（試験中）', 'シャドウ', 'ハイライト', '詳細', '局所の半径', '適用量'], { same: [/^px$/] }),

  screen('input', { select: 'input' }, ['入力', 'レンズ補正', 'プロファイル補正（内蔵）', 'ゆがみ', '色収差（赤）', '色収差（青）', '周辺光量補正'], {
    same: [/\dmm|F\d/], // the lens the photo names
  }),
  screen(
    'output',
    { select: 'output', patch: { export: { quality: 90, maxDim: null, metadata: 'all', colorSpace: 'adobergb', sharpen: 'none' } } },
    ['出力', '名前', '書き出し設定の上書き', '画質', '長辺', '元のサイズ', 'メタデータ', 'すべて', '最小限', '色空間', 'シャープ', 'なし', '標準'],
    { same: [/^main( copy)?$/, /^sRGB$/, /^Display P3$/, /^Adobe RGB \(1998\) compatible$/] }
  ),
  screen('reroute', { node: { kind: 'reroute' } }, ['中継点', '入力をそのまま次へ渡します。']),
];
