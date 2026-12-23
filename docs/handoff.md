# handoff — 現在地

<!-- 最終更新は絶対日付で。session-handoff が更新し、session-catchup が最初に読む。
     長期タスクの機械可読な進行状態は .harness/state/ に置き、ここには人間向けの要約だけ書く。 -->

最終更新: 2026-12-24

## いま何をしているか（1〜3 行）

2026-12-24: 機能の追加（[features-next](plans/active/features-next.md) の第 1・2 段階）、vernia-ui への置き換え、画面の言語の切り替え（[spec](spec/i18n.md)）、写真の切り替えで編集が混ざる不具合の修正が終わり、main に入れた。手触りの確認は後回しにする（ユーザー、2026-12-24）。
続きの第 3 波（[features-next-3](spec/features-next-3.md)）は、統合ブランチ `features-next-spec` で別のセッションが進めている。済んだものは main に入っている。

## 状態

| 項目 | 状態 | 出典 |
|---|---|---|
| 一括書き出し、書き出し設定の表示、TIFF、出力シャープ、再現情報、合成モード、遠近補正、グレイン、ノードエディタの操作 | main 済み。手触りは未確認 | `docs/plans/active/features-next.md` |
| UI の vernia-ui への置き換え | main 済み。`src/renderer/ui/kit/` を使う | `docs/spec/vernia-ui.md`、`node scripts/check-ui-kit.mjs` |
| 画面の言語（英語 / 日本語） | main 済み。文言は `src/renderer/i18n/` の辞書に両方書く | `docs/spec/i18n.md`、`npm run verify:i18n` |
| 写真の切り替え中の編集の持ち主 | 修正して main 済み。`documentPhoto()` と `lookTurn()` を使う | `docs/learnings.md`（2026-12-24） |
| ワイプ比較、スナップショット、履歴パネル、範囲別トーンカーブ、dehaze の適応、Adobe RGB | main 済み（第 3 波の前半） | `docs/spec/features-next-3.md` |
| ベーストーン（決定 0001 + 0002） | main 済み。None / Reinhard / Sigmoid / AgX / AgX Punchy / ACES の 6 種すべて残す（2026-11-24 ユーザー決定） | `docs/plans/completed/base-tone-stage.md`、`npm run verify:basetone` |
| Adobe Color (local) | Source の選択肢から非表示（フラグで戻せる） | `docs/decisions/0003-hide-acrlook-source.md` |
| スポイトのルーペ（WB / ColorKey 共通） | main 済み・手触り OK | `src/renderer/ui/PixelLoupe.tsx`、`npm run verify:loupe` |
| パネルのリサイズ・ノード欄の折りたたみ | main 済み・手触り OK。サイズは settings.json の `panelLayout` に保存 | `src/renderer/ui/PanelSplitters.tsx`、`npm run verify:panels` |
| localtone stage 1e-r（LLF ベースの局所トーン） | main 済み | `npm run verify:localtone` |
| base-match（LR デフォルト描画への自動一致） | 打ち止め（方針 B: 自前のニュートラル既定＋ベーストーン） | `docs/research/lr-base-gap.md` |
| agent-harness | 2.15.0。公開リポジトリへの push は `.githooks/pre-push` が検査する | `bash .harness/bin/harness doctor` / `check` |

## NEXT（依存順。順序制約があれば明記）

1. **手触りの確認**（ユーザー）。見る所: グレインの見た目、出力シャープの 3 段階の強さ、日本語の訳語、写真を続けて切り替えたときの編集、書き出し画面、ノードエディタの操作、遠近補正、dehaze。問題があれば main の上で直す。
2. **第 3 波の残り**（別のセッション）。写真の上のドラッグでの調整、ソフトプルーフ。HDR、AI マスク、修復、ノイズ除去のモデルの配布はユーザーの判断待ち。
3. **MCP サーバー**（[決定 0008](decisions/0008-ai-access-mcp-first.md)）。共通パッケージを待つ。始める前にユーザーに確認する。
4. **ランタイム依存と IPC**。レビュー（[architecture-audit.md](architecture-audit.md)）の P1 に沿って、Electron・sharp の更新検証、IPC 境界の強化、manifest 保存競合の再現・修正を進める。
5. **store 分割**（[store-split](plans/active/store-split.md)）は準備段階。MCP サーバーと同じ場所を触るので、順番を先に決める。

## 比較結果（2026-10-05、判断材料）

共通条件: as-shot WB・カメラ行列・レンズ補正 ON・シャープ 40/色NR 25。LR 基準は `test-artifacts/localtone-compare-assets/full/*_base_lr.jpg`。Δ = LR との輝度中央値差（stops）、彩度× = 粗い彩度指標の LR 比。

| scene | linear-raw Δ / 彩度× | LR Like (profile 0 + A7C2 curve; 旧称 B-1) | acrlook (100 + ACRLOOK curve) |
|---|---|---|---|
| DSC03298 | −1.66 / 0.38 | −0.46 / 0.96 | −0.10 / 0.85 |
| DSC04260 | −1.60 / 0.40 | −0.32 / 0.84 | −0.39 / 0.79 |
| DSC06787 | −1.42 / 0.47 | −0.33 / 0.78 | −0.51 / 0.64 |
| DSC07349 | −0.66 / 0.30 | +0.46 / 0.70 | +0.37 / 0.60 |
| DSC09305 | −1.61 / 0.31 | −0.49 / 0.74 | −0.62 / 0.61 |

読み: Adobe の look を入れない LR Like が、輝度・彩度とも acrlook と同等かそれ以上に LR に近い（彩度は 5/5 で LR Like が上）。acrlook の追加価値はこの 5 シーンでは見えない。sunset（DSC07349）の LR の青緑はどの案でも出ない。注意: acrlook の輝度差はここでは平均 −0.25 で、base-2 報告の「−0.03」とずれる（指標とマスクの違いか未調査）。

## 未確定事項（人間の判断待ち）

- look-extraction stage 2 の GO/NO-GO。
- GO 待ちのブリーフ: store-split リファクタ。
- 既知の小さな問題: 日本語・1440 px 幅で比較中のツールバーが 3 段になる。切り抜き中に 1440 px 幅で操作欄が A/B ボタンに重なる。1000 px 幅で長い通知が切れる。狭い窓でヒストグラムが写真を隠す。追加したノードが重なることがある。
- macOS のファイル選択の窓の日本語は、実機で未確認。

## このセッションで触らなかったが確認したもの

- 個人パスのルール: テスト写真は gitignore 済みの `test-assets/` シンボリックリンクか `SILVERBOX_TEST_*` 環境変数経由のみ。pre-commit の `no personal paths staged` 検査が機械的に止める（非公開フォルダ名は gitignore 済みの `.harness/private-patterns.local` に置く）。
