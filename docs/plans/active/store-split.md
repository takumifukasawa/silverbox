# store-split — decompose appStore.ts (task-orchestrate)

- 開始: 2026-11-26
- 状態: 準備（タスク分解のユーザー合意待ち）
- spec: `docs/spec/store-split.md`（受け入れ条件の正）
- 関連: `docs/brief-bank/appstore-decomposition.md`, `docs/decisions/0005-store-split-context.md`
- ブランチ: `refactor/store-split`（main へは全タスク + 最終レビュー後にマージ）

## 目的

`appStore.ts`（9,987 行）を、動作を変えずに `storeTypes.ts` /
`graphOps.ts` / `storeContext.ts` / `slices/*` に分ける。

## 受け入れ条件

spec の「受け入れ条件」1〜6。機械判定は `harness check`（typecheck、
unit、`store slices do not import each other`、`verify suite (electron)`）。

## タスク分解（依存順。1 タスク = 1 実装役 = 1 コミット）

案。ブリーフの 11 スライスに、ブリーフに無かった 2 つ（CLI と、ノード資源）を足した。

| # | 抽出先 | 中身（今の appStore.ts の範囲の目安） | model |
|---|---|---|---|
| T01 | `storeTypes.ts` + `graphOps.ts` | `AppState` と型（174〜約 1800 行）、`create` より上のモジュール関数・キャッシュ・タイマー（約 1800〜3248 行） | opus |
| T02 | `storeContext.ts` | `create` 本体の `return {` より前の共有部分（3249〜4328 行） | opus |
| T03 | `slices/uiSlice.ts` | 通知・ダイアログ・表示切替・renderer・histogram/scope・gpuError | sonnet |
| T04 | `slices/exportSlice.ts` | exportImage / exportSelectedOutputs / exportLut / 出力ごとの上書き | sonnet |
| T05 | `slices/cliSlice.ts` | runCliRender / Check / Diff / ExtractLook / ExtractReferences | sonnet |
| T06 | `slices/spotsMasksSlice.ts` | マスク・スポット・修復シート | sonnet |
| T07 | `slices/presetSlice.ts` | presets の保存・適用・削除、previewLook、applyPresetToSelection | sonnet |
| T08 | `slices/sharedLookSlice.ts` | create/link/revert/unlink/delete/publish、shared-look の hot reload | sonnet |
| T09 | `slices/selectionSlice.ts` | フィルムストリップ選択、rating、flag、compare | sonnet |
| T10 | `slices/nodeResourcesSlice.ts` | 外部ツール・denoise・LUT・DCP・acrlook・WB 行列補正・シェーダー引数 | sonnet |
| T11 | `slices/graphSlice.ts` | グラフ編集、develop の変更系、geometry/lens、autoTone、Reset、copy/paste | opus |
| T12 | `slices/projectSlice.ts` | プロジェクト・フォルダ・relink・sidecar の取り込み・quick project | sonnet |
| T13 | `slices/sidecarSlice.ts` | saveGraph、hot reload、sidecar diff、updateSettings / reloadImageForSettings | sonnet |
| T14 | `slices/decodeSlice.ts` | openImageByPath と開く系 | opus |
| T15 | `slices/undoSlice.ts` | undo / redo（全エントリ種別を参照するので最後） | opus |

各タスクの受け入れ条件は共通（spec 1〜6）＋「その範囲の state と action が
新ファイルに移り、appStore.ts の `create` に spread が 1 行増える」。
触ってよい範囲は `src/renderer/store/**` のみ（T01 は `.harness/checks.sh`
も不要。検査は登録済み）。

## 決定ログ

- 2026-11-26: 進め方（ユーザー合意）: task-orchestrate、ブリーフの分け方、
  スライスごとに全検証、作業ブランチ、fresh-seed 6 か所の統合は範囲外。
- 2026-11-26: 共有部分はコンテキスト方式、appStore.ts は入口として残す、
  verify 一式を checks.sh に登録（決定 0005）。

## 進捗ログ

- 2026-11-26: 準備。spec・決定 0005・検査 2 本（slice 相互 import 禁止、
  verify suite）を登録。ベースラインの verify suite を計測中。
