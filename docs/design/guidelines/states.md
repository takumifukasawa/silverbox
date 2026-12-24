# 状態

値を入力する部品はすべて `disabled` と `invalid` を持つ。見た目は vernia-ui の共通の helper（`fieldStateAttrs`、`vernia-ui/field-state.css`）で揃え、部品ごとに作らない。

| 状態 | 見た目 |
|---|---|
| hover | 塗りを 1 段明るくする（`greys.inputHover` / `greys.controlHover`）。値の線は濃くする |
| focus | 外側に `ringWidth` の輪を `--vn-focus`（アクセント）で出す。キーボードで移ったときに必ず見えるようにする |
| ドラッグ中 | 値の線を太くし、速さの目盛りの帯を出す。離したら消す |
| 使えない（disabled） | 塗りを消して `greys.border` の 1 px の線だけにし、文字を `text.inert` に落とす。`cursor: not-allowed` |
| 値が不正（invalid） | エラーの色の輪だけで示す。⚠ などのアイコンは出さない。理由は `aria-invalid` と `aria-describedby` / `title` に持たせる |
| On / 選択 | アクセントの塗りか線。描き方は `onStyle`（`soft` = 下線のタブ・丸いスイッチ・値の線のあるバー、`flat` = 塗り） |
| 押されている（`Button` の `aria-pressed`） | 箱の下にアクセントの線を引く |
| どちらでもない（`Checkbox` の `mixed`） | 塗った四角に横線（ダッシュ）。On のチェックとは形で区別する |

どの状態でも箱の大きさを変えない（[layout.md](layout.md) の最後の節）。箱の高さは常に `controlHeight`（[tokens.md](tokens.md) の「大きさの規則」）。
