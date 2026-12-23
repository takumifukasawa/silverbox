/**
 * InspectorPanel and the editors inside it (tone curve, colour wheel, shader).
 *
 * The maps typed by an engine id name what the engine knows by that id: a new op, base tone, blend
 * mode or grading region does not compile without its names. An op's parameters are only strings
 * to the type checker; inspector.test.ts checks that every one is here.
 */
import type { BaseToneId } from '../engine/color/baseTone';
import type { BlendMode } from '../engine/graph/blendModes';
import type { GradingRegion } from '../engine/graph/developNode';
import type { OpKind } from '../engine/graph/ops';
import { labels } from './labels';

/** The one-op nodes: title and parameters, in the engine's words. */
const opTitlesEn: Record<OpKind, string> = {
  exposure: 'Exposure',
  whitebalance: 'White Balance',
  contrast: 'Contrast',
  tonecurve: 'Tone Curve',
  saturation: 'Saturation',
  vibrance: 'Vibrance',
  brightness: 'Brightness',
};

const opParamsEn: Record<OpKind, Record<string, string>> = {
  exposure: { ev: 'Exposure (EV)' },
  whitebalance: { temp: 'Temp', tint: 'Tint' },
  contrast: { amount: 'Contrast' },
  tonecurve: { shadows: 'Shadows', darks: 'Darks', lights: 'Lights', highlights: 'Highlights' },
  saturation: { amount: 'Saturation' },
  vibrance: { amount: 'Vibrance' },
  brightness: { amount: 'Brightness' },
};

const opParamsJa: typeof opParamsEn = {
  exposure: { ev: '露光量（EV）' },
  whitebalance: { temp: '色温度', tint: '色かぶり補正' },
  contrast: { amount: 'コントラスト' },
  tonecurve: { shadows: 'シャドウ', darks: 'ダーク', lights: 'ライト', highlights: 'ハイライト' },
  saturation: { amount: '彩度' },
  vibrance: { amount: '自然な彩度' },
  brightness: { amount: '明るさ' },
};

const baseTonesEn: Record<BaseToneId, string> = {
  none: 'None',
  reinhard: 'Reinhard',
  sigmoid: 'Sigmoid',
  agx: 'AgX',
  agx_punchy: 'AgX Punchy',
  aces: 'ACES',
};

// all but `none` are names of published transforms
const baseTonesJa: typeof baseTonesEn = { ...baseTonesEn, none: 'なし' };

const blendModesEn: Record<BlendMode, string> = {
  normal: 'Normal',
  multiply: 'Multiply',
  screen: 'Screen',
  overlay: 'Overlay',
  'soft-light': 'Soft Light',
  'hard-light': 'Hard Light',
  darken: 'Darken',
  lighten: 'Lighten',
  color: 'Color',
  luminosity: 'Luminosity',
};

const blendModesJa: typeof blendModesEn = {
  normal: '通常',
  multiply: '乗算',
  screen: 'スクリーン',
  overlay: 'オーバーレイ',
  'soft-light': 'ソフトライト',
  'hard-light': 'ハードライト',
  darken: '比較（暗）',
  lighten: '比較（明）',
  color: 'カラー',
  luminosity: '輝度',
};

/** Lower case: inspector.css capitalizes the name over a wheel, the luminance field's name keeps it. */
const regionsEn: Record<GradingRegion, string> = {
  shadows: 'shadows',
  midtones: 'midtones',
  highlights: 'highlights',
  global: 'global',
};

const regionsJa: typeof regionsEn = {
  shadows: 'シャドウ',
  midtones: '中間調',
  highlights: 'ハイライト',
  global: 'グローバル',
};

const en = {
  selectNode: 'Select a node to edit it.',

  opTitles: opTitlesEn,
  opParams: opParamsEn,

  // Develop
  develop: 'Develop',
  resetDevelop: 'Reset Develop',
  resetDevelopTip: 'Reset this Develop node to the fresh-open defaults for this photo (one undo entry)',
  linkedLook: (name: string) => `Shared look: ${name}`,
  linkedLookReset: 'Reset to shared look',
  linkedLookResetTip: "Go back to the shared look's values for everything it covers",
  linkedLookUnlink: 'Unlink from shared look',
  linkedLookUnlinkTip: 'Stop following the shared look; the photo keeps the way it looks now',
  forked: 'Edited on this photo',
  forkedRevert: 'Match',
  forkedRevertTip: "Match the shared look: replace this section's values with the look's",

  profile: 'Profile',
  profileSource: 'Source',
  profileSourceName: 'Profile source',
  profileBuiltin: 'Built-in',
  profileDcp: 'DCP file…',
  profileAcrLook: 'Adobe Color (local)',
  chooseDcp: 'Choose DCP file…',
  loading: 'Loading…',
  /** `detail` is what the reader reported, never translated. */
  loadFailed: (detail: string | null): string => detail ?? 'Failed to load',
  noFile: 'No file chosen',

  baseTone: 'Base Tone',
  baseToneTip: 'Hover a choice to preview it; click to apply',
  baseTones: baseTonesEn,
  baseToneWithDcp:
    'This DCP has its own tone curve, so a base tone applies tone twice. None is recommended with this DCP.',

  basic: 'Basic',
  eyedropper: 'Eyedropper',
  eyedropperPicking: 'Click the image…',
  wbEyedropperTip: 'Pick a neutral point in the image to set white balance (Esc to cancel)',

  toneCurve: 'Tone Curve',
  curveChannel: 'Curve channel',
  curveReset: 'Reset',
  curveReadout: (input: number, output: number) => `in ${input} / out ${output}`,
  curveHint: 'click: add point · drag to edit',
  curveDeleteHint: 'double-click a point to remove it',
  /** Over the Region sliders and the splits between the regions. */
  curveRegion: 'Region',

  hsl: 'HSL',
  hslChannel: 'HSL channel',
  hue: 'Hue',
  saturation: 'Saturation',
  luminance: 'Luminance',
  bw: 'B&W',
  bwEnable: 'Convert to Black & White',

  grading: 'Color Grading',
  regions: regionsEn,
  regionLuminance: (region: string) => `${region} luminance`,
  wheelTip: 'Drag to tint · double-click to reset',

  detail: 'Detail',
  sharpening: 'Sharpening',
  noiseReduction: 'Noise Reduction',
  detailHint: 'Preview is downsampled — judge sharpening/NR at 100% zoom or in the exported file.',
  effects: 'Effects',

  /** The Develop rows by their path in DevelopParams. */
  developRows: {
    'profile.amount': 'Amount',
    'basic.temp': 'Temp',
    'basic.tint': 'Tint',
    'basic.ev': 'Exposure',
    'basic.contrast': 'Contrast',
    'basic.highlights': 'Highlights',
    'basic.shadows': 'Shadows',
    'basic.whites': 'Whites',
    'basic.blacks': 'Blacks',
    'basic.saturation': 'Saturation',
    'basic.vibrance': 'Vibrance',
    'toneCurve.parametric.highlights': 'Highlights',
    'toneCurve.parametric.lights': 'Lights',
    'toneCurve.parametric.darks': 'Darks',
    'toneCurve.parametric.shadows': 'Shadows',
    'toneCurve.parametric.shadowSplit': 'Shadow Split',
    'toneCurve.parametric.midtoneSplit': 'Midtone Split',
    'toneCurve.parametric.highlightSplit': 'Highlight Split',
    'grading.blending': 'Blending',
    'grading.balance': 'Balance',
    'detail.sharpen.amount': 'Amount',
    'detail.sharpen.radius': 'Radius',
    'detail.sharpen.masking': 'Masking',
    'detail.noiseLuminance.amount': 'Luminance',
    'detail.noiseLuminance.detail': 'Luminance Detail',
    'detail.noiseLuminance.contrast': 'Luminance Contrast',
    'detail.noiseColor.amount': 'Color',
    'detail.noiseColor.detail': 'Color Detail',
    'detail.noiseColor.smoothness': 'Color Smoothness',
    'effects.dehaze': 'Dehaze',
    'effects.clarity': 'Clarity',
    'effects.texture': 'Texture',
    'effects.grain': 'Grain',
    'effects.grainSize': 'Grain Size',
    'effects.grainRoughness': 'Roughness',
    'effects.vignette': 'Vignette',
    'effects.vignetteMidpoint': 'Midpoint',
  },

  // Custom shader
  customShader: (nodeId: string) => `Custom Shader — ${nodeId}`,
  shaderParams: 'Parameters',
  shaderParamRemove: (name: string) => `remove ${name}`,
  shaderParamName: 'Parameter name',
  shaderParamNamePlaceholder: 'Name',
  shaderParamFields: { min: 'min', max: 'max', default: 'default' },
  shaderParamAdd: '+ Add',
  shaderParamHint: 'Params become P.<name> (f32) in the shader body.',
  shaderCode: 'Shader (WGSL)',
  shaderCodeName: 'Editor content',
  shaderCodeHint:
    'fn shade(color, uv) → vec3f — color is linear Rec.2020 (working space). Applies 400ms after typing stops (⌘⏎ to apply now).',
  shaderCompiled: 'Compiled ✓',

  // Input: lens corrections
  input: 'Input',
  lens: 'Lens Corrections',
  lensProfile: 'Profile corrections (embedded)',
  lensNoProfile: 'No embedded profile (JPEG or non-Sony image)',
  lensRows: { distortion: 'Distortion', caRed: 'CA Red', caBlue: 'CA Blue', vignette: 'Vignetting' },

  // Mask
  mask: 'Mask',
  maskType: 'Mask type',
  maskTypes: { radial: 'Radial', linear: 'Linear', colorKey: 'Color Key' },
  maskEyedropperTip: 'Pick a pixel in the image to set hue/sat/lum (Esc to cancel)',
  maskRows: {
    cx: 'Center X',
    cy: 'Center Y',
    radius: 'Radius',
    feather: 'Feather',
    x0: 'X0',
    y0: 'Y0',
    x1: 'X1',
    y1: 'Y1',
    hue: 'Hue',
    hueRange: 'Hue Range',
    sat: 'Saturation',
    satRange: 'Sat Range',
    lum: 'Luminance',
    lumRange: 'Lum Range',
    softness: 'Softness',
  },
  maskInvert: 'Invert',

  // Spot removal and its dust sets
  spotRemoval: 'Spot Removal',
  spots: 'Spots',
  spotCount: (count: number, max: number) => `${count} spot${count === 1 ? '' : 's'} (${max} max)`,
  spotSelected: (n: number, count: number) => `Spot ${n} of ${count}`,
  spotRadius: 'Radius',
  spotRadiusTip: 'Double-click the canvas rim handle for the same control',
  spotFeather: 'Feather',
  spotsClear: 'Clear all',
  dustSets: 'Dust Sets',
  dustSetName: 'Set name',
  dustSetSave: 'Save',
  dustSetNeedsRaw: 'Only a RAW photo with a readout window can be saved as a dust set',
  dustSetApply: 'Apply',
  dustSetDelete: 'Delete',

  // Output
  output: 'Output',
  outputTip: 'sRGB-encoded display',
  outputName: 'Name',
  exportOverrides: 'Export Overrides',
  quality: 'Quality',
  longEdge: 'Long Edge',
  longEdgeFull: 'Full',
  metadata: 'Metadata',
  colorSpace: 'Color Space',
  sharpen: 'Sharpen',

  // Image
  image: 'Image',
  imageTip: 'Another file, to composite with or to mask by',
  referencedFile: 'Referenced File',
  file: 'File',
  choose: 'Choose…',
  imageMissing: "File not found — rendering solid gray until it's fixed or replaced.",

  // External command and denoise: both run outside the render and can fail
  external: 'External',
  externalTip: "Runs a command over this node's input",
  command: 'Command',
  commandHint:
    '{in} and {out} become temp file paths. No shell: double-quote a token to keep its spaces. The tool must write 8-bit output clamped to 0–255 (gmic: -cut 0,255 before the {out},uint8 suffix).',
  encoded: 'Encoded (sRGB)',
  encodedOnTip: 'sRGB-encoded TIFF round trip (what most external denoisers expect)',
  encodedOffTip:
    'Linear Rec.2020 TIFF round trip (for a color-space-aware tool; highlights above 1.0 clip at this boundary)',
  confirm: 'Confirm',
  confirmNotice: 'A fresh sidecar never auto-runs an external command.',
  runExternal: 'Run external tool',
  runExternalName: (command: string) => `Run external tool: ${command}`,
  externalRunning: 'Running external tool…',
  runFailed: (detail: string) => `Failed — rendering pass-through until it succeeds: ${detail}`,
  copy: 'Copy',
  copyErrorTip: 'Copy the full error text to the clipboard',

  denoise: 'Denoise',
  denoiseTip: 'In-engine ML noise reduction (NAFNet)',
  strength: 'Strength',
  strengthTip: 'How much of the denoised result to blend in (0 = off). A run takes seconds',
  model: 'Model Download',
  modelNotice: (size: string) =>
    `This node needs the NAFNet denoise model (~${size}), downloaded once and reused by every doc — never fetched without this explicit click.`,
  modelDownload: (size: string) => `Download denoise model (~${size})?`,
  denoiseRunning: 'Running denoise…',

  // LUT
  lut: 'LUT',
  lutTip: 'Applies a .cube film simulation or creative LUT of yours',
  lutMissing: 'File not found — the colors stay unchanged until it is fixed or replaced.',
  inputSpace: 'Input Space',
  amount: 'Amount',

  // Local tone
  localTone: 'Local Tone (experimental)',
  localToneTip: 'Scene-relative shadows and highlights: locality-aware, halo-resistant',
  shadowsHighlights: 'Shadows / Highlights',
  shadows: 'Shadows',
  localShadowsTip: 'Lifts pixels that are dark for their surroundings, relative to the whole scene (0 = off)',
  highlights: 'Highlights',
  localHighlightsTip: 'Darkens pixels that are bright for their surroundings, relative to the whole scene (0 = off)',
  advanced: 'Advanced',
  localRadius: 'Local Radius',
  localAmountTip: '0 = this node changes nothing',

  // Blend
  blend: 'Blend',
  blendMode: 'Mode',
  blendModeName: 'Blend mode',
  blendModeTip: 'How b is laid over a (Mix then fades between a and the result)',
  blendModes: blendModesEn,
  blendModeUnknown: (mode: string) => `${mode} (unknown, shown as Normal)`,
  blendParams: { amount: 'Mix (a → b)' } as Record<string, string>,

  reroute: 'Reroute',
  rerouteHint: 'Passes its input on unchanged.',
  otherOutput: 'Output: sRGB-encoded display.',

  history: 'History',
  historyStart: 'Start',
  historyStartTip: 'Before the oldest entry',
  /** What an entry changed, when that is several photos. */
  historyPhotos: (n: number) => (n === 1 ? '1 photo' : `${n} photos`),
  historyRowTip: (label: string, about: string) => `${label} (${about})`,
};

const kindsJa = labels.ja.kinds;

const ja: typeof en = {
  selectNode: 'ノードを選択すると、ここで編集できます。',

  opTitles: kindsJa,
  opParams: opParamsJa,

  develop: '現像',
  resetDevelop: '現像をリセット',
  resetDevelopTip: 'この現像ノードを、この写真を初めて開いたときの値に戻します（取り消しは 1 回）',
  linkedLook: (name) => `共通ルック: ${name}`,
  linkedLookReset: '共通ルックにリセット',
  linkedLookResetTip: '共通ルックに含まれるすべての項目を、共通ルックの値に戻します',
  linkedLookUnlink: '共通ルックから外す',
  linkedLookUnlinkTip: '共通ルックに従うのをやめます。写真の見た目は変わりません',
  forked: 'この写真だけ個別調整中',
  forkedRevert: '合わせる',
  forkedRevertTip: '共通ルックに合わせます。この項目の値は共通ルックの値に置き換わります',

  profile: 'プロファイル',
  profileSource: '種類',
  profileSourceName: 'プロファイルの種類',
  profileBuiltin: '内蔵',
  profileDcp: 'DCP ファイル…',
  profileAcrLook: 'Adobe Color（ローカル）',
  chooseDcp: 'DCP ファイルを選択…',
  loading: '読み込み中…',
  loadFailed: (detail) => (detail ? `読み込めません: ${detail}` : '読み込めません'),
  noFile: '未選択',

  baseTone: 'ベーストーン',
  baseToneTip: 'マウスを乗せると写真で試せます。クリックで適用します',
  baseTones: baseTonesJa,
  baseToneWithDcp:
    'この DCP はトーンカーブを内蔵しています。ベーストーンと二重にかかるため、この DCP では「なし」をおすすめします。',

  basic: '基本補正',
  eyedropper: 'スポイト',
  eyedropperPicking: '写真をクリック…',
  wbEyedropperTip: '写真の中の無彩色の場所をクリックし、ホワイトバランスを合わせます（Esc で中止）',

  toneCurve: 'トーンカーブ',
  curveChannel: 'カーブのチャンネル',
  curveReset: 'リセット',
  curveReadout: (input, output) => `入力 ${input} / 出力 ${output}`,
  curveHint: 'クリックで点を追加、ドラッグで調整',
  curveDeleteHint: '点をダブルクリックで削除',
  curveRegion: '範囲',

  hsl: 'HSL',
  hslChannel: 'HSL の調整対象',
  hue: '色相',
  saturation: '彩度',
  luminance: '輝度',
  bw: '白黒',
  bwEnable: '白黒に変換',

  grading: 'カラーグレーディング',
  regions: regionsJa,
  regionLuminance: (region) => `${region}の輝度`,
  wheelTip: 'ドラッグで色を付け、ダブルクリックで元に戻します',

  detail: 'ディテール',
  sharpening: 'シャープ',
  noiseReduction: 'ノイズ軽減',
  detailHint: 'プレビューは縮小表示です。シャープとノイズ軽減は、100% 表示か書き出した画像で確認してください。',
  effects: '効果',

  developRows: {
    'profile.amount': '適用量',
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
    'toneCurve.parametric.highlights': 'ハイライト',
    'toneCurve.parametric.lights': 'ライト',
    'toneCurve.parametric.darks': 'ダーク',
    'toneCurve.parametric.shadows': 'シャドウ',
    'toneCurve.parametric.shadowSplit': 'シャドウの分割点',
    'toneCurve.parametric.midtoneSplit': '中間調の分割点',
    'toneCurve.parametric.highlightSplit': 'ハイライトの分割点',
    'grading.blending': 'ブレンド',
    'grading.balance': 'バランス',
    'detail.sharpen.amount': '適用量',
    'detail.sharpen.radius': '半径',
    'detail.sharpen.masking': 'マスク',
    'detail.noiseLuminance.amount': '輝度',
    'detail.noiseLuminance.detail': '輝度ディテール',
    'detail.noiseLuminance.contrast': '輝度コントラスト',
    'detail.noiseColor.amount': 'カラー',
    'detail.noiseColor.detail': 'カラーディテール',
    'detail.noiseColor.smoothness': 'カラーの滑らかさ',
    'effects.dehaze': 'かすみの除去',
    'effects.clarity': '明瞭度',
    'effects.texture': 'テクスチャ',
    'effects.grain': '粒子',
    'effects.grainSize': '粒子のサイズ',
    'effects.grainRoughness': '粒子の粗さ',
    'effects.vignette': '周辺光量補正',
    'effects.vignetteMidpoint': '中心点',
  },

  customShader: (nodeId) => `${kindsJa.custom} — ${nodeId}`,
  shaderParams: 'パラメータ',
  shaderParamRemove: (name) => `${name} を削除`,
  shaderParamName: 'パラメータ名',
  shaderParamNamePlaceholder: '名前',
  shaderParamFields: { min: '最小値', max: '最大値', default: '既定値' },
  shaderParamAdd: '+ 追加',
  shaderParamHint: 'パラメータは、シェーダーの中で P.<名前>（f32）として使えます。',
  shaderCode: 'シェーダー（WGSL）',
  shaderCodeName: 'シェーダーのコード',
  shaderCodeHint:
    'fn shade(color, uv) → vec3f の中身を書きます。color はリニア Rec.2020（作業色空間）です。入力を止めて 0.4 秒後に反映します（⌘⏎ ですぐに反映）。',
  shaderCompiled: 'コンパイル済み ✓',

  input: '入力',
  lens: 'レンズ補正',
  lensProfile: 'プロファイル補正（内蔵）',
  lensNoProfile: '内蔵プロファイルがありません（JPEG、またはソニー以外の画像）',
  lensRows: { distortion: 'ゆがみ', caRed: '色収差（赤）', caBlue: '色収差（青）', vignette: '周辺光量補正' },

  mask: 'マスク',
  maskType: 'マスクの種類',
  maskTypes: { radial: '円形', linear: '線形', colorKey: 'カラー範囲' },
  maskEyedropperTip: '写真の中の色をクリックし、色相・彩度・輝度を合わせます（Esc で中止）',
  maskRows: {
    cx: '中心 X',
    cy: '中心 Y',
    radius: '半径',
    feather: 'ぼかし',
    x0: '始点 X',
    y0: '始点 Y',
    x1: '終点 X',
    y1: '終点 Y',
    hue: '色相',
    hueRange: '色相の範囲',
    sat: '彩度',
    satRange: '彩度の範囲',
    lum: '輝度',
    lumRange: '輝度の範囲',
    softness: '境界のぼかし',
  },
  maskInvert: '反転',

  spotRemoval: 'スポット修正',
  spots: 'スポット',
  spotCount: (count, max) => `${count} 個（最大 ${max} 個）`,
  spotSelected: (n, count) => `スポット ${n} / ${count}`,
  spotRadius: '半径',
  spotRadiusTip: '写真の上の円の縁にあるハンドルでも変えられます',
  spotFeather: 'ぼかし',
  spotsClear: 'すべて削除',
  dustSets: 'ゴミ取りセット',
  dustSetName: 'セット名',
  dustSetSave: '保存',
  dustSetNeedsRaw: '読み出し枠を持つ RAW 写真でのみ保存できます',
  dustSetApply: '適用',
  dustSetDelete: '削除',

  output: '出力',
  outputTip: 'sRGB で表示します',
  outputName: '名前',
  exportOverrides: '書き出し設定の上書き',
  quality: '画質',
  longEdge: '長辺',
  longEdgeFull: '元のサイズ',
  metadata: 'メタデータ',
  colorSpace: '色空間',
  sharpen: 'シャープ',

  image: '画像',
  imageTip: '合成やマスクに使う、別の画像ファイルです',
  referencedFile: '参照ファイル',
  file: 'ファイル',
  choose: '選択…',
  imageMissing: 'ファイルが見つかりません。元の場所に戻すか選び直すまで、グレー一色で表示します。',

  external: '外部コマンド',
  externalTip: 'このノードへの入力を、外部のコマンドで処理します',
  command: 'コマンド',
  commandHint:
    '{in} と {out} は一時ファイルのパスに置き換わります。シェルは使いません。空白を含む引数は二重引用符で囲んでください。出力は 0〜255 に収めた 8 bit にしてください（gmic では {out},uint8 の前に -cut 0,255）。',
  encoded: 'sRGB で受け渡し',
  encodedOnTip: 'sRGB の TIFF で受け渡します（ほとんどの外部ノイズ除去ツールに合う形式です）',
  encodedOffTip:
    'リニア Rec.2020 の TIFF で受け渡します（色空間に対応したツール向け。1.0 を超えるハイライトは切り捨てます）',
  confirm: '実行の確認',
  confirmNotice: '開いたばかりのサイドカーに書かれた外部コマンドは、自動では実行しません。',
  runExternal: '外部コマンドを実行',
  runExternalName: (command) => `外部コマンドを実行: ${command}`,
  externalRunning: '外部コマンドを実行中…',
  runFailed: (detail) => `失敗しました。成功するまで入力をそのまま表示します: ${detail}`,
  copy: 'コピー',
  copyErrorTip: 'エラーの全文をクリップボードにコピーします',

  denoise: 'ノイズ除去',
  denoiseTip: 'アプリ内の機械学習モデル（NAFNet）でノイズを減らします',
  strength: '強さ',
  strengthTip: 'ノイズを除去した画像を混ぜる割合です（0 で無効）。処理には数秒かかります',
  model: 'モデルのダウンロード',
  modelNotice: (size) =>
    `このノードには NAFNet のノイズ除去モデル（約 ${size}）が必要です。ダウンロードは 1 回だけで、すべての写真で使えます。下のボタンを押すまでダウンロードしません。`,
  modelDownload: (size) => `モデルをダウンロード（約 ${size}）`,
  denoiseRunning: 'ノイズを除去中…',

  lut: 'LUT',
  lutTip: 'お持ちの .cube ファイル（フィルムシミュレーションやクリエイティブ LUT）を適用します',
  lutMissing: 'ファイルが見つかりません。元の場所に戻すか選び直すまで、元の色のまま表示します。',
  inputSpace: '入力色空間',
  amount: '適用量',

  localTone: 'ローカルトーン（試験中）',
  localToneTip: '周囲の明るさに応じてシャドウとハイライトを調整します。輪郭のにじみを抑えます',
  shadowsHighlights: 'シャドウ / ハイライト',
  shadows: 'シャドウ',
  localShadowsTip: '写真全体と比べて、周囲ごと暗い部分を明るくします（0 で無効）',
  highlights: 'ハイライト',
  localHighlightsTip: '写真全体と比べて、周囲ごと明るい部分を暗くします（0 で無効）',
  advanced: '詳細',
  localRadius: '局所の半径',
  localAmountTip: '0 にすると、このノードは何も変えません',

  blend: '合成',
  blendMode: 'モード',
  blendModeName: '合成モード',
  blendModeTip: 'a に b を重ねる方法です。「混合」で、a と重ねた結果の割合を決めます',
  blendModes: blendModesJa,
  blendModeUnknown: (mode) => `${mode}（不明。「通常」で表示）`,
  blendParams: { amount: '混合（a → b）' },

  reroute: '中継点',
  rerouteHint: '入力をそのまま次へ渡します。',
  otherOutput: '出力: sRGB で表示します。',

  history: '履歴',
  historyStart: '最初の状態',
  historyStartTip: '一番古い履歴より前の状態です',
  historyPhotos: (n) => `${n} 枚`,
  historyRowTip: (label, about) => `${label}（${about}）`,
};

export const inspector = { en, ja };
