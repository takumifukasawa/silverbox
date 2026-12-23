/** SettingsDialog. */
const en = {
  title: 'Settings',
  close: 'Close',
  language: 'Language',
  languageTip: 'The language of every label, menu and message; System follows the OS',
  languageSystem: 'System',
  autosave: 'Autosave sidecar',
  autosaveTip: 'Saves the edits 1 second after the last change, while an image is open',
  rawPreset: 'Preset on RAW open',
  rawPresetTip:
    'Applied to a RAW with no saved edits, from the next open; also what Reset and the CLI start from. Edited photos keep their look',
  rawPresetNone: 'None (neutral)',
  rawPresetMissing: (slug: string) => `${slug} (missing)`,
  baselineExposure: 'Baseline exposure',
  baselineExposureTip: 'Exposure added to every RAW before the develop settings; applies at once to the open image',
  previewLongEdge: 'Preview long edge',
  previewLongEdgeTip:
    'Size of the preview while editing, from the next open; an export always uses the full resolution',
  quickProjectFolder: 'Quick project folder',
  quickProjectFolderTip:
    'Where photos go when no project is open; applies to the next new quick project, not to the open one',
  libraryFolder: 'Library folder',
  libraryFolderTip:
    'Where presets and shared looks are saved and read; presets in the old presets folder are still read',
};

const ja: typeof en = {
  title: '設定',
  close: '閉じる',
  language: '言語',
  languageTip: 'ラベル、メニュー、メッセージの言語です。「システム」は OS の言語に合わせます',
  languageSystem: 'システム',
  autosave: 'サイドカーを自動保存',
  autosaveTip: '画像を開いている間、最後の変更から 1 秒後に編集を保存します',
  rawPreset: 'RAW を開くときのプリセット',
  rawPresetTip:
    '編集を保存していない RAW に、次に開くときから適用します。リセットと CLI もこの状態から始まります。編集済みの写真は変わりません',
  rawPresetNone: 'なし（ニュートラル）',
  rawPresetMissing: (slug) => `${slug}（見つかりません）`,
  baselineExposure: '基準の露光量',
  baselineExposureTip: 'すべての RAW に、現像の設定より先に加える露光量です。開いている画像にもすぐ反映します',
  previewLongEdge: 'プレビューの長辺',
  previewLongEdgeTip: '編集中のプレビューの大きさです。次に開く画像から変わります。書き出しは常に元の解像度で行います',
  quickProjectFolder: 'クイックプロジェクトのフォルダ',
  quickProjectFolderTip:
    'プロジェクトを開いていないときに写真を入れる場所です。次に作るクイックプロジェクトから変わります',
  libraryFolder: 'ライブラリのフォルダ',
  libraryFolderTip: 'プリセットと共通ルックを保存し、読み込む場所です。以前のプリセットのフォルダも引き続き読み込みます',
};

export const settings = { en, ja };

/** Each language by its own name, the same in every language, so it can be found again. */
export const LANGUAGE_NAMES = { en: 'English', ja: '日本語' };
