/** Filmstrip: cells, badges, the filter and the selection menu. */
const en = {
  selected: (n: number) => `${n} selected`,
  ratingFilter: 'Rating filter',
  ratingFilterTip: 'Show only images rated at least this high (view only — not saved)',
  allRatings: 'All ratings',
  flagFilter: 'Flag filter',
  flagFilterTip: 'Show only picked/non-rejected images (view only — not saved)',
  allFlags: 'All flags',
  hideRejected: 'Hide rejected',
  picksOnly: 'Picks only',

  hasLook: 'Has a saved look',
  outputs: (n: number) => `${n} outputs (virtual copies) — hover/click for names`,
  stars: (n: number) => `${n} star${n === 1 ? '' : 's'}`,
  pick: 'Pick',
  reject: 'Reject',

  notFound: (name: string) => `${name} — file not found`,
  relink: 'Relink…',
  relinkTip: "Locate this photo's new location",
  scanFolder: 'Scan folder…',
  scanFolderTip: 'Scan a folder for this photo (matched by content, not just filename)',
  /** `n`: how many photos of the selection the command takes. */
  remove: (n: number) => `Remove from project${n > 1 ? ` (${n})` : ''}`,
  removeMissingTip:
    "Remove this row from the project's playlist (never deletes the photo file; a look file, if any, stays on disk)",
  removeTip:
    'Never deletes/moves the photo file — a look file, if any, stays on disk (recoverable by re-dropping the photo)',
};

const ja: typeof en = {
  selected: (n) => `${n} 枚を選択中`,
  ratingFilter: 'レーティングで絞り込み',
  ratingFilterTip: 'このレーティング以上の写真だけを表示します（表示だけの切り替えで、保存されません）',
  allRatings: 'すべてのレーティング',
  flagFilter: 'フラグで絞り込み',
  flagFilterTip: '採用した写真だけ、または除外していない写真だけを表示します（表示だけの切り替えで、保存されません）',
  allFlags: 'すべてのフラグ',
  hideRejected: '除外を隠す',
  picksOnly: '採用のみ',

  hasLook: '保存した編集があります',
  outputs: (n) => `出力が ${n} つあります（仮想コピー）。マウスを乗せるかクリックすると名前を表示します`,
  stars: (n) => `レーティング ${n}`,
  pick: '採用',
  reject: '除外',

  notFound: (name) => `${name} — ファイルが見つかりません`,
  relink: '再リンク…',
  relinkTip: 'この写真の移動先を選びます',
  scanFolder: 'フォルダから探す…',
  scanFolderTip: 'フォルダの中からこの写真を探します（ファイル名だけでなく内容で照合します）',
  remove: (n) => `プロジェクトから外す${n > 1 ? `（${n} 枚）` : ''}`,
  removeMissingTip: 'この写真をプロジェクトの一覧から外します。写真のファイルは削除されず、編集のファイルもディスクに残ります',
  removeTip:
    '写真のファイルは削除も移動もされません。編集のファイルもディスクに残り、写真をもう一度ドロップすると元に戻ります',
};

export const filmstrip = { en, ja };
