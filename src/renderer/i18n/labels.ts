/**
 * Names of things the engine knows by id, used on more than one screen (ui/labels.ts). Typed by
 * the id, so a new node kind or preset family does not compile without its names.
 */
import type { ExportMetadataPolicy, ExportSharpen } from '../../../shared/ipc';
import type { HslBand } from '../engine/graph/developNode';
import type { AddableKind } from '../engine/graph/graphDoc';
import type { PresetFamilyId } from '../engine/graph/presetFamilies';

const kindsEn: Record<AddableKind, string> = {
  custom: 'Custom shader',
  blend: 'Blend',
  mask: 'Mask',
  spots: 'Spots',
  image: 'Image',
  external: 'External',
  denoise: 'Denoise',
  lut: 'LUT',
  localtone: 'Local tone',
  output: 'Output',
  exposure: 'Exposure',
  whitebalance: 'White balance',
  contrast: 'Contrast',
  tonecurve: 'Tone curve',
  saturation: 'Saturation',
  vibrance: 'Vibrance',
  brightness: 'Brightness',
};

const kindsJa: typeof kindsEn = {
  custom: 'カスタムシェーダー',
  blend: '合成',
  mask: 'マスク',
  spots: 'スポット修正',
  image: '画像',
  external: '外部コマンド',
  denoise: 'ノイズ除去',
  lut: 'LUT',
  localtone: 'ローカルトーン',
  output: '出力',
  exposure: '露光量',
  whitebalance: 'ホワイトバランス',
  contrast: 'コントラスト',
  tonecurve: 'トーンカーブ',
  saturation: '彩度',
  vibrance: '自然な彩度',
  brightness: '明るさ',
};

const familiesEn: Record<PresetFamilyId, string> = {
  'basic-tone': 'Basic tone',
  wb: 'White balance',
  curves: 'Tone curve',
  hsl: 'HSL',
  bw: 'Black & White',
  grading: 'Color grading',
  effects: 'Effects',
  detail: 'Detail',
  geometry: 'Geometry (crop / straighten)',
  spots: 'Spot removal',
  masks: 'Masks',
  'custom-nodes': 'Custom / external / image / blend nodes',
};

const familiesJa: typeof familiesEn = {
  'basic-tone': '基本補正',
  wb: 'ホワイトバランス',
  curves: 'トーンカーブ',
  hsl: 'HSL',
  bw: '白黒',
  grading: 'カラーグレーディング',
  effects: '効果',
  detail: 'ディテール',
  geometry: '切り抜きと角度補正',
  spots: 'スポット修正',
  masks: 'マスク',
  'custom-nodes': 'カスタム / 外部コマンド / 画像 / 合成のノード',
};

const en = {
  kinds: kindsEn,
  families: familiesEn,
};

const ja: typeof en = {
  kinds: kindsJa,
  families: familiesJa,
};

/**
 * Choices whose id is also their English name ('minimal' → "Minimal", ui/labels.ts optionLabel):
 * only the Japanese is written here.
 */
const OPTION_NAMES_JA: Record<HslBand | ExportMetadataPolicy | ExportSharpen, string> = {
  // colour bands
  red: 'レッド',
  orange: 'オレンジ',
  yellow: 'イエロー',
  green: 'グリーン',
  aqua: 'アクア',
  blue: 'ブルー',
  purple: 'パープル',
  magenta: 'マゼンタ',
  // export metadata and output sharpening
  all: 'すべて',
  minimal: '最小限',
  none: 'なし',
  low: '弱',
  standard: '標準',
  high: '強',
};

export const optionNameJa = (id: string): string | undefined => (OPTION_NAMES_JA as Record<string, string>)[id];

export const labels = { en, ja };
