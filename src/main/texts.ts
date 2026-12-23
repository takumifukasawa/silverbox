/**
 * Texts main itself shows: the titles, buttons and file type names of the native dialogs
 * (docs/spec/i18n.md L3). Same shape as an area of src/renderer/i18n/. What the CLI prints and
 * the console log are never translated.
 */
import { app } from 'electron';
import { resolveLanguage, type LanguageSetting } from '../../shared/language';
import { readSettings } from './settings';

const en = {
  open: 'Open',
  save: 'Save',
  openImageTitle: 'Open image',
  images: 'Images (RAW / JPEG)',
  imagesWithPng: 'Images (RAW / JPEG / PNG)',
  openDcpTitle: 'Choose DCP file',
  dcp: 'DNG Camera Profile',
  openLutTitle: 'Choose LUT file',
  cubeLut: 'Cube LUT',
  importTitle: 'Import to library',
  presetOrLook: 'Preset / Look',
  folderTitle: 'Choose folder',
  exportImageTitle: 'Export image',
  exportLutTitle: 'Export LUT',
  tiff16: 'TIFF (16-bit)',
  adobeCubeLut: 'Adobe Cube LUT',
};

const ja: typeof en = {
  open: '開く',
  save: '保存',
  openImageTitle: '画像を開く',
  images: '画像（RAW / JPEG）',
  imagesWithPng: '画像（RAW / JPEG / PNG）',
  openDcpTitle: 'DCP ファイルを選択',
  dcp: 'DNG カメラプロファイル',
  openLutTitle: 'LUT ファイルを選択',
  cubeLut: 'Cube LUT',
  importTitle: 'ライブラリに取り込む',
  presetOrLook: 'プリセット / 共通ルック',
  folderTitle: 'フォルダを選択',
  exportImageTitle: '画像を書き出し',
  exportLutTitle: 'LUT を書き出し',
  tiff16: 'TIFF（16 ビット）',
  adobeCubeLut: 'Adobe Cube LUT',
};

/**
 * The texts in the language of the settings, read at the moment a dialog opens. A dialog must open
 * also when the settings cannot be read (or written the first time): it then follows the OS.
 */
export async function mainText(): Promise<typeof en> {
  const language = await readSettings().then(
    (settings) => settings.language,
    (): LanguageSetting => 'system'
  );
  return { en, ja }[resolveLanguage(language, app.getLocale(), process.env['SILVERBOX_TEST'] === '1')];
}
