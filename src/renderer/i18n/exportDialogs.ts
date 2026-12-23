/** ExportDialog, BatchExportDialog, ExportSettingsRows, batchExportText. */
import { OPTION_NAMES_JA } from './labels';

const photosEn = (n: number) => `${n} photo${n === 1 ? '' : 's'}`;
const filesEn = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

const en = {
  title: 'Export',
  close: 'Close',
  cancel: 'Cancel',
  export: 'Export',
  exporting: 'Exporting…',

  // the settings rows; the keys of `settings` are those of ExportOverrides
  settings: {
    quality: 'Quality',
    maxDim: 'Long edge',
    metadata: 'Metadata',
    colorSpace: 'Color space',
    sharpen: 'Sharpen',
  },
  qualityTip: 'JPEG quality (1–100)',
  longEdgeTip: 'Long-edge resize in px (empty = full resolution)',
  longEdgeFull: 'Full',
  metadataTip:
    "EXIF metadata carried into the export ('all' | 'minimal' | 'none' — the color-space ICC profile is always attached regardless)",
  colorSpaceTip: 'Export color space / ICC profile',
  sharpenTip: 'Output sharpening, applied after the resize',
  /** The long edge and a word the metadata and sharpen rows store, inside a sentence or a table. */
  fullSize: 'full',
  value: (id: string) => id,
  outputSetting: (value: string) => `→ ${value} (output setting)`,
  removeOverride: 'Remove',
  removeOverrideOf: (setting: string) => `Remove override: ${setting}`,
  removeOverrideTip: "Remove this output's own value, so it uses the default",
  notUsedFor: (format: string) => `not used for ${format}`,

  preset: 'Preset',
  presetTip: 'Apply a saved export preset (quality/long edge/metadata/color space/sharpen)',
  presetName: 'Preset name',
  savePreset: 'Save preset',
  savePresetTip: 'Save the current quality/long edge/metadata/color space/sharpen as a named preset',

  output: 'Output',
  outputTip: 'Which output(s) to render and write',
  allOutputs: 'All outputs',
  defaults: 'Defaults (per-output overrides win)',
  effectiveCaption: 'Used for each output (→ = output setting)',
  exportLut: 'Export LUT (.cube + engine strips)',
  exportLutTip:
    "Export the active output's color pipeline as a .cube + Unity/Unreal strip LUTs + a WebGL snippet (geometry, spatial ops and masked local adjustments can't be captured — see the note below)",
  lutDone: (n: number) => `lut: ${filesEn(n)}`,
  lutExcludes: (what: string) => `LUT excludes: ${what}`,
  failed: (detail: string) => `export failed: ${detail}`,
  doneFiles: (n: number) => `exported ${filesEn(n)}`,
  doneSize: (width: number, height: number, mb: string) => `exported ${width}×${height} (${mb}MB)`,
  warnings: (n: number) => `${n} warning${n === 1 ? '' : 's'}`,

  exportPhotos: (n: number) => `Export ${photosEn(n)}`,
  exportingPhotos: (n: number) => `Exporting ${photosEn(n)}`,
  preparing: 'Preparing…',
  saveAndExport: 'Save and export',
  needName: 'Enter the name of the output to export.',
  needFolder: 'Choose the destination folder.',
  batchOutputTip: 'Which output(s) of each photo to render and write',
  outputFirst: 'First',
  outputFirstTip: "Each photo's first output",
  outputAll: 'All',
  outputAllTip: 'Every output of each photo, one file each',
  outputByName: 'By name',
  outputByNameTip: 'The output with this name in each photo',
  outputName: 'Output name',
  outputNameHint: 'A photo without an output of this name is reported as failed',
  destination: 'Destination',
  destinationTip: 'Existing files are never replaced: a new file gets a number instead',
  destinationOwn: "Each photo's folder",
  destinationOne: 'One folder',
  noFolder: 'no folder chosen',
  chooseFolder: 'Choose…',
  format: 'Format',
  formatTip: 'The file format of every photo',
  tiff16: 'TIFF 16-bit',
  batchDefaults:
    'Defaults. Each photo uses its own saved look, and the settings stored on its outputs win over these.',
  /** After the name of the open photo. */
  unsavedEdits:
    'has unsaved edits. Photos are exported from their saved looks, so these edits have to be saved first.',
  starting: 'Saving the open photo’s edits and checking the folders…',

  // why a run did not start, and what to do
  nothingExported: 'Nothing was exported.',
  unwritable: (folders: number): string =>
    folders === 1 ? 'This folder does not take new files:' : 'These folders do not take new files:',
  unwritableHelp: 'Choose another destination, or allow writing there, then export again.',
  blockedHelp: 'Export again when this no longer applies.',
  editsKept: 'The edits are still in the open photo.',
  cannotSaveHelp:
    'The edits are still in the open photo. Export again once it can be saved, or open another photo first.',
  noPhotoExported: 'No photo was exported.',

  progress: 'Photos exported',
  progressCount: (done: number, total: number) => `${done} of ${photosEn(total)} done`,
  cancelling: 'Cancelling…',
  restoring: 'Going back to the photo that was open…',
  cancelledNote: 'Cancelled: the photo in progress is written in full, the ones after it are not exported.',
  cancelNote: 'Cancel (Esc) takes effect after the photo in progress.',

  finished: 'Export finished',
  cancelled: 'Export cancelled',
  status: { ok: 'exported', warning: 'warning', failed: 'failed', skipped: 'not exported' },
  counts: {
    ok: (n: number) => `${n} exported`,
    warning: (n: number) => `${n} exported with warnings`,
    failed: (n: number) => `${n} failed`,
    skipped: (n: number) => `${n} not exported`,
  },
  inFolder: (folder: string) => `in ${folder}`,
  restoreFailed:
    'The photo that was open could not be opened again. The filmstrip and its selection are as before; click a photo to open it.',
};

const ja: typeof en = {
  title: '書き出し',
  close: '閉じる',
  cancel: 'キャンセル',
  export: '書き出し',
  exporting: '書き出し中…',

  settings: {
    quality: '画質',
    maxDim: '長辺',
    metadata: 'メタデータ',
    colorSpace: 'カラースペース',
    sharpen: 'シャープ',
  },
  qualityTip: 'JPEG の画質（1〜100）',
  longEdgeTip: '長辺がこの px 数になるように縮小します（空欄なら元のサイズのまま）',
  longEdgeFull: '元のサイズ',
  metadataTip: '書き出すファイルに残す EXIF メタデータです。カラースペースの ICC プロファイルは、どれを選んでも付きます',
  colorSpaceTip: '書き出すファイルのカラースペースと ICC プロファイルです',
  sharpenTip: 'サイズを変えた後にかける、出力用のシャープです',
  fullSize: '元のサイズ',
  value: (id) => OPTION_NAMES_JA[id] ?? id,
  outputSetting: (value) => `→ ${value}（出力の設定）`,
  removeOverride: '解除',
  removeOverrideOf: (setting) => `出力の設定を解除: ${setting}`,
  removeOverrideTip: 'この出力だけの値を外し、既定値を使います',
  notUsedFor: (format) => `${format} では使いません`,

  preset: 'プリセット',
  presetTip: '保存した書き出しプリセットを適用します（画質、長辺、メタデータ、カラースペース、シャープ）',
  presetName: 'プリセット名',
  savePreset: 'プリセットを保存',
  savePresetTip: '現在の画質、長辺、メタデータ、カラースペース、シャープを、名前を付けて保存します',

  output: '出力',
  outputTip: '書き出す出力です',
  allOutputs: 'すべての出力',
  defaults: '既定値（出力ごとの設定を優先します）',
  effectiveCaption: '各出力で使う値（→ は出力の設定）',
  exportLut: 'LUT を書き出し（.cube と Unity / Unreal 用）',
  exportLutTip:
    'アクティブな出力の色の処理を、.cube、Unity / Unreal 用のストリップ画像、WebGL のコードとして書き出します。切り抜きや、周囲の画素を使う処理、マスクを使う部分補正は LUT に含められません（含まれなかったものは下に表示します）',
  lutDone: (n) => `LUT: ${n} ファイルを書き出しました`,
  lutExcludes: (what) => `LUT に含まれないもの: ${what}`,
  failed: (detail) => `書き出せませんでした: ${detail}`,
  doneFiles: (n) => `${n} ファイルを書き出しました`,
  doneSize: (width, height, mb) => `${width}×${height}（${mb} MB）で書き出しました`,
  warnings: (n) => `警告 ${n} 件`,

  exportPhotos: (n) => `${n} 枚を書き出し`,
  exportingPhotos: (n) => `${n} 枚を書き出し中`,
  preparing: '準備中…',
  saveAndExport: '保存して書き出し',
  needName: '書き出す出力の名前を入力してください。',
  needFolder: '書き出し先のフォルダを選んでください。',
  batchOutputTip: '各写真で書き出す出力です',
  outputFirst: '先頭',
  outputFirstTip: '各写真の先頭の出力を書き出します',
  outputAll: 'すべて',
  outputAllTip: '各写真の出力を、1 つずつ別のファイルにすべて書き出します',
  outputByName: '名前で指定',
  outputByNameTip: '各写真の、この名前の出力を書き出します',
  outputName: '出力の名前',
  outputNameHint: 'この名前の出力がない写真は、失敗として表示します',
  destination: '書き出し先',
  destinationTip: '既にあるファイルは上書きせず、新しいファイル名に番号を付けます',
  destinationOwn: '各写真のフォルダ',
  destinationOne: '1 つのフォルダ',
  noFolder: 'フォルダを選んでいません',
  chooseFolder: '選択…',
  format: '形式',
  formatTip: 'すべての写真に使うファイル形式です',
  tiff16: 'TIFF 16 ビット',
  batchDefaults: '既定値です。写真は保存した編集で書き出し、出力に設定があればそれを優先します。',
  unsavedEdits: 'に保存していない編集があります。写真は保存した編集で書き出すため、先に保存が必要です。',
  starting: '開いている写真の編集を保存し、フォルダを確認しています…',

  nothingExported: '書き出しは始まっていません。',
  unwritable: () => '次のフォルダにはファイルを書き込めません:',
  unwritableHelp: '別の書き出し先を選ぶか、書き込みを許可してから、もう一度書き出してください。',
  blockedHelp: 'この状態が解消してから、もう一度書き出してください。',
  editsKept: '編集は、開いている写真に残っています。',
  cannotSaveHelp:
    '編集は、開いている写真に残っています。保存できる状態にしてからもう一度書き出すか、先に別の写真を開いてください。',
  noPhotoExported: '写真は 1 枚も書き出されていません。',

  progress: '書き出した写真',
  progressCount: (done, total) => `${total} 枚中 ${done} 枚が完了`,
  cancelling: 'キャンセル中…',
  restoring: '開いていた写真に戻っています…',
  cancelledNote: 'キャンセルしました。処理中の写真は最後まで書き出し、それより後の写真は書き出しません。',
  cancelNote: 'キャンセル（Esc）すると、処理中の写真を書き出した後に止まります。',

  finished: '書き出し完了',
  cancelled: '書き出しをキャンセルしました',
  status: { ok: '完了', warning: '警告', failed: '失敗', skipped: '未実行' },
  counts: {
    ok: (n) => `完了 ${n} 枚`,
    warning: (n) => `警告付きで完了 ${n} 枚`,
    failed: (n) => `失敗 ${n} 枚`,
    skipped: (n) => `未実行 ${n} 枚`,
  },
  inFolder: (folder) => `フォルダ: ${folder}`,
  restoreFailed:
    '開いていた写真をもう一度開けませんでした。フィルムストリップと選択は元のままです。写真をクリックすると開きます。',
};

export const exportDialogs = { en, ja };

/** ExportOverrides as a badge ("q80 · 2048px") in Japanese; the English is the engine's own. */
export const OVERRIDE_BADGE_JA = {
  quality: (q: number) => `画質 ${q}`,
  maxDim: (px: number | null) => (px === null ? ja.fullSize : `${px} px`),
  metadata: (id: string) => `メタデータ: ${ja.value(id)}`,
  sharpen: (id: string) => `シャープ: ${ja.value(id)}`,
};

const LUT_PARTS_JA: Record<string, string> = {
  grain: '粒子',
  vignette: '周辺光量補正',
  'Detail (sharpen / noise reduction)': 'ディテール（シャープ / ノイズ軽減）',
  'Effects (clarity / texture)': '効果（明瞭度 / テクスチャ）',
};
const lutParts = (list: string) => list.split(', ').map((p) => LUT_PARTS_JA[p] ?? p).join('、');

/**
 * The reasons store/batchExport.ts and engine/color/lutExport.ts give as English sentences, with
 * their Japanese (ui/batchExportText.ts `reasonText`). batchExportText.test.ts fails when one of
 * them no longer reads like this; on the screen it would then stay English.
 */
export const REASONS_JA: readonly [RegExp, (...groups: string[]) => string][] = [
  [/^a batch export is already running$/, () => '一括書き出しを実行中です。'],
  [/^select 2 or more photos to export them together$/, () => 'まとめて書き出すには、写真を 2 枚以上選んでください。'],
  [/^a photo is still opening$/, () => '写真を開いている途中です。'],
  [/^another export is running$/, () => 'ほかの書き出しを実行中です。'],
  [/^the renderer is not ready$/, () => '描画の準備ができていません。'],
  [/^document has no output nodes$/, () => '出力のノードがありません'],
  [/^no output named "(.*)"$/, (name) => `「${name}」という名前の出力がありません`],

  [/^(.+?): Effects \((.+)\) — position-dependent, not representable in a LUT$/, (id, parts) => `${id}: 効果（${lutParts(parts!)}）— 画素の位置で変わる処理`],
  [/^(.+?): ((?:Detail|Effects) \([^)]*\)(?:, (?:Detail|Effects) \([^)]*\))*)$/, (id, parts) => `${id}: ${lutParts(parts!)}`],
  [/^(.+?): custom shader node \(no CPU reference\)$/, (id) => `${id}: カスタムシェーダーのノード`],
  [/^(.+?): spot removal \(position-dependent clone sampling, not representable in a LUT\)$/, (id) => `${id}: スポット修正 — 画素の位置で変わる処理`],
  [/^(.+?): external tool node \(runs an out-of-process command, no CPU reference\) — not representable in a LUT$/, (id) => `${id}: 外部コマンドのノード`],
  [/^(.+?): masked local adjustment \(position-dependent mask, skipped\)$/, (id) => `${id}: マスクを使う部分補正`],
  [/^(.+?): image node \(reads pixels from another file, no CPU reference\) — not representable in a LUT$/, (id) => `${id}: 画像のノード`],
  [/^(.+?): composited with an unrepresentable source on its 'b' input — not representable in a LUT$/, (id) => `${id}: 入力 b が LUT に含められないノード`],
  [/^(.+?): fed directly by an unrepresentable node — not representable in a LUT$/, (id) => `${id}: 入力が LUT に含められないノード`],
  [/^(.+?): its base \('a'\) input is itself unrepresentable — not representable in a LUT$/, (id) => `${id}: 入力 a が LUT に含められないノード`],
];
