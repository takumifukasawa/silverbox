/** FamilyScopeDialog and SidecarDiffDialog. */
const en = {
  cancel: 'Cancel',
  save: 'Save',
  structural: 'Structural (rarely what you want)',
  structuralTip: 'Graph-shaped structure — rarely what you want to carry along, so these default off',

  diffTitle: 'Sidecar diff — current vs disk',
  diffKeepMine: 'Keep mine',
  diffReload: 'Reload',
  diffClose: 'Close',
  diffEmpty: 'No differences — the in-app graph and the disk content are look-equivalent.',
  diffCompare: 'Compare visually',
  diffStopCompare: 'Stop visual compare',
  diffCompareTip:
    "Split-pane compare: current (left) vs the disk content (right) — the same compare view as the toolbar's Compare button",
};

const ja: typeof en = {
  cancel: 'キャンセル',
  save: '保存',
  structural: 'グラフの構造（通常は不要）',
  structuralTip: '写真ごとに異なる構造です。ほかの写真へ移すことは少ないため、既定では選ばれていません',

  diffTitle: 'サイドカーの差分 — 現在の編集とディスク',
  diffKeepMine: '現在の編集を残す',
  diffReload: '再読み込み',
  diffClose: '閉じる',
  diffEmpty: '差分はありません。現在の編集とディスクの内容は同じ見た目になります。',
  diffCompare: '写真で比較',
  diffStopCompare: '写真での比較を終了',
  diffCompareTip: '現在の編集（左）とディスクの内容（右）を並べて表示します。ツールバーの「比較」と同じ表示です',
};

export const dialogs = { en, ja };
