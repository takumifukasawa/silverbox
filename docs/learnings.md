# learnings — 踏んだ罠と対処

<!-- 書くのは「コードや git log から導出できないこと」だけ。
     形式は「症状 → 原因 → 対処（再発したらまず X を見る）」。日付は絶対日付。
     プロジェクト非依存のものには [harness候補] を付ける。harness-maintain が昇格を検討する。
     昇格先の優先順位: 検査スクリプト（check.sh）> スキル > AGENTS.core.md の文章 -->

## YYYY-MM-DD 例: タイトル
- 症状:
- 原因:
- 対処 / 再発したら:

## 2026-10-05 harness gc が数式を「リンク切れ」と報告する [harness候補]
- 症状: `harness gc` が local-adaptive-tone.md の座標表記（x0,y0 など）を対象にしたリンク切れ WARN を 8 件出す。
- 原因: 角括弧の直後に丸括弧が続く数式が、Markdown リンクの正規表現に一致している。
- 対処 / 再発したら: 実害なし。リンク先が座標・変数名ならこの誤検知。上流の gc.sh でコードスパン / 数式を除外するか、ターゲットに空白・カンマを含むものを除外するのが筋。

## 2026-10-05 harness init が既存の implementer エージェントと衝突する
- 症状: `harness init` が `.claude/agents/implementer.md` を CONFLICT にし、新版を `.harness/conflicts/` に置く。
- 原因: Silverbox は導入前から独自の implementer（エンジン不変条件・no-commit ルール入り）を持っている。
- 対処 / 再発したら: プロジェクト版を残す（ハーネス版の汎用 TDD 手順よりこちらが正）。`harness update` で再度 CONFLICT が出ても同じ判断でよい。

## 2026-10-05 個人パス検査のパターンはリポジトリに書けない
- 症状: 非公開フォルダ名を検査スクリプトに書くと、それ自体が漏洩になる。
- 原因: 検査対象と検査定義が同じリポジトリにある。
- 対処 / 再発したら: 汎用パターン（ホームディレクトリ配下の絶対パス等）だけ `scripts/check-no-personal-paths.sh` に置き、固有名は gitignore 済みの `.harness/private-patterns.local`（1 行 1 ERE）へ。別 PC では空なので、その PC で作り直す。

## 2026-12-23 アプリの `button {}` が vernia-ui のボタンを上書きする
- 症状: vernia-ui の CSS を `@import ... layer(vernia)` で読むと、`base.css` の要素セレクタ `button { background; border; padding }` が vernia-ui のボタン（◂ ▸、Button、Checkbox）の見た目を消す。
- 原因: layer に入っていない CSS は、詳細度に関係なく layer の中の CSS に勝つ。
- 対処 / 再発したら: アプリ側の要素セレクタは `button:where(:not([class*='vn-']))` のように vernia-ui の要素を外す。`:where()` で詳細度を上げないので、画面ごとの上書きは今までどおり効く。生の `input` / `select` に要素セレクタを足すときも同じ形にする。

## 2026-12-23 フォーカスした NumberField で Backspace がノードを消す
- 症状: vernia-ui の NumberField は `<div role="spinbutton">` なので、フォーカスがあっても React Flow は入力欄と見なさず、Backspace / Delete で選択中のノードを消す。
- 原因: React Flow は `input` / `select` / `textarea` / contenteditable と `.nokey` の中のキーだけを無視する。
- 対処 / 再発したら: kit の NumberField と Checkbox / Switch の外側に `nokey` を付けている。kit に新しいフォーカスを取る部品を足すときも `nokey` を付け、`kit/keys.ts` にその部品のキーを足す。

## 2026-12-23 verify を 1 本だけ直接回すと、全体の実行では通る検査が落ちる
- 症状: `npm run verify:ms4` が「autosave persists the arranged positions」の前の `waitForFunction(!graphDirty)` で timeout する。`npm run verify` の中では通る。
- 原因: 直接回すと `scripts/run-verify.mjs` の隔離（テスト画像のハードリンク、空の userData、空の project）が無く、手元の設定や前に残った sidecar の影響を受ける。同じコードを隔離して回すと 23 件すべて通る。
- 対処 / 再発したら: コードを疑う前に、`SILVERBOX_TEST_ARW` / `SILVERBOX_TEST_JPG` / `SILVERBOX_USER_DATA` / `SILVERBOX_TEST_PROJECT` に一時フォルダのパスを渡して回し直す（渡し方は `run-verify.mjs` の `setupIsolation`）。
