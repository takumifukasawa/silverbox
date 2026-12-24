/** NodeEditorPanel: node bodies, wires, the editor's own buttons. The nodes' names: ui/nodeText.ts. */
import type { AddableKind, GraphNodeKind } from '../engine/graph/graphDoc';

const en = {
  bypass: 'Bypass this node (M)',
  bypassOff: 'Re-enable this node (M)',
  inspect: 'Inspect this node’s output (⌥-click also works)',
  inspectOff: 'Stop inspecting this node’s output',
  sharedLook: (name: string) => `Shared look: ${name}`,
  sharedLookTip: (name: string) => `Follows the shared look "${name}"`,
  imageMissing: 'referenced file not found',
  lutMissing: 'referenced .cube not found',
  externalRunning: 'External tool running — expect seconds to minutes',
  externalConfirm: 'Confirm to run this external command (see the Inspector)',
  denoiseRunning: 'Denoise running — expect seconds to minutes',
  denoiseConsent: 'Download the denoise model to run this node (see the Inspector)',
  reroute: 'Reroute',
  addReroute: 'Add a reroute point (or double-click the wire)',

  broken: 'input → output path is broken — preview shows the unedited image (pass-through)',
  hint: 'Drag to select · Right-drag to pan',
  fitAll: 'Fit all',
  fitAllTip: 'Fit the whole graph in view (F)',
  fitSelection: 'Fit selection',
  fitSelectionTip: 'Fit the selected nodes in view (F)',
  arrange: 'Arrange',
  arrangeTip: 'Arrange nodes left-to-right (⌘Z to undo)',

  // React Flow's own texts for screen readers; the English is React Flow's
  a11yWire: (from: string, to: string) => `Edge from ${from} to ${to}`,
  a11yNode:
    'Press enter or space to select a node. You can then use the arrow keys to move the node around. Press delete to remove it and escape to cancel.',
  a11yEdge: 'Press enter or space to select an edge. You can then press delete to remove it or escape to cancel.',
};

const ja: typeof en = {
  bypass: 'このノードを無効にする（M）',
  bypassOff: 'このノードを有効に戻す（M）',
  inspect: 'このノードの出力を写真に表示（⌥ クリックでも可）',
  inspectOff: 'このノードの出力の表示を終了',
  sharedLook: (name) => `共通ルック: ${name}`,
  sharedLookTip: (name) => `共通ルック「${name}」に従っています`,
  imageMissing: '参照しているファイルが見つかりません',
  lutMissing: '参照している .cube ファイルが見つかりません',
  externalRunning: '外部コマンドを実行中です。数秒から数分かかります',
  externalConfirm: 'この外部コマンドを実行するには確認が必要です（インスペクターを参照）',
  denoiseRunning: 'ノイズ除去を実行中です。数秒から数分かかります',
  denoiseConsent: 'このノードを使うには、ノイズ除去モデルのダウンロードが必要です（インスペクターを参照）',
  reroute: '中継点',
  addReroute: '中継点を追加（線のダブルクリックでも可）',

  broken: '入力から出力までの接続が切れているため、補正前の画像を表示しています',
  hint: 'ドラッグで選択 · 右ドラッグで移動',
  fitAll: '全体を表示',
  fitAllTip: 'グラフ全体が見えるように表示します（F）',
  fitSelection: '選択を表示',
  fitSelectionTip: '選択中のノードが見えるように表示します（F）',
  arrange: '整列',
  arrangeTip: 'ノードを左から右へ並べます（⌘Z で取り消し）',

  a11yWire: (from, to) => `${from} から ${to} への接続`,
  a11yNode: 'Enter かスペースでノードを選択します。Delete で削除、Esc で選択を解除します。',
  a11yEdge: 'Enter かスペースで接続を選択します。Delete で削除、Esc で選択を解除します。',
};

export const nodes = { en, ja };

/**
 * The node kinds the add menus do not offer; the names of the others are `kinds` in labels.ts.
 * Only the Japanese: in English a node shows the engine's own label (nodeLabel).
 */
export const NODE_NAMES_JA: Record<Exclude<GraphNodeKind, AddableKind>, string> = {
  input: '入力',
  Develop: '現像',
  reroute: '中継点',
};
export const outputNodeNameJa = (output: string) => `出力（sRGB）— ${output}`;
