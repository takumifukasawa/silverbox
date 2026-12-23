/**
 * What the store writes into a notice, an error or an undo label (it stays in the language it was
 * made in). `undo` holds the names of the edits the Undo / Redo buttons show.
 */
import { labels, OPTION_NAMES_JA } from './labels';

/**
 * Sentences the engine and main put together themselves, in English: they know no language, and
 * the same sentences go to the console and the CLI. Each row turns one of them into this language
 * (store/reasonText.ts); one without a row is shown as it came. What a command, the OS or a parser
 * reported inside such a sentence stays as it is.
 */
type ReasonTexts = [pattern: RegExp, translated: (...groups: string[]) => string][];

const s = (n: number) => (n === 1 ? '' : 's');

const undoEn = {
  edit: 'Edit',
  addLocalAdjustment: 'Add local adjustment',
  pasteSettings: 'Paste develop settings',
  applyPreset: 'Apply preset',
  reloadFromDisk: 'Reload from disk',
  editShaderSource: 'Edit shader source',
  /** `key`: 'basic.ev' of a Develop node, or a plain key of the op node `kind`. */
  adjustParam: (key: string, _kind: string) => `Adjust ${`${key}`.split('.').pop()}`,
  changeBlendMode: 'Change blend mode',
  toggleBw: 'Toggle black & white',
  toggleBypass: 'Toggle bypass',
  moveNode: 'Move node',
  moveNodes: 'Move nodes',
  arrangeNodes: 'Arrange nodes',
  addNode: (kind: string) => `Add ${kind} node`,
  removeNode: (kind: string) => `Remove ${kind} node`,
  removeNodes: (n: number) => `Remove ${n} nodes`,
  deleteSelection: 'Delete selection',
  duplicateOutput: 'Duplicate output',
  connectNodes: 'Connect nodes',
  disconnectNodes: 'Disconnect nodes',
  disconnectEdges: (n: number) => `Disconnect ${n} edges`,
  addReroute: 'Add reroute',
  renameOutput: 'Rename output',
  editExportSettings: 'Edit export settings',
  editMaskShape: 'Edit mask shape',
  addSpot: 'Add spot',
  moveSpot: 'Move spot',
  removeSpot: 'Remove spot',
  editSpots: 'Edit spots',
  setImageSource: 'Set image source',
  editExternalCommand: 'Edit external command',
  adjustDenoiseStrength: 'Adjust denoise strength',
  flattenCurveForDcp: 'Flatten tone curve for DCP profile',
  switchProfileSource: 'Switch profile source',
  chooseDcpFile: 'Choose DCP file',
  changeBaseTone: 'Change base tone',
  switchCurveForAdobeColor: 'Switch tone curve for Adobe Color (local)',
  setLutFile: 'Set LUT file',
  setLutInputSpace: 'Set LUT input space',
  adjustLutAmount: 'Adjust LUT amount',
  addLutNode: 'Add LUT node',
  adjustLocalTone: 'Adjust local tone',
  adjustDevelop: 'Adjust develop',
  editToneCurve: (channel: string) => `Edit tone curve (${channel})`,
  addShaderParam: 'Add shader parameter',
  removeShaderParam: 'Remove shader parameter',
  adjustShaderParam: (name: string) => `Adjust shader parameter "${name}"`,
  editCrop: 'Edit crop / straighten',
  editLens: 'Edit lens correction',
  resetAll: 'Reset all edits',
  resetDevelop: 'Reset develop',
  applySnapshot: (name: string) => `Apply snapshot "${name}"`,
  setRating: (n: number) => `Set rating to ${n}`,
  pick: 'Pick',
  reject: 'Reject',
  unflag: 'Unflag',
  applyDustSet: (name: string, n: number) => `Apply dust set "${name}" to ${n} photo${s(n)}`,
  applyPresetTo: (name: string, n: number) => `Apply "${name}" to ${n} look${s(n)}`,
  removePhotos: (n: number) => `Remove ${n} photo${s(n)} from project`,
  createSharedLook: (name: string) => `Create shared look "${name}"`,
  linkPhotos: (n: number, look: string) => `Link ${n} photo${s(n)} to "${look}"`,
  revertFamily: (family: string) => `Revert ${family} to shared look`,
  resetToSharedLook: 'Reset all families to shared look',
  unlink: 'Unlink from shared look',
  deleteSharedLook: (n: number) => `Delete shared look (${n} follower${s(n)} unlinked)`,
  publish: (look: string, n: number) => `Publish "${look}" → ${n} photo${s(n)}`,
  sharedLookChangedAtProjectOpen: (look: string) => `Update from shared look "${look}" (changed before the project was opened)`,
  sharedLookChangedAtPhotoOpen: (look: string) => `Update from shared look "${look}" (changed before the photo was opened)`,
  sharedLookEditedOutside: (look: string) => `Update from shared look "${look}" (edited outside the app)`,
};

const en = {
  undo: undoEn,
  reasons: [] as ReasonTexts,
  unknownError: 'unknown error',
  /** Between the items of a list in a notice. */
  separator: ', ',
  errors: (n: number) => ` (${n} error${s(n)})`,
  skipped: (list: string) => `; skipped ${list}`,

  // opening
  unsupportedFile: (file: string) => `unsupported file type: ${file}`,
  openFailed: (path: string) => `failed to open ${path}`,
  noImageOpen: 'no image open',
  photoMissing: 'photo file is missing — relink from the filmstrip',
  quickProjectUnknown: 'quick project directory is not yet known (settings still loading)',
  openPresetMissing: (slug: string) =>
    `preset "${slug}" (Settings › Preset on RAW open) was not found — opened with the neutral default`,
  /** The store also reads the start of this one: see lookWasIgnored in appStore.ts. */
  sidecarIgnored: (detail: string) => `sidecar ignored: ${detail}`,
  unreadable: 'unreadable',
  projectDropped: (ignored: number) =>
    `Dropped project.silverbox opened — ${ignored} other dropped file${s(ignored)} ignored.`,
  projectOpenFailed: (dir: string, detail: string) => `could not open project at ${dir}: ${detail}`,
  projectCorrupt: (dir: string, detail: string) => `project.silverbox at ${dir} is corrupt, not opened: ${detail}`,

  // the sidecar on disk
  sidecarUnreadable: (detail: string) => `sidecar on disk is unreadable — keeping the in-app state (${detail})`,
  sidecarRemoved: 'sidecar removed from disk — keeping the in-app state',
  sidecarChanged: 'sidecar changed on disk — Reload (discards your unsaved edits)',
  sidecarReloaded: 'sidecar reloaded from disk',
  legacyImportFailed: (detail: string) => `could not import legacy sidecar: ${detail}`,
  legacyUnreadable: (detail: string) => `legacy sidecar is unreadable, nothing imported: ${detail}`,

  // undo and redo
  undoBlocked: (action: 'undo' | 'redo', label: string, file: string) =>
    `could not ${action} "${label}" — ${file} could not be opened (missing file? relink it from the filmstrip, then try again)`,
  undoOtherProject: (action: 'undo' | 'redo', label: string) =>
    `could not ${action} "${label}" — the active project has changed since`,

  // node editor
  cannotConnectKind: (kind: string) => `a ${kind} node cannot be connected to this port`,
  noShaderNode: 'no such shader node',
  paramNameInvalid: (name: string) => `"${name}" is not a valid WGSL identifier`,
  paramNameTaken: (name: string) => `param "${name}" already exists`,
  paramRangeInvalid: 'invalid range',

  // spots
  spotLimit: (limit: number) => `spot cap reached (${limit} max) — this spot was not added`,

  // profiles
  dcpCurveFlattened: "using the DCP profile's tone curve — this photo's own tone curve was flattened (⌘Z to undo)",
  adobeColorCurve: 'switched to the tone curve for Adobe Color (local) (⌘Z to undo)',
  noAdobeStandard: (camera: string) => `No local Adobe Standard DCP found for ${camera}`,
  noAdobeColor: 'No local "Adobe Color" Look preset (Adobe Color.xmp) found, or it could not be decoded',

  // presets and the library
  pasteRejected: 'paste skipped: the result would not open again',
  presetRejected: (name: string) => `"${name}" not applied: the result would not open again`,
  presetApplied: (name: string, n: number) => `applied "${name}" to ${n} photo${s(n)}`,
  incompatibleFamily: (family: string, n: number) => `${family} on ${n} (incompatible chain)`,
  libraryReadFailed: (slug: string) => `"${slug}" could not be read from the library`,
  vendored: (name: string) => `vendored "${name}" into this project`,
  vendoredAs: (name: string, slug: string) => `vendored "${name}" into this project as "${slug}" (name already used here)`,
  projectLookReadFailed: (slug: string) => `"${slug}" could not be read from this project's shared looks`,
  publishedToLibrary: (name: string) => `published "${name}" to the library`,
  notAPreset: (file: string) => `"${file}" is not a valid preset/look file — nothing imported`,
  importedToLibrary: (name: string) => `imported "${name}" into the library`,

  // dust sets
  dustSetNeedsRaw: 'a dust set can only be saved from a RAW photo with a readout frame',
  dustSetNoSpots: 'this photo has no spots (remove the dust on it first)',
  dustSetSaved: (name: string, n: number) => `saved dust set "${name}" (${n} spot${s(n)})`,
  dustSetReadFailed: (slug: string) => `dust set "${slug}" could not be read`,
  dustSetApplied: (name: string, n: number) => `applied dust set "${name}" to ${n} photo${s(n)}`,
  dustSetDeleted: 'deleted dust set',
  dustSkipNoFrame: (photo: string) => `${photo} (not a RAW with a readout frame)`,
  dustSkipOutside: (photo: string) => `${photo} (no spot falls inside the frame)`,
  dustSkipLimit: (photo: string, existing: number, added: number, limit: number) =>
    `${photo} (refused: ${existing} existing + ${added} is over the limit of ${limit})`,
  dustSkipNoNode: (photo: string) => `${photo} (the spots could not be added to its Spots node)`,

  // shared looks
  sharedLookApplied: (look: string, n: number) =>
    `shared look "${look}" changed — applied to ${n} photo${s(n)} (⌘Z to undo)`,
  sharedLookPending: (look: string) => `shared look "${look}" changed — you have unsaved edits (Apply updates the photos)`,
  sharedLookMissing: (slug: string) => `shared look "${slug}" was not found — the link is kept`,
  sharedLookNeedsFamily: 'a shared look needs at least one develop family checked',
  alreadyLinked: 'this photo is already linked to a shared look — unlink it first',
  sharedLookCreated: (name: string) => `created shared look "${name}" and linked this photo to it`,
  sharedLookReadFailed: (slug: string) => `shared look "${slug}" could not be read`,
  sharedLookCorrupt: (slug: string) => `shared look "${slug}" is corrupt`,
  sharedLookCorruptNotLinked: (slug: string) => `shared look "${slug}" is corrupt and could not be linked`,
  sharedLookNoFamiliesToFollow: (slug: string) => `shared look "${slug}" offers no develop families to follow`,
  sharedLookNoFamilies: (slug: string) => `shared look "${slug}" offers no develop families`,
  sharedLookNoFamily: (slug: string, family: string) => `shared look "${slug}" no longer offers ${family}`,
  linked: (n: number, look: string, followed: number, individual: number) =>
    `linked ${n} photo${s(n)} to "${look}" — ${followed} group${s(followed)} followed, ${individual} individual`,
  skippedAlreadyLinked: (n: number) => `; ${n} already linked, skipped`,
  revertRejected: 'not reverted: the result would not open again',
  sharedLookNotDeleted: (slug: string) => `shared look "${slug}" could not be read — nothing deleted`,
  sharedLookDeleted: (n: number) => `deleted shared look — ${n} follower${s(n)} unlinked`,
  publishNoProject: 'no active project — nothing to publish',
  publishNoLink: 'no linked look on this photo — nothing to publish',
  publishNeedsFamily: 'publish needs at least one develop family checked',
  publishReadFailed: (slug: string) => `shared look "${slug}" could not be read — nothing published`,
  publishCorrupt: (slug: string) => `shared look "${slug}" is corrupt — nothing published`,
  published: (look: string, n: number) => `published "${look}" — applied to ${n} photo${s(n)}`,

  // projects
  folderReadFailed: (dir: string, detail: string) => `could not read ${dir}: ${detail}`,
  looksImported: (n: number, existing: number, unreadable: number) =>
    `imported ${n} look${s(n)} (${existing} skipped: already in project, ${unreadable} unreadable)`,
  relinkMismatch: (file: string) => `${file}: fingerprint differs — relink anyway?`,
  relinkNotFound: (dir: string) => `no matching photo found in ${dir}`,
  batchRunning: 'a batch export is running',
  onlyQuickProject: 'only the Quick project can be saved as a new project',
  destinationInsideQuick: 'destination cannot be inside the Quick project',
  moveFailed: (detail: string) => `could not move project files: ${detail}`,
  savedAsProject: (name: string, counts: string) => `saved as project "${name}": ${counts}`,
  movedCount: (n: number) => `moved ${n}`,
  noLookCount: (n: number) => `${n} no look yet`,
  failedCount: (n: number) => `${n} failed`,

  // export: why a file was not written
  rendererFailed: (detail: string) => `the renderer failed (${detail}) — nothing was written for it`,
  previewRefused: (detail: string) => `the preview could not take this photo (${detail}) — nothing was written for it`,
  otherPhotoOpened: 'a different photo was opened',
  lookUnreadable: (detail: string) =>
    `its look file could not be read, so it was not exported with the default look instead (${detail})`,
  photoChanged: 'the open photo changed during its export — nothing was written for it',
  outputsInterrupted: 'another photo was opened during the export — the remaining outputs were not written',
  batchStopped: 'the batch export stopped unexpectedly',
  reopenFailed: (path: string, detail: string) => `could not reopen ${path}: ${detail}`,

  // export: written, but without something
  lutNotLoaded: (path: string) => `LUT file could not be loaded (${path}) — exported without it`,
  imageNodeNotLoaded: (path: string) => `image node file could not be loaded (${path}) — exported without it`,
  shaderNotCompiled: (node: string) => `custom shader "${node}" did not compile — exported without it`,
  denoiseNoModel: 'denoise node bypassed — model not downloaded (grant consent in the Inspector, then export again)',
  denoiseFailed: (detail: string) => `denoise node failed during export, passing through: ${detail}`,
  externalSkipped: 'external node(s) skipped — external commands never run in a batch export',
  dcpNotLoaded: (detail: string) => `DCP profile could not be loaded (${detail}) — exported without it`,
  adobeColorNotLoaded: (detail: string) => `Adobe Color profile could not be loaded (${detail}) — exported without it`,
  exportedWithoutSharedLook: (slug: string) =>
    `shared look "${slug}" is missing — exported with the values saved in this photo's look`,

  // batch export: why it did not start (the reasons of store/batchExport.ts are in exportDialogs.ts)
  saveNoPhoto: 'no photo is open',
  saveUnreadable: "this photo's look file could not be read, so saving would overwrite it — resolve the look file first",
  saveNoLookFile: 'this photo has no look file to save to',
  stillUnsaved: 'the open photo still has unsaved edits after saving',
  selectionKeptChanging: 'the selection kept changing while its folders were checked — try again',
  saveFailed: (detail: string) => `saving the open photo failed: ${detail}`,
  editedWhileSaving: 'the open photo was edited while it was being saved — try again',
};

/** Node kinds by id; the two that no menu adds are only here. */
const KINDS_JA: Record<string, string> = { ...labels.ja.kinds, develop: '現像', input: '入力', reroute: '中継点' };
const kindJa = (kind: string) => KINDS_JA[kind] ?? kind;
const FAMILIES_JA: Record<string, string> = labels.ja.families;
const familyJa = (family: string) => FAMILIES_JA[family] ?? family;
const optionJa = (id: string) => OPTION_NAMES_JA[id] ?? id;

const PARAMS_JA: Record<string, string> = {
  // op nodes
  ev: '露光量',
  temp: '色温度',
  tint: '色かぶり補正',
  shadows: 'シャドウ',
  darks: 'ダーク',
  lights: 'ライト',
  highlights: 'ハイライト',
  // Develop
  'profile.amount': 'プロファイルの適用量',
  'basic.temp': '色温度',
  'basic.tint': '色かぶり補正',
  'basic.ev': '露光量',
  'basic.contrast': 'コントラスト',
  'basic.highlights': 'ハイライト',
  'basic.shadows': 'シャドウ',
  'basic.whites': '白レベル',
  'basic.blacks': '黒レベル',
  'basic.saturation': '彩度',
  'basic.vibrance': '自然な彩度',
  'toneCurve.parametric.highlights': 'トーンカーブのハイライト',
  'toneCurve.parametric.lights': 'トーンカーブのライト',
  'toneCurve.parametric.darks': 'トーンカーブのダーク',
  'toneCurve.parametric.shadows': 'トーンカーブのシャドウ',
  'toneCurve.parametric.shadowSplit': 'シャドウの分割点',
  'toneCurve.parametric.midtoneSplit': '中間調の分割点',
  'toneCurve.parametric.highlightSplit': 'ハイライトの分割点',
  'grading.blending': 'カラーグレーディングのブレンド',
  'grading.balance': 'カラーグレーディングのバランス',
  'detail.sharpen.amount': 'シャープの適用量',
  'detail.sharpen.radius': 'シャープの半径',
  'detail.sharpen.masking': 'シャープのマスク',
  'detail.noiseLuminance.amount': '輝度ノイズの軽減',
  'detail.noiseLuminance.detail': '輝度ノイズのディテール',
  'detail.noiseLuminance.contrast': '輝度ノイズのコントラスト',
  'detail.noiseColor.amount': 'カラーノイズの軽減',
  'detail.noiseColor.detail': 'カラーノイズのディテール',
  'detail.noiseColor.smoothness': 'カラーノイズの滑らかさ',
  'effects.dehaze': 'かすみの除去',
  'effects.clarity': '明瞭度',
  'effects.texture': 'テクスチャ',
  'effects.grain': '粒子',
  'effects.grainSize': '粒子のサイズ',
  'effects.grainRoughness': '粒子の粗さ',
  'effects.vignette': '周辺光量補正',
  'effects.vignetteMidpoint': '周辺光量補正の中心点',
};
const HSL_JA: Record<string, string> = { h: '色相', s: '彩度', l: '輝度' };
const GRADING_JA: Record<string, string> = {
  shadows: 'シャドウ',
  midtones: '中間調',
  highlights: 'ハイライト',
  global: 'グローバル',
  hue: '色相',
  sat: '彩度',
  lum: '輝度',
};
/** The order of `bw.mix` (HSL_BANDS). */
const BANDS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];

function paramJa(key: string, kind: string): string {
  const [section, a = '', b = ''] = `${key}`.split('.');
  if (key === 'amount') return kindJa(kind);
  if (section === 'hsl') return `${optionJa(a)}の${HSL_JA[b] ?? b}`;
  if (section === 'bw' && a === 'mix') return `白黒ミックスの${optionJa(BANDS[Number(b)] ?? b)}`;
  if (section === 'grading' && b) return `${GRADING_JA[a] ?? a}の${GRADING_JA[b] ?? b}`;
  return PARAMS_JA[key] ?? key;
}

const CHANNELS_JA: Record<string, string> = { rgb: 'RGB', r: 'レッド', g: 'グリーン', b: 'ブルー' };
const cannotUndoJa = (action: 'undo' | 'redo', label: string) =>
  `「${label}」を${action === 'undo' ? '取り消せませんでした' : 'やり直せませんでした'}`;

const undoJa: typeof undoEn = {
  edit: '編集',
  addLocalAdjustment: '部分補正を追加',
  pasteSettings: '現像の設定を貼り付け',
  applyPreset: 'プリセットを適用',
  reloadFromDisk: 'ディスクから再読み込み',
  editShaderSource: 'シェーダーのコードを編集',
  adjustParam: (key, kind) => `${paramJa(key, kind)}を調整`,
  changeBlendMode: '合成モードを変更',
  toggleBw: '白黒を切り替え',
  toggleBypass: 'ノードの有効 / 無効を切り替え',
  moveNode: 'ノードを移動',
  moveNodes: 'ノードを移動',
  arrangeNodes: 'ノードを整列',
  addNode: (kind) => `${kindJa(kind)}のノードを追加`,
  removeNode: (kind) => `${kindJa(kind)}のノードを削除`,
  removeNodes: (n) => `${n} 個のノードを削除`,
  deleteSelection: '選択したものを削除',
  duplicateOutput: '出力を複製',
  connectNodes: 'ノードを接続',
  disconnectNodes: 'ノードの接続を解除',
  disconnectEdges: (n) => `${n} 本の接続を解除`,
  addReroute: '中継点を追加',
  renameOutput: '出力の名前を変更',
  editExportSettings: '書き出しの設定を変更',
  editMaskShape: 'マスクの形を編集',
  addSpot: 'スポットを追加',
  moveSpot: 'スポットを移動',
  removeSpot: 'スポットを削除',
  editSpots: 'スポットを編集',
  setImageSource: '画像ファイルを選択',
  editExternalCommand: '外部コマンドを編集',
  adjustDenoiseStrength: 'ノイズ除去の強さを調整',
  flattenCurveForDcp: 'DCP プロファイルに合わせてトーンカーブをフラットに変更',
  switchProfileSource: 'プロファイルの種類を変更',
  chooseDcpFile: 'DCP ファイルを選択',
  changeBaseTone: 'ベーストーンを変更',
  switchCurveForAdobeColor: 'Adobe Color（ローカル）用のトーンカーブに切り替え',
  setLutFile: 'LUT ファイルを選択',
  setLutInputSpace: 'LUT の入力色空間を変更',
  adjustLutAmount: 'LUT の適用量を調整',
  addLutNode: 'LUT のノードを追加',
  adjustLocalTone: 'ローカルトーンを調整',
  adjustDevelop: '現像の設定を調整',
  editToneCurve: (channel) => `トーンカーブを編集（${CHANNELS_JA[channel] ?? channel}）`,
  addShaderParam: 'シェーダーのパラメータを追加',
  removeShaderParam: 'シェーダーのパラメータを削除',
  adjustShaderParam: (name) => `シェーダーのパラメータ「${name}」を調整`,
  editCrop: '切り抜きと角度補正を編集',
  editLens: 'レンズ補正を編集',
  resetAll: 'すべての編集をリセット',
  resetDevelop: '現像の設定をリセット',
  applySnapshot: (name) => `スナップショット「${name}」を適用`,
  setRating: (n) => `レーティングを ${n} に変更`,
  pick: '採用',
  reject: '除外',
  unflag: 'フラグを解除',
  applyDustSet: (name, n) => `ゴミ取りセット「${name}」を ${n} 枚に適用`,
  applyPresetTo: (name, n) => `「${name}」を ${n} 枚に適用`,
  removePhotos: (n) => `${n} 枚をプロジェクトから外す`,
  createSharedLook: (name) => `共通ルック「${name}」を作成`,
  linkPhotos: (n, look) => `${n} 枚を「${look}」にリンク`,
  revertFamily: (family) => `${familyJa(family)}を共通ルックに合わせる`,
  resetToSharedLook: 'すべての項目を共通ルックに合わせる',
  unlink: '共通ルックから外す',
  deleteSharedLook: (n) => `共通ルックを削除（${n} 枚のリンクを解除）`,
  publish: (look, n) => `共通ルック「${look}」に反映（${n} 枚を更新）`,
  sharedLookChangedAtProjectOpen: (look) => `共通ルック「${look}」の変更を反映（プロジェクトを開いたとき）`,
  sharedLookChangedAtPhotoOpen: (look) => `共通ルック「${look}」の変更を反映（写真を開いたとき）`,
  sharedLookEditedOutside: (look) => `共通ルック「${look}」の変更を反映（アプリの外での編集）`,
};

/** A sentence of the table inside another one; anything else stays as it came. */
function reasonJa(sentence: string): string {
  for (const [pattern, translated] of reasonsJa) {
    const match = pattern.exec(sentence);
    if (match) return translated(...match.slice(1));
  }
  return sentence;
}

const reasonsJa: ReasonTexts = [
  [/^unknown error$/, () => '原因不明のエラー'],
  // a graph that cannot be rendered (buildPlan, parseGraphDoc)
  [/^graph contains a cycle$/, () => 'ノードのつながりが循環しています'],
  [/^graph has no output node$/, () => '出力のノードがありません'],
  [/^graph has no input node$/, () => '入力のノードがありません'],
  [/^node (\S+) needs exactly one input \(has (\d+)\)$/, (id, n) => `ノード ${id} の入力は 1 つだけ必要です（現在 ${n} つ）`],
  [/^blend (\S+) needs exactly inputs a and b$/, (id) => `合成のノード ${id} には入力 a と b の両方が必要です`],
  [/^edge references missing node (\S+)$/, (id) => `接続先のノード ${id} がありません`],
  [/^unsupported sidecar schemaVersion (.+)$/, (v) => `このバージョンのアプリでは読めないサイドカーです（schemaVersion ${v}）`],
  [/^unsupported project schemaVersion (.+)$/, (v) => `このバージョンのアプリでは読めないプロジェクトです（schemaVersion ${v}）`],
  [/^unknown node kind (.+)$/, (kind) => `このバージョンのアプリにない種類のノードがあります（${kind}）`],
  // snapshots
  [/^a snapshot needs a name$/, () => 'スナップショットの名前を入力してください'],
  [/^that snapshot does not exist$/, () => 'そのスナップショットは見つかりません'],
  [
    /^the look file holds a "snapshots" value this version cannot read$/,
    () => 'この写真の編集のファイルに、このバージョンのアプリでは読めないスナップショットがあります',
  ],
  [
    /^a photo can hold (\d+) snapshots — delete one first$/,
    (n) => `スナップショットは 1 枚の写真に ${n} 個までです。先に 1 つ削除してください`,
  ],
  [/^the snapshot could not be read: (.*)$/s, (detail) => `スナップショットを読み込めません: ${reasonJa(detail)}`],
  // the GPU
  [/^(?:no WebGPU adapter found|WebGPU: no adapter available)$/, () => 'WebGPU で使える GPU が見つかりません'],
  [/^WebGPU is not available(?: in this environment)?$/, () => 'この環境では WebGPU を使えません'],
  // a DCP file
  [/^file(.*) is not a DCP: (.+)$/s, (where, why) => `DCP ファイルではありません${where}: ${why}`],
  [/^file(.*) is too small to be a DCP \((\d+) bytes\)$/, (where, n) => `DCP ファイルとしては小さすぎます${where}（${n} バイト）`],
  // main: the external command
  [/^empty command$/, () => 'コマンドが空です'],
  [/^external tool timed out after (\d+)s$/, (sec) => `外部コマンドが ${sec} 秒以内に終わりませんでした`],
  [/^external tool failed: (.*)$/s, (detail) => `外部コマンドが失敗しました: ${detail}`],
  [/^external tool produced no readable output: (.*)$/s, (detail) => `外部コマンドの出力を読み込めません: ${detail}`],
  [
    /^external tool changed the image dimensions \((.+), expected (.+)\)/,
    (got, want) => `外部コマンドが画像の大きさを変えました（${got}、必要な大きさは ${want}）。同じ解像度で出力してください`,
  ],
  [
    /^external tool wrote a (\S+) TIFF/,
    (depth) => `外部コマンドが ${depth} の TIFF を出力しました。読み込めるのは 8 ビットだけです。8 ビットで出力してください（gmic: -o {out},uint8）`,
  ],
  // main: the denoise model
  [/^denoise model download failed: (.*)$/s, (detail) => `ノイズ除去のモデルをダウンロードできませんでした: ${detail}`],
  [
    /^downloaded denoise model failed hash verification/,
    () => 'ダウンロードしたノイズ除去のモデルが正しいファイルではないため、使いません',
  ],
  [
    /^denoise model not downloaded/,
    () => 'ノイズ除去のモデルをダウンロードしていません。インスペクターからダウンロードしてください',
  ],
  // main: writing a file
  [/^could not find a free file name for (.+)$/, (path) => `${path} に使えるファイル名が見つかりません`],
  [/^reproduction info was not embedded: (.*)$/s, (detail) => `再現用の情報を埋め込めませんでした: ${detail}`],
];

const NOTHING_WRITTEN = 'この写真は書き出していません';
const WOULD_NOT_OPEN = '適用した結果を開けなくなるため';

const ja: typeof en = {
  undo: undoJa,
  reasons: reasonsJa,
  unknownError: '原因不明のエラー',
  separator: '、',
  errors: (n) => `（${n} 件のエラー）`,
  skipped: (list) => `。スキップ: ${list}`,

  unsupportedFile: (file) => `対応していない種類のファイルです: ${file}`,
  openFailed: (path) => `${path} を開けませんでした`,
  noImageOpen: '画像を開いていません',
  photoMissing: '写真のファイルが見つかりません。フィルムストリップの「再リンク…」で選び直してください',
  quickProjectUnknown: '設定の読み込みが終わっていないため、クイックプロジェクトのフォルダがまだ分かりません',
  openPresetMissing: (slug) =>
    `プリセット「${slug}」が見つからないため、ニュートラルな状態で開きました（設定 › RAW を開くときのプリセット）`,
  sidecarIgnored: (detail) => `サイドカーを読み込めないため使っていません: ${detail}`,
  unreadable: '読み込めません',
  projectDropped: (ignored) =>
    `ドロップした project.silverbox を開きました。一緒にドロップしたほかの ${ignored} 個のファイルは開いていません`,
  projectOpenFailed: (dir, detail) => `${dir} のプロジェクトを開けませんでした: ${detail}`,
  projectCorrupt: (dir, detail) => `${dir} の project.silverbox が壊れているため、開けませんでした: ${detail}`,

  sidecarUnreadable: (detail) => `ディスクのサイドカーを読み込めません。現在の編集をそのまま使います（${detail}）`,
  sidecarRemoved: 'サイドカーがディスクから削除されました。現在の編集をそのまま使います',
  sidecarChanged: 'サイドカーがディスクで変更されました。再読み込みすると、保存していない編集は失われます',
  sidecarReloaded: 'サイドカーをディスクから再読み込みしました',
  legacyImportFailed: (detail) => `以前のサイドカーを取り込めませんでした: ${detail}`,
  legacyUnreadable: (detail) => `以前のサイドカーを読み込めないため、取り込んでいません: ${detail}`,

  undoBlocked: (action, label, file) =>
    `${cannotUndoJa(action, label)}。${file} を開けません（ファイルがない場合は、フィルムストリップの「再リンク…」で選び直してからもう一度試してください）`,
  undoOtherProject: (action, label) => `${cannotUndoJa(action, label)}。その後に別のプロジェクトへ切り替わっています`,

  cannotConnectKind: (kind) => `${kindJa(kind)}のノードは、この端子に接続できません`,
  noShaderNode: 'シェーダーのノードがありません',
  paramNameInvalid: (name) => `「${name}」は WGSL の名前として使えません`,
  paramNameTaken: (name) => `パラメータ「${name}」は既にあります`,
  paramRangeInvalid: '最小値、最大値、既定値の組み合わせが正しくありません',

  spotLimit: (limit) => `スポットは ${limit} 個までのため、追加していません`,

  dcpCurveFlattened:
    'DCP プロファイルのトーンカーブを使うため、写真側のトーンカーブをフラットにしました（⌘Z で取り消し）',
  adobeColorCurve: 'Adobe Color（ローカル）用のトーンカーブに切り替えました（⌘Z で取り消し）',
  noAdobeStandard: (camera) => `${camera} 用の Adobe Standard の DCP がこの Mac に見つかりません`,
  noAdobeColor: '「Adobe Color」のプリセット（Adobe Color.xmp）がこの Mac にないか、読み込めません',

  pasteRejected: `${WOULD_NOT_OPEN}、貼り付けませんでした`,
  presetRejected: (name) => `${WOULD_NOT_OPEN}、「${name}」を適用しませんでした`,
  presetApplied: (name, n) => `「${name}」を ${n} 枚に適用しました`,
  incompatibleFamily: (family, n) => `${n} 枚の${familyJa(family)}（ノードの構成が合いません）`,
  libraryReadFailed: (slug) => `ライブラリの「${slug}」を読み込めませんでした`,
  vendored: (name) => `「${name}」をこのプロジェクトに取り込みました`,
  vendoredAs: (name, slug) => `「${name}」を「${slug}」としてこのプロジェクトに取り込みました（同じ名前が既にあるため）`,
  projectLookReadFailed: (slug) => `このプロジェクトの共通ルック「${slug}」を読み込めませんでした`,
  publishedToLibrary: (name) => `「${name}」をライブラリに反映しました`,
  notAPreset: (file) => `「${file}」はプリセットでも共通ルックでもないため、取り込んでいません`,
  importedToLibrary: (name) => `「${name}」をライブラリに取り込みました`,

  dustSetNeedsRaw: 'ゴミ取りセットは、読み出し枠を持つ RAW 写真からのみ保存できます',
  dustSetNoSpots: 'この写真にはスポットがありません（先にゴミを取ってください）',
  dustSetSaved: (name, n) => `ゴミ取りセット「${name}」を保存しました（${n} 点）`,
  dustSetReadFailed: (slug) => `ゴミ取りセット「${slug}」を読み込めませんでした`,
  dustSetApplied: (name, n) => `ゴミ取りセット「${name}」を ${n} 枚に適用しました`,
  dustSetDeleted: 'ゴミ取りセットを削除しました',
  dustSkipNoFrame: (photo) => `${photo}（読み出し枠を持つ RAW ではありません）`,
  dustSkipOutside: (photo) => `${photo}（枠内に入るスポットがありません）`,
  dustSkipLimit: (photo, existing, added, limit) => `${photo}（既存 ${existing} + ${added} が上限の ${limit} を超えるため拒否）`,
  dustSkipNoNode: (photo) => `${photo}（スポット修正のノードに追加できませんでした）`,

  sharedLookApplied: (look, n) => `共通ルック「${look}」が変更されました。${n} 枚に反映しました（⌘Z で取り消し）`,
  sharedLookPending: (look) => `共通ルック「${look}」が変更されました。保存していない編集があるため、まだ反映していません`,
  sharedLookMissing: (slug) => `共通ルック「${slug}」が見つかりません。リンクは残しています`,
  sharedLookNeedsFamily: '共通ルックに含める項目を 1 つ以上選んでください',
  alreadyLinked: 'この写真は既に共通ルックにリンクしています。先にリンクを外してください',
  sharedLookCreated: (name) => `共通ルック「${name}」を作成し、この写真をリンクしました`,
  sharedLookReadFailed: (slug) => `共通ルック「${slug}」を読み込めませんでした`,
  sharedLookCorrupt: (slug) => `共通ルック「${slug}」のファイルが壊れています`,
  sharedLookCorruptNotLinked: (slug) => `共通ルック「${slug}」のファイルが壊れているため、リンクできませんでした`,
  sharedLookNoFamiliesToFollow: (slug) => `共通ルック「${slug}」には、従える現像の項目がありません`,
  sharedLookNoFamilies: (slug) => `共通ルック「${slug}」には、現像の項目がありません`,
  sharedLookNoFamily: (slug, family) => `共通ルック「${slug}」には、${familyJa(family)}がもうありません`,
  linked: (n, look, followed, individual) =>
    `${n} 枚を「${look}」にリンクしました（共通ルックに従う項目 ${followed}、個別調整の項目 ${individual}）`,
  skippedAlreadyLinked: (n) => `。リンク済みの ${n} 枚はスキップしました`,
  revertRejected: `${WOULD_NOT_OPEN}、共通ルックに合わせませんでした`,
  sharedLookNotDeleted: (slug) => `共通ルック「${slug}」を読み込めないため、削除していません`,
  sharedLookDeleted: (n) => `共通ルックを削除し、${n} 枚のリンクを解除しました`,
  publishNoProject: 'プロジェクトを開いていないため、共通ルックに反映できません',
  publishNoLink: 'この写真は共通ルックにリンクしていないため、反映できません',
  publishNeedsFamily: '共通ルックに反映する項目を 1 つ以上選んでください',
  publishReadFailed: (slug) => `共通ルック「${slug}」を読み込めないため、反映していません`,
  publishCorrupt: (slug) => `共通ルック「${slug}」のファイルが壊れているため、反映していません`,
  published: (look, n) => `共通ルック「${look}」に反映し、${n} 枚を更新しました`,

  folderReadFailed: (dir, detail) => `${dir} を読み込めませんでした: ${detail}`,
  looksImported: (n, existing, unreadable) =>
    `${n} 件のサイドカーを取り込みました（取り込み済み ${existing} 件、読み込めないもの ${unreadable} 件はスキップ）`,
  relinkMismatch: (file) => `${file} は元の写真と内容が異なります。このファイルにリンクしますか？`,
  relinkNotFound: (dir) => `${dir} に一致する写真が見つかりませんでした`,
  batchRunning: '一括書き出しの実行中です',
  onlyQuickProject: '新しいプロジェクトとして保存できるのは、クイックプロジェクトだけです',
  destinationInsideQuick: '保存先に、クイックプロジェクトの中のフォルダは選べません',
  moveFailed: (detail) => `プロジェクトのファイルを移動できませんでした: ${detail}`,
  savedAsProject: (name, counts) => `プロジェクト「${name}」として保存しました（${counts}）`,
  movedCount: (n) => `移動 ${n} 件`,
  noLookCount: (n) => `編集なし ${n} 件`,
  failedCount: (n) => `失敗 ${n} 件`,

  rendererFailed: (detail) => `描画の処理が失敗したため、${NOTHING_WRITTEN}（${detail}）`,
  previewRefused: (detail) => `プレビューでこの写真を扱えないため、${NOTHING_WRITTEN}（${detail}）`,
  otherPhotoOpened: '別の写真が開かれました',
  lookUnreadable: (detail) => `編集のファイルを読み込めないため、${NOTHING_WRITTEN}（${detail}）`,
  photoChanged: `書き出し中に別の写真へ切り替わったため、${NOTHING_WRITTEN}`,
  outputsInterrupted: '書き出し中に別の写真が開かれたため、残りの出力は書き出していません',
  batchStopped: '一括書き出しが途中で止まりました',
  reopenFailed: (path, detail) => `${path} を開き直せませんでした: ${detail}`,

  lutNotLoaded: (path) => `LUT ファイルを読み込めないため、適用せずに書き出しました（${path}）`,
  imageNodeNotLoaded: (path) => `画像のノードのファイルを読み込めないため、使わずに書き出しました（${path}）`,
  shaderNotCompiled: (node) => `カスタムシェーダー「${node}」をコンパイルできないため、適用せずに書き出しました`,
  denoiseNoModel:
    'ノイズ除去のモデルをダウンロードしていないため、適用せずに書き出しました（インスペクターでダウンロードを許可してから、もう一度書き出してください）',
  denoiseFailed: (detail) => `ノイズ除去が失敗したため、適用せずに書き出しました: ${detail}`,
  externalSkipped: '一括書き出しでは外部コマンドを実行しないため、外部コマンドのノードを適用せずに書き出しました',
  dcpNotLoaded: (detail) => `DCP プロファイルを読み込めないため、適用せずに書き出しました（${detail}）`,
  adobeColorNotLoaded: (detail) => `Adobe Color のプロファイルを読み込めないため、適用せずに書き出しました（${detail}）`,
  exportedWithoutSharedLook: (slug) =>
    `共通ルック「${slug}」が見つからないため、この写真に保存されている値で書き出しました`,

  saveNoPhoto: '写真を開いていません',
  saveUnreadable: 'この写真の編集のファイルを読み込めません。保存すると上書きされるため、先にファイルを直してください',
  saveNoLookFile: 'この写真には、編集を保存するファイルがありません',
  stillUnsaved: '保存した後も、開いている写真に保存していない編集が残っています',
  selectionKeptChanging: '保存先を確認している間に選択が変わり続けました。もう一度書き出してください',
  saveFailed: (detail) => `開いている写真を保存できませんでした: ${detail}`,
  editedWhileSaving: '保存している間に、開いている写真が編集されました。もう一度書き出してください',
};

export const notices = { en, ja };
