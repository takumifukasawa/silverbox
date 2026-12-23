# vernia-ui — UI 部品の置き換えとデザインガイドライン

- 開始: 2026-12-23
- spec: [../../spec/vernia-ui.md](../../spec/vernia-ui.md)（受け入れ条件の正）
- 規則: [../../design/README.md](../../design/README.md)、決定 [0006](../../decisions/0006-vernia-ui.md)
- ブランチ: `feat/vernia-ui`（main へは全タスクと手触り確認の後にマージ）

## タスク

| # | 内容 | 主なファイル | 依存 |
|---|---|---|---|
| V1 | vernia-ui 0.4.0: `NumberField` に色の帯・対数の範囲・ダブルクリックで既定値（vernia-ui のリポジトリ） | `src/number/` | なし |
| T01 | kit、テーマ、書体、`styles.css` を領域ごとに分割、`check-ui-kit.mjs`、verify の共通ヘルパー、`ParamRow` | `ui/kit/`、`styles/`、`scripts/lib/` | なし |
| T02 | Inspector と中の部品（トーンカーブ、ホイール、シェーダー、ヒストグラム） | `InspectorPanel.tsx` ほか | T01 |
| T03 | Toolbar、プリセット、共有ルックのメニュー | `Toolbar.tsx` ほか | T01 |
| T04 | ダイアログ 4 種 | `ExportDialog.tsx` ほか | T01 |
| T05 | Canvas の操作列と写真の上の表示 | `CanvasView.tsx`、`CropOverlay.tsx` ほか | T01 |
| T06 | Filmstrip、ノードエディタ、パネルの境目 | `Filmstrip.tsx`、`NodeEditorPanel.tsx` ほか | T01 |
| T07 | 例外の一覧の整理、全画面の見た目の統一、残った色の除去 | 全体 | T02〜T06 |
| T08 | （T01 に吸収。0.4.0 が T01 の途中で公開されたため） | | |

T02〜T06 は worktree で並列に進め、1 つずつマージする。その後、全検査、レビュー、ユーザーの手触り確認の順に進める。

## 決定ログ

- 2026-12-23: 範囲・行の形・配色・大きさをユーザーが選択（決定 0006）。並列での実行も了承。
- 2026-12-23: vernia-ui の push と公開はユーザーの確認を取ってから行う。
- 2026-12-23: vernia-ui 0.4.0 が T01 の途中で公開された。T01 が 0.4.0 を使い、`ParamRow` は最初から `NumberField` 1 本（`track`、`scale: 'log'`、`defaultValue`）にした。T08 は T01 に吸収。

## 進捗

- 2026-12-23: ガイドライン、決定、spec、この計画を作成。
- 2026-12-23: T01 完了。kit（`src/renderer/ui/kit/`）、テーマ、Geist、`styles/` への分割、`check-ui-kit.mjs`（画面ごとの残りは `PENDING`）、`scripts/lib/ui.mjs`、Inspector の `ParamRow`。
- 2026-12-23: 残り（T02〜T07）は `features-next` を進めるセッションが引き継いだ（ユーザー了承）。作業は統合ブランチ `features-next-spec` で行い、`feat/vernia-ui`（`26330c6`）はそこへ merge 済み。T02〜T06 の後に、同じブランチで `features-next.md` の画面のタスクを進める。
- 2026-12-23: T06 完了（merge `0d8f546`）。副選択のノードの枠は琥珀色から白にした（琥珀色を使わない規則に合わせ、`verify-project3` の期待値も変更）。
- 2026-12-23: T05 完了。角度と半径は `ParamRow`。角度の表示は「18.0°」から「18°」になった。あわせて、切り抜き・スポットの操作列でのダブルクリックが表示を全体表示に戻していた以前からの不具合を直した。
- 2026-12-23: T04 完了。kit に `Dialog` / `DialogRow` を追加。設定画面の数値は、確定かドラッグの終わりに 1 回だけ保存される。
- 2026-12-23: T02 完了。kit に `Row` / `ParamField` を追加し、行のラベル幅を `--sb-label-width`（102 px）にそろえた。マスク・ノイズ除去・Local tone の数値は、入力しても行の範囲に収められる（写真の上のドラッグでは範囲の外にも置ける）。残りは T03 と T07。
- 2026-12-23: T03 完了。`PENDING` は 0 件になった。写真の情報は常に独立した行に出る。未保存の印は Save の角の点になった。プリセットと共通ルックのメニューは幅 300 px に固定した。残りは T07（画面タスクの後）。
- 2026-12-23: `verify-linkedlooks3` がときどき落ちていた原因は検査の待ち方。look ファイルが書かれた後に undo が積まれるのに、ファイルだけを待って数えていた。undo が積まれるのを待つようにした。余分に積まれていないことの検査は変えていない。
- 2026-12-23: T07 完了。全画面を撮って見比べ、行の高さ、チェックの左端、三角の印、メニューの面と影、ダイアログのボタンの並び、大文字と小文字をそろえた（規則は `docs/design/silverbox.md` の「文言」「メニューとダイアログ」）。設定画面の説明 5 行と、Inspector の Local Tone・Denoise・External の説明の一部は `title` に移した。狭い窓でプリセットのメニューが右端で切れていたのを直した。`check-ui-kit.mjs` の `PENDING` の仕組みは消し、例外は 3 件（フィルムストリップのセル、ヒストグラムのデータの色、カラーグレーディングの色相の円）が残る。
