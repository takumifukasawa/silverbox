# silverbox のデザインの差分

共通の規則は [guidelines/](guidelines/README.md)。ここには silverbox の値と、共通の規則から外れる点を書く。採用の理由は決定 [0006](../decisions/0006-vernia-ui.md)。

## テーマの値

`src/renderer/ui/kit/theme.ts` が `<html>` に 1 回だけ付ける。

| キー | 値 | 共通の既定との違い |
|---|---|---|
| `font.family` | Geist（同梱）、日本語は OS の書体 | 日本語の書体は同梱しない |
| `font.size` / `controlHeight` | 11 px / 18 px | 同じ |
| `padding` / `radius` / `gaps` | 8 px / 3 px / 6・9・18 px | 同じ |
| `accent` | #fa934e | 同じ |
| `greys.panel` | #121212 | 無彩色にした |
| `greys.input` / `greys.inputHover` | #222222 / #292929 | 無彩色にした |
| `greys.control` / `greys.controlHover` | #313131 / #3a3a3a | 無彩色にした |
| `greys.border` | #3f3f3f | 無彩色にした |
| `text.primary` / `muted` / `inert` | #eeeeee / #b4b4b4 / #7b7b7b | 無彩色にした |

**写真のまわりに色を置かない。** パネル・キャンバスの余白・ダイアログの灰はすべて R = G = B にする。色を持ってよいのは、アクセント、状態、下の「写真の上に描く色」と「意味を持つ色」、データそのもの（ヒストグラム、色の帯、サムネイル）だけ。

## silverbox だけの色（`--sb-*`）

vernia-ui のテーマに無い色は `src/renderer/styles/tokens.css` に `--sb-*` で置く。他の CSS と TSX に 16 進の色を書かない。

- **写真の上に描く色**（クロップ、マスク、スポット、ルーペ、写真の上のバッジ）は、アクセントを使わない。夕景や肌の上で橙が沈むため。今の色を保ち、暗い縁か二重線でどんな写真の上でも見えるようにする。
- **意味を持つ色**: 採用（緑）、除外（赤）、レーティング（黄）、調べているノード（紫）。どこに出ても同じ色にする。
- **注意と未保存**は `--vn-warning`、**エラー**は `--vn-error`。以前の琥珀色（#f0a832）はアクセントの橙と見分けにくいので使わない。
- **RGB のチャンネル色**（トーンカーブ、ヒストグラム）はデータの色としてそのまま使う。

## 部品

アプリのコードは vernia-ui を直接 import せず、`src/renderer/ui/kit/` の部品を使う。`vernia-ui/experimental` の props が変わったときに直す場所を 1 か所にするため。

| 用途 | 部品 | 備考 |
|---|---|---|
| パラメータの行 | `ParamRow`（ラベル + `NumberField`） | ラベルか欄のダブルクリック、欄の Backspace / Delete で既定値。def の `gradient` は欄の下端の色の帯、`scale: 'log'` は対数の範囲。入力した値はそのまま（範囲で clamp）、ドラッグとキーの値は def の刻みに丸める。undo のまとめ方は下の差分 |
| ラベルのないパラメータ（ホイールの輝度など） | `ParamField` | `ParamRow` の欄だけ。確定する値の規則は同じ。`onChange` の 2 つ目の引数で変化の元が分かる |
| 数値でない行（選択、ファイル名） | `Row` | ラベルの列の幅は `ParamRow` と同じ |
| 範囲のない数値、行でない数値 | `NumberField` | `data-testid` は入力中も消えない外側の要素に付く。`onChange` の 2 つ目の引数で変化の元（drag / type / step / reset）が分かる |
| 空にできる数値（書き出しの最大辺など） | `TextField numeric` | `NumberField` は空の値を持てない |
| On / Off | `Checkbox`、設定は `Switch` | |
| 2〜4 択 | `Segmented` | |
| 5 択以上、項目が増減する選択 | `Select` | 下の差分を参照 |
| 操作 | `Button`、`IconButton` | モードの切り替えは `aria-pressed` |
| 文字 | `TextField` | |
| ダイアログの枠 | `Dialog`（背景・見出し・本文・フッター）、行は `DialogRow`（ラベル + 欄） | 閉じる操作は呼ぶ側が決める（`onBackdropClick`、`onEscape`）。開いている間のキーは `kit/modal.ts` が決め、写真とグラフのショートカットは効かない（`editsDocument` を付けたダイアログの ⌘Z と ⌘S を除く） |
| Inspector の折りたたみ | `Section` | クラス名（`inspector-section*`）は今のまま |

欄やトグルにフォーカスがあるとき、その部品が使うキーはアプリのショートカットに渡さない。どのキーを誰が持つかは `kit/keys.ts` の `controlOwnsKey` 1 か所で決め、`App.tsx` と `CanvasView.tsx` のショートカットはそれを最初に見る。verify スクリプトは `scripts/lib/ui.mjs` で部品を操作する。

## 共通の規則からの差分

- **`Select` は OS の `<select>` に kit の見た目を付ける。** vernia-ui にメニュー部品が無く、OS のメニューはキー操作と画面端での位置決めが済んでいるため。vernia-ui に入ったら替える。項目に乗せて写真で試す一覧（ベーストーン、プリセット）は、今の自前の一覧を残す。
- **同じ値を続けてドラッグすると undo は 1 段にまとまる。** 共通の規則は「ドラッグ 1 回 = 1 段」だが、store が値ごとの固定のキーでまとめているため。store の分割が終わってから揃えるか決める。
- **カラーグレーディングのホイールは今の `ColorWheel` を残す。** 色相と彩度のずれを選ぶ部品で、1 つの色を選ぶ vernia-ui の色の部品とは値が違う。色と大きさだけトークンに揃える。
- **フィルムストリップのセルは生の `<button>` のまま。** サムネイルの全面がボタンで、文字を持つ `Button` の形に合わないため。中のメニューと選択は kit の部品を使う。
- **トーンカーブ、ノードエディタ、写真の上のハンドルは対象外の部品。** 色・文字・ボタンだけ揃え、当たり判定（`.crop-handle` など）は変えない。18 px の規則はパネルの部品に使い、写真の上のハンドルには使わない。
- **数値の欄の Alt + ↑ ↓ は 1 刻み。** 共通の規則は 0.1 刻みだが、行の値は def の刻みに丸めるため、それより細かく動かせない。色温度のような対数の行だけ、↑ ↓ が範囲の 1/1000、Alt + ↑ ↓ が 1 刻みになる。Shift は範囲の 10%。
- **文字で説明する行を残す場所**: エラー、写真が見つからないときの表示、最初の 1 回の案内、書き方を知らないと使えない欄（External のコマンド、シェーダーのコード）、表示と書き出しの結果が違うことの注意（Detail）、画面に手がかりのない修飾キー（クロップの ⌥）。言葉なしでは次の操作が分からないため。それ以外の説明は `title` に 1 行で書く。
- **`Button` の中の下向きの三角**は、押すとメニューが開く印（Add node、Presets、共通ルック）。文字の ▾ ではなく `toolbarIcons.tsx` の `CaretIcon` を使う。同梱の Geist に無い文字は、OS の書体の大きさと太さで出るため。

## 文言

- 英語の Section と Inspector の行の名前は語頭を大文字にする（「Export Overrides」「Long Edge」）。それ以外（ボタン、メニュー、ダイアログの行、選択肢、placeholder）は文の先頭だけ大文字にする（「Add node」「Long edge」「Preset name」）。
- ノードの Inspector の見出しは種類の名前だけにし、何をするノードかは見出しの `title` に書く。
- 画面に出す文字はすべて `src/renderer/i18n/` の辞書に英語と日本語の両方を書き、コードには直接書かない（仕様と日本語の用語は [../spec/i18n.md](../spec/i18n.md)）。

### 文字の足し方

1. 画面の区画のファイル（`src/renderer/i18n/toolbar.ts`、`inspector.ts` など）の `en` と `ja` に同じ名前で足す。片方だけだと型検査で落ちる。数や名前の入る文は関数にする（`exportManyTip: (n: number) => …`）。
2. 部品の中では `const t = useText('toolbar')` を呼び、`{t.save}`、`tip={t.saveTip}` のように使う。React の外では、文字が要るその時に `text('notices').saved(name)` を呼ぶ。main が出す窓の文字は `src/main/texts.ts` の `mainText()`。
3. 文字や、文字を持つ配列をモジュールの先頭の定数にしない。読み込んだ時の言語のまま変わらなくなる。部品の中で作る。
4. エンジンが返す種類や選択肢の名前は `ui/labels.ts`（`addKindLabel`、`optionLabel`）で訳す。`src/renderer/engine/` は言語を知らないままにする。エンジンと main が英語で書く失敗の理由は、`src/renderer/i18n/reasons.ts` に英文と日本語の組を足して訳す。
5. `scripts/lib/i18nScreens/` の区画のファイルに画面を足す。`npm run verify:i18n` が、英語の画面に日本語がないことと、日本語の画面に英語が残っていないことを確かめる。

直接書いた日本語は `scripts/check-i18n.mjs` が見つける。まだ訳していないファイルは、同じファイルの `NOT_TRANSLATED_YET` に残りの数を持つ。この数は減らすだけにする。

vernia-ui が自分で出す文字（数値の欄の説明など）は英語しかないので、日本語のときだけ `kit/vendorTips.ts` が置き換える。対応は `src/renderer/i18n/vendorTips.ts` に書く。

## 区画の境界

- ヘッダー、写真、Inspector、ノードエディタは同じ `--vn-panel` の面なので、境目に `--vn-border` の 1 px の線を引く。ドラッグで大きさを変えられる境目には、線の中央につまみ（36 × 3 px、`--vn-text-inert`）を常に出す。共通の規則（区切りに線を足さない）との違い。間隔だけでは、写真を開いていないときやノードエディタを閉じたときに、どこが境目でどこをドラッグできるのか分からなかったため。

## メニューとダイアログ

- メニューの面は `--vn-panel`、角丸は `--vn-radius-popup`（このアプリでは 6 px。vernia-ui の既定の 12 px は、余白 4 px のメニューには丸すぎるため `base.css` で上書きする。ダイアログも同じ）、1 px の輪と影は 1 種類にする。欄から開く一覧（ベーストーン）だけ、角丸を欄に合わせる。窓の右端からはみ出すときは左へずらす（`keepInWindow.ts`）。
- ダイアログのボタンは左から並べる。主な操作（`primary`）があるときは、閉じる・やめるの右に置く。

## 共通の規則へ戻すもの

`guidelines/` に silverbox で先に足した規則。render-riff の同じ文書にはまだ無い。

- [guidelines/inputs.md](guidelines/inputs.md) の「色の帯を持つ数値」「対数の範囲」「既定値に戻す」
- [guidelines/tokens.md](guidelines/tokens.md) の「灰を無彩色に上書きする」
