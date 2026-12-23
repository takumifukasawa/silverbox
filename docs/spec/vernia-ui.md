# vernia-ui への置き換え

見た目と操作の規則は [../design/README.md](../design/README.md)、理由は決定 [0006](../decisions/0006-vernia-ui.md)。ここには受け入れ条件を書く。

## 目的

silverbox の全画面の入力部品・色・文字・間隔を vernia-ui とガイドラインに揃える。画像の結果、保存形式、ショートカット、画面の配置は変えない。

## 受け入れ条件

### 共通

1. `src/renderer/ui/kit/` の外で、生の `<button>` / `<input>` / `<select>` と `vernia-ui` の import を使わない。例外は写真やグラフの上のハンドル・トーンカーブの点など部品でない操作面と、[silverbox.md](../design/silverbox.md) に挙げたもの。`scripts/check-ui-kit.mjs` が確かめ、例外はその中の一覧に理由と一緒に書く。
2. `src/renderer/styles/tokens.css` と `kit/theme.ts` の外の CSS / TSX に 16 進の色と `rgb()` を書かない（データの色と計算で作る色を除く）。同じ検査が確かめる。
3. 操作の結果は今と同じ: 値の範囲・刻み・丸め、保存される値、undo の段数、ショートカット、disabled の条件、`data-testid`。
4. 文字を入力している間はアプリのショートカットが動かず、欄を選んでいるだけなら動く。欄が使うキー（↑ ↓ Enter Escape Q）はアプリのショートカットと二重に動かない。
5. verify スクリプトは操作の書き方だけを直し、確かめる内容と件数を減らさない。

### パラメータの行

1. 1 行 = ラベル + `NumberField`。範囲のある値はバーを出す。
2. 行（ラベルか欄）のダブルクリックで既定値に戻る。WB の既定値は as-shot のまま。
3. 既定値から変わった行はラベルが明るくなる。
4. ドラッグ 1 回で増える undo は最大 1 段。同じ値を続けて動かしたときに 1 段にまとまる今の動き（store の `coalesceKey`）は変えない。Escape で取り消したドラッグは値を戻す。
5. 色温度・色かぶり・HSL・B&W は色の帯を出し、色温度は対数の範囲にする（vernia-ui 0.4.0 の公開後）。

### 書体

1. Geist をアプリに同梱し、CSP（`default-src 'self'`）のまま、オフラインで表示される。ライセンスを `THIRD_PARTY_NOTICES.md` に載せる。

## 範囲外

- 画面の配置の変更（[../ui-architecture.md](../ui-architecture.md)）、明るいテーマ、アイコンのセットの導入。
- `src/renderer/store/` の変更（store 分割の計画と重なるため。undo のために必要になったら統括に返す）。

## 未確定

- なし。
