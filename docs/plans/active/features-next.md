# 次の機能群

- 開始: 2026-12-23
- 状態: 進行中
- spec: [../../spec/features-next.md](../../spec/features-next.md)
- レビュー: 仕様・計画と、実装後の差分の両方を Fable が見る（ユーザー指定、2026-12-23）

## 制約

- `feat/vernia-ui` の T02〜T06 が Inspector・ダイアログ・Canvas・ノードエディタを書き換えている。画面のコードはその merge の後に書く。描画・保存・書き出しのコードは先に進められる。
- `appStore.ts` を触るタスクは同時に 1 つだけにする。store 分割はこの計画と並行させない。

## 第 1 段階: spec にある 4 件

| # | 内容 | 主なファイル | 依存 |
|---|---|---|---|
| F1 | グレインの描画と保存 | `developNode.ts`、`engine/look/`、`verify-grain.mjs` | なし |
| F2 | 一括書き出しの処理（画面なし）。spec A2〜A12 のうち store と main の分 | `appStore.ts`、`shared/ipc.ts`、preload、`src/main/`、`verify-batchexport.mjs` | なし |
| F3a | 複数移動・複数削除・複数の無効化・追加と接続（画面なし） | `appStore.ts`、`undoStack.ts` | F2 |
| F3b | 中継ノード（画面なし） | `graphDoc.ts`、look 系の操作、`sidecar-spec.md` | F3a |
| F4a | 書き出し設定の表示（B） | `ExportDialog.tsx` | vernia-ui T04 |
| F4b | 一括書き出しの画面（A1・A3・A7・A8・A13） | `ExportDialog.tsx`、`App.tsx` | F2、F4a |
| F5 | グレインの Roughness の行 | `InspectorPanel.tsx` | F1、vernia-ui T02 |
| F6a | 範囲選択・画面移動・全体を表示・選択の保持・Delete の優先順 | `NodeEditorPanel.tsx`、`App.tsx` | F3a、vernia-ui T06 |
| F6b | 追加メニューと中継ノードの画面 | `NodeEditorPanel.tsx`、`Toolbar.tsx` | F3b、F6a、vernia-ui T03 |
| F7 | 全検査、Fable のレビュー、手触り確認 | — | 全部 |

- 取り込み先は `features-next-spec` ブランチ（`feat/vernia-ui` の `5063831` から分岐）。各タスクはここから worktree を切り、ここへ merge する。画面のタスクの前に `feat/vernia-ui` を取り込む。
- `package.json` の verify の登録行は vernia-ui と競合しうる。競合したら両方の行を残す。

## 第 2 段階以降: 候補

それぞれ着手前に spec を書く。1〜4 の spec は [../../spec/features-next-2.md](../../spec/features-next-2.md)。2〜4 は `imageExport.ts` を触るので F2 の merge の後に 1 つずつ進める。

| 順 | 機能 | 方針 |
|---|---|---|
| 1 | blend node の合成モード | GPU と CPU の式を対で書く。既定は今の動き。描画は画面を待たずに進められる |
| 2 | 出力シャープ | 縮小の後に掛ける |
| 3 | 16-bit TIFF | 読み戻しを 16-bit にする |
| 4 | 再現情報の埋め込み | メタデータ「all」のときだけ入れる |
| 5 | AdobeRGB、色域警告 | 配布できる ICC プロファイルのライセンス確認が先 |
| 6 | 遠近補正 | 手動の縦・横・回転から。マスクとスポットの座標変換を含むので、ブラシより先 |
| 7 | ワイプ比較 | 今の 2 画面比較とどちらを主にするか決める（DESIGN.md） |
| 8 | 写真上のドラッグでカーブ・HSL を動かす操作 | 今の値を動かすだけで、新しい色の道具は足さない |
| 9 | 履歴パネル | 今の undo の一覧を見せる |
| 10 | ブラシマスク | 点と太さの列で保存する。画像では保存しない（DESIGN.md） |
| 11 | HDR 書き出し | 16-bit の経路の後 |

着手の前にユーザーの判断か材料が要るもの:

- スナップショット: 名前付きの出力と git で大半が足りる。外す候補。
- ソフトプルーフ: プリンターのプロファイルは DESIGN.md の「作らないもの」と衝突する。sRGB と P3 の確認に絞るか外す。
- ソニー以外のレンズ補正: 試験用の写真が要る。
- AI マスク: 画像のマスクを文書に入れない決まりと衝突する。外部ツールの出力を image node で読む形で足りるかを先に調べる。

## 第 3 波: LR との日常操作の差と画質系（2026-12-24 ユーザー GO）

spec は [../../spec/features-next-3.md](../../spec/features-next-3.md)。衝突の管理: `CanvasView.tsx` は W1 → W4 → W5 の順、`appStore.ts` は同時 1 つ（W2a → W3）、`developNode.ts` は W6 → Q4 の順。

| # | 内容 | 依存 |
|---|---|---|
| W1 | ワイプ比較 | なし |
| W2a / W2b | スナップショット（形式と store / 画面） | なし / W2a |
| W3 | 履歴パネル v1 | W2a（appStore 枠） |
| W4 | TAT（写真上のドラッグで HSL・カーブ） | W1（CanvasView 枠） |
| W5 | ソフトプルーフ + 色域警告（sRGB / P3 限定） | W4（CanvasView 枠） |
| W6 | 範囲別トーンカーブ | なし |
| Q4 | シーン適応 dehaze | W6（developNode 枠） |
| R1〜R3 | 調査: AI マスク + 修復 / HDR / ICC | なし |
| D1, H1, M1, C1, A1 | denoise 配布、HDR、AI マスク、修復、AdobeRGB（調査とユーザー判断の後に切る） | R1〜R3 |

第 2 段階の候補との対応: #5=R3→A1、#7=W1、#8=W4、#9=W3、#11=R2→H1。スナップショットは「外す候補」だったが、2026-12-24 にユーザーが欲しいと明言したので入れる。ソフトプルーフは sRGB / P3 に絞る。ブラシマスク（#10）とソニー以外のレンズ補正は第 4 波へ。

- 2026-12-24: i18n セッション（branch i18n、docs/spec/i18n.md）と調整。i18n の merge まで features-next-spec へ画面の文言・src/renderer/ui/ を変える merge を入れない（エンジン・docs のみ可）。i18n 後の新しい UI 文言は src/renderer/i18n/ の辞書 + useText() で書く。W4 の merge は i18n の後にし、W4 が直書きした文言は merge 時に辞書へ移す。W5 は i18n 後のコミットから切る。

## 決定ログ

- 2026-12-23: 対象 4 件と候補を進めることをユーザーが決定。

- 2026-12-23: Fable が仕様と計画をレビュー（判定: 修正すれば着手してよい。高 3・中 12・低 2）。高の 3 件は該当コードを読んで確認し、すべて反映した。
- 2026-12-23: store 分割より機能を先にする。`appStore.ts` を触るのは F2・F3 だけで、分割の 15 タスクを待つより早い。
- 2026-12-23: ユーザーが次の 6 件を了承。一括書き出しは常に連番、一括では external node を実行しない、書き出し設定は既定値を編集できるまま実際の値を横に出す、グレインは同じ値で旧方式とほぼ同じ強さ、ノードエディタは左ドラッグ = 範囲選択・右ドラッグ = 移動・ホイールは今のまま、store 分割は機能の後。

## 進捗

- 2026-12-23: spec とこの計画の草案を作成。
- 2026-12-23: レビューを反映。F1 と F2 に着手。
- 2026-12-23: 第 2 段階の spec の草案を作成し、Fable のレビューと合成モードの描画（G1）を並行で開始。遠近補正の設計を調査中。
- 2026-12-23: F1 完了（`ccba164`）。粒子の RMS は旧方式の 1.007 倍（中間グレー、grain 50、Roughness 50）。暗い写真では中間調の重みのため旧方式より弱い（grain 80 で 0.090、旧 0.113）。main へ入れる前にユーザーが比較画像を承認する。
- 2026-12-23: F2 完了（`7eb3b2e`）。`verify:batchexport` 57 項目。画面（F4b）が使う store の入口は `batchExportPrecondition` / `startBatchExport` / `cancelBatchExport` / `clearBatchExport`。ダイアログを開いているだけの間の Esc と ←→、実行中に開くネイティブのダイアログの無効化は F4b で扱う。次は F3a。
- 2026-12-23: 遠近補正の設計を作成（`docs/spec/perspective.md`、`docs/brief-bank/perspective.md`）。Fable のレビュー待ち。タスクは K1〜K7。
- 2026-12-23: 第 2 段階の spec に Fable のレビューを反映。P3 の二重変換・16-bit TIFF・EXIF の指摘は sharp を直接呼んで再現した。順番は S0（ICC の修正）と G0（Electron での 16-bit の確認）→ F → G → H。`exportOnePath` の配線（`appStore.ts`）は F3a・F3b と同時に進めない。
- 2026-12-23: G1（合成モードの描画、`a14a081`）と F3a（ノードの複数操作、`16a62be`）を merge。画面用の store の入口は `moveNodes` / `removeNodesAndEdges` / `toggleNodesDisabled` / `addNodeFromPort`、メニューの一覧は `addableKindsForPort`。合成モードの選択欄は `nodeBlendMode` と `BLEND_MODES` を使う。
- 2026-12-23: 遠近補正の設計に Fable のレビューを反映。K2（計算だけの新規モジュール）を先に始める。次は F3b と K2、F3b の後に K1。
- 2026-12-23: K2（遠近補正の計算、`980a572`）を merge。`perspective.ts` だけが k を作る。次に 16-bit の読み戻し（Ga、`graphRenderer.ts` だけ）を始める。K1 は F3b の後、K3 は Ga の後。
- 2026-12-23: F3b（中継ノード、`3228907`）を merge。look の差分では、中継ノードの追加・移動・削除を位置と同じ扱いで出さない。プリセットは `custom-nodes` を選んだときだけ中継ノードを運び、選ばないときは直結に戻す（画素は同じ）。
- F6b で直すこと: 中継ノードを通った mask の線で、中継ノードの入力側から mask を足すと、新しい mask の入力が古い mask になる（`nodeEdits.ts` の `addNodeAtPort`。mask の port から足したときと同じく blend の `a` 側にする）。画面では `NodeEditorPanel.tsx` の削除できる種類の一覧と `nodeAutoLayout.ts` の大きさに `reroute` を足す。
- 2026-12-23: S0（P3 の ICC の修正、`064b4e2`）と G0（16-bit の確認、`99e96e3`）を merge。P3 の色が変わることは利用者の確認待ちで、確認まで main に入れない。次は出力シャープ（F）。
- 2026-12-23: Ga（16-bit の読み戻し `renderToPixels16`、`6993f55`）を merge。TIFF の書き出しは出力シャープの後に、`exportOnePath` で `renderToPixels` と差し替えて使う。
- 2026-12-23: `dd77f99`（F1・F2・G1・F3a・K2・F3b を合わせた状態）で `npm run verify` を 3 並列で回し、終了コード 0。S0 と Ga は含まない。
- 2026-12-23: K1（遠近補正の保存と型、`8b710d4`）を merge。K3（画像の描画）と K4（マスクとスポットの描画）を並行で開始。K3 と K4 が入るまで、`perspective` のある文書は補正なしで描画される。
- 2026-12-23: SH（出力シャープ、`0e42084`）を merge。TIFF では 16-bit のまま掛け、一様な色の許容値を 64/65535 にした（実測 41）。不正な `export.sharpen` は、`metadata`・`colorSpace` と同じく文書の読み込みエラーにする。画面は未実装で、F4a が `ExportDialog.tsx` の preset の保存と適用、書き出しの引数に `sharpen` を足す。強さは利用者の確認待ち。
- 2026-12-23: K3（遠近補正の画像の描画、`d23c440`）を merge。K5 への引き継ぎ: 全面の切り抜きで ±100 の最大縮小は約 1.6 倍。モアレが見えたのは Nyquist に近い周期模様だけで、実写ではほぼ見えない。「読み直しが 1 回」は検査がないので K5 で足す。
- 2026-12-23: K4（遠近補正のマスクとスポット、`b67af2f`）を merge。K7 への引き継ぎ: 中心とハンドルの位置は遠近に対応済み。円の輪郭と半径、線形マスクの帯は画像の中心での近似なので、K7 で実際の形を描く（`forwardMapSegment` で切ってから描く）。
- 2026-12-23: TF（16-bit TIFF の書き出し、`1ab833b`）を merge。F4b への引き継ぎ: 形式の選択は `startBatchExport({ format })` か `settings.export.format`。TIFF の解像度が 25.4 ppi と記録される点は、H で JPEG と同じ 72 ppi に直す。
- 2026-12-23: RI（再現情報、`267bfeb`）を merge。ホワイトバランスが仮の値（`temp: 0`）の look を `--look-hash` がエラーにする動きは、このままとする。F4a への引き継ぎ: 1 枚の書き出しは警告を画面に出していない（`exportImage` / `exportSelectedOutputs` が `warnings` を捨てる。以前から）ので、書き出し画面で出す。
- 2026-12-23: K5（遠近補正の通し検査、`10db393`）を merge。不具合なし。`dd77f99` の build と、値 0 の文書の画素・保存内容が一致し、旧バージョンの読み書きで `perspective` が残ることも確認。K6 への引き継ぎ: 90° を奇数回回した写真では「Flip horizontal」が画面上で上下に反転する（以前からの動き）。`verify:perspective` は単独で約 5 分かかる。
- 2026-12-23: `5070412`（画面以外の全機能）で `npm run verify` を 3 並列で回し、`denoise` だけが失敗。違う look の書き出しをファイル全体で比べる検査で、再現情報のハッシュが入ったため合わなくなった（描画の不具合ではない）。
- 2026-12-23: Fable の差分レビュー（`5063831..b21d959`、2 観点）: 書き出し系は中 3・低 6、グラフ系は高 1・中 1・低 3。報告は `.harness/state/reports/review-export.md` と `review-graph.md`。FX1（書き出し系の 9 件）と FX2（グラフ系と、ハッシュで弱くなったバイト比較の検査）で直す。`grainRoughness` が旧バージョンでの保存で消える点は、仕様どおりとして注記だけにする。
- 2026-12-23: FX2 を merge（グラフ系レビューの指摘 1〜3・5 と、`denoise` の検査）。look の適用は両側の中継ノードを溶かして行い、後から戻す。適用・同期の結果は書く前に `lookFileError`（`src/renderer/store/nodeEdits.ts`）で全出力を確かめ、開けない結果の写真には書かない。指摘 1 は `verify-reroute` の 6 節で、修正前の build が落ちることを確認した。ハッシュで比較が成り立たなくなっていた検査は `verify-denoise` だけだった（ほかの候補は画素の比較か、`metadata` が `none` / `minimal`）。
- 2026-12-23: FX1 を merge（書き出し系レビューの指摘 9 件）。merge 前の差分の確認で 2 件を差し戻して直した（書き出し先の確認中の編集と二重の開始、プレビューが写真を渡せないときに終わらない待ち）。LUT の読み込み待ちは、読み込みを 2.5 秒遅らせると修正前に抜けることを確認した。内容は `docs/spec/features-next.md` の A 節「レビューの指摘への対応」。
  - F4b への引き継ぎ: `startBatchExport` は新しい前提条件 `destination-unwritable`（`reason` と `dirs`）を返す。`cannot-save` は「保存中に編集が入った」「選択が変わり続けた」でも返る。写真ごとの失敗と警告の文面は `.harness/state/reports/FX1.md`。
  - 既知の制限（GPU の起動に失敗したときだけ）: 比較用の描画面だけが起動に失敗した場合も、最初のフレームが出るまで書き出しは失敗になる。ノイズ除去の計算を待っている間に起動の失敗が届くと、その待ちは終わらない。
- 2026-12-23: `3a1c7b1`（FX1・FX2 の後）で `npm run verify`: `SUITE: PASS 88/88`（build: 12.6s, total wall time: 460.2s）。画面以外の実装とレビューの指摘への対応はここで一区切り。残りは画面のタスク（vernia-ui の置き換え待ち）と、利用者の返事待ち 4 件。
- 2026-12-23: `feat/vernia-ui`（`26330c6`、T01）を merge。画面のタスクの前提だった vernia-ui の T02〜T07 をこのセッションで引き継いだ（`vernia-ui.md` の進捗を参照）。
- 2026-12-23: vernia-ui の T02〜T06 を取り込み、画面タスクを開始。F4a・F6a・K6 は worktree で並列に進めている。
- 2026-12-23: F5（Effects の Roughness の行）と、合成モードの Inspector の欄（E8、`setBlendMode`）が完了。知らないモードは名前を出したまま残し、選び直すまで書き換えない。`verify:blendmodes` 35、`verify:grain` 19、`verify:effects` 19 項目が通過（Effects の行数の期待値は 7 から 8 に変更）。
- 2026-12-23: F6a 完了。`verify:nodeeditor-ux` 58 項目。手触り確認で見てもらう点: 縮小の下限を 0.5 から 0.2 に広げた（全体を表示するため。ホイールでも前より縮小できる）、線を選ぶと Inspector からノードが外れる、フォーカスしたノードを矢印キーで動かす動き（保存されていなかった）をやめた。ツールバーの「Delete node」は選んだ全部を消す形に F6b で直す。
- 2026-12-23: F4a 完了。`verify:exportsettings` 125 項目。書き出しの警告を画面に出すようになった。書き出し画面で変えた既定値は、開き直すと `settings.json` の値に戻る（以前からの動き。保存するかは利用者に確認する）。文面は画面に合わせて英語。
- 2026-12-23: K6 完了。`verify:perspective-ui` 139 項目（約 25 秒）。遠近が 0 のときの操作は、変更前の build と 136 個の値が一致した。細長い切り抜きの跳びは、設計書の 0.27 より大きいことが分かり、測り直した値に直した（直すかは手触り確認で決める）。
- 2026-12-23: F6b 完了。`verify:nodeeditor-ux` 119 項目。線を空いた場所で離すと追加メニューが出る。中継ノードは線のダブルクリックか、選んだ線のボタンで足す。Toolbar の「Delete node」は選択した全部（線も）を消す。`removeOpNode` は画面から呼ばれなくなった（検査だけが使う）。
- 2026-12-23: F4b 完了。`verify:batchexport-ui` 50 項目。選択が 2 枚以上なら書き出し画面が一括書き出しになる。ダイアログを開いている間は写真とグラフのショートカットが効かない（`kit/modal.ts`。1 枚の書き出しの ⌘Z・⌘S を除く）。取り込み時に、エラー表示中に欄を動かすとエラーの位置へスクロールし続ける点を直した。
- 2026-12-23: K7 完了。`verify:perspective-outline` 148 項目。遠近があるとき、マスクとスポットの輪郭・ハンドル・ブラシのカーソルを、実際に効く範囲に合わせて描く（遠近 0 は変更なし）。スポットの半径の数値は「画像の中心で測ったときの大きさ」。地平線で切れる形は unit test だけで確かめた。
- 2026-12-24: 第 3 波の spec（features-next-3.md）とタスク分解を作成。R1〜R3（調査）を並列で開始し、spec の Fable レビューの後に W1・W2a・W6 を worktree で開始。
- 2026-12-24: R1〜R3 完了（報告は `.harness/state/reports/R{1,2,3}.md`）。AI マスク = Apple Vision の Swift CLI + image node の mask 役割拡張、修復 = gmic inpaint_matchpatch 候補（DESIGN.md 原則 1 の例外判断待ち）。HDR = gain map JPEG を自前 TS で結合（追加依存なし、元データの作り方 A/B 判断待ち）。ICC = CC0 の AdobeCompat-v2.icc 同梱可、P3 は sharp 内蔵で足りる。
- 2026-12-24: W6（範囲別トーンカーブ、`e40862b`）と W2a（スナップショットの形式と store、`6c48046`）を merge。`verify:paracurve` 45、`verify:snapshots` 33。W6 の引き継ぎ: ファイルのキーは Develop 直下の `parametricCurve`（`develop` の中だと旧バージョンが消す。sidecar-spec.md に追記済み）。効き 0.3 と分割点の範囲は LR 未較正（手触り確認の対象）。W4 への注意: TAT の点の位置は `parametricCurveEvaluator` を通した値で決める。W2b 向け store 入口: `saveSnapshot` / `applySnapshot` / `renameSnapshot` / `deleteSnapshot`（`{ok}` を返す）、一覧は `snapshots.ts` の `listSnapshots`。undo/redo が未ロードの DCP を読み直すようになった（snapshot 適用のための一般修正）。
- 2026-12-24: spec の Fable レビュー（判定: 修正すれば着手。高 3・中 5・低 6。報告は `.harness/state/reports/review-spec3.md`）。全件 spec に反映: Q4 は写真ごとのスカラー適応（LUT 焼き込みは現状維持、dehaze≠0 の見た目は意図的に変わる）、W6 の単調性はパラメトリック段単体に限定 + shared look を受け入れに追加、W5 は対象色空間の専用読み戻しで検証（canvas の P3 化は範囲外）、W3 はグローバル時系列 1 本のまま、W2 は link ごと復元で既存ドリフト機構に乗せる、ファイル枠に graphRenderer/renderWorker と Toolbar を追加（W4 は W1+W2b の後、W5 は W4+Q4 の後）、比較のショートカットは Y。
- 2026-12-23: FX3 完了。最終レビュー（high 0 件、medium 2 件、low 15 件）の指摘を直した。数値の欄は ↑ ↓ と ◂ ▸ で行の刻みだけ動く（以前は範囲の 1% で、Sharpen Radius と Grain Size は動かなかった）。スポットの半径とクロップの角度は、入力 1 回ごとに undo 1 段になる。一括書き出しの開始と一覧の更新が重なると、追加した写真のセルが消えうる点も直した。`verify-diff` と `verify-hotreload` は自動保存を切って走る（負荷が高いと、検査の前に自動保存が走って失敗していた）。
- 2026-12-24: SW（写真の切り替え中に編集が別の写真へ混ざる不具合）を修正。編集中の内容の持ち主は `documentPhoto()`、同じ look を読んで書き戻す処理は `lookTurn()`（`src/renderer/store/lookSaves.ts`）を使う。look の順番を取っている間に `saveGraph` / `openImageByPath` を待つと互いに待ち合って止まる。Fable のレビュー 9 件（中 1・低 8）はすべて対応。編集を保存できないときは、プロジェクトの切り替え・新規作成を中止して通知する。外部コマンドは、そのノードを持つ写真で確認済みのときだけ動く。画面検査の `waitForFunction` の時間の指定が無視されていた 354 か所を直し、commit 時の検査 `check-verify-waits` を足した。残り: look の読み取りから監視の開始までの間と、保存先の移動中の写真の切り替え（どちらも短い時間だけ）。
- 2026-12-24: 画面の言語の切り替え（`docs/spec/i18n.md`、L01〜L08）を実装。設定画面の Language で「システム / English / 日本語」を選ぶ。Fable のレビュー 12 件のうち 10 件を修正し、2 件は `docs/tech-debt.md` に記録。新しい画面の文言は `src/renderer/i18n/` の辞書に日英の両方で書き、エンジンや main の英語の理由は `reasons.ts` に足す。画面を足したら `scripts/lib/i18nScreens/` にも足す（英語の直書きは `verify:i18n` が画面を見て見つける）。残り: 日本語・1440 px 幅で比較中のツールバーが 3 段になる（英語は 2 段）、macOS のファイル選択の窓の文言は実機で未確認。
- 2026-12-24: 言語の切り替えまで入れた `cfe5e94` で `node scripts/run-verify.mjs`: `SUITE: PASS 100/100`（build: 41.9s, total wall time: 873.5s）。残りは利用者の確認（手触り、main への merge）と第 3 波。
- 2026-12-24: 手触りの確認（グレインの比較画像の承認を含む）は後で行うことにして、先に main へ入れる（ユーザー決定）。`ROADMAP.md`、`docs/feature-gap-analysis.md`、`docs/handoff.md` を今の状態に更新。
- 2026-12-24: ES を merge。書き出しを始めたときの設定を `settings.export` に残し、次に開いたときの値にする（書き出さずに閉じた変更は残さない）。再現情報に出力ノードの ID（`outputId`）を足した。
- 2026-12-24: `f7bbe39` で全検査: `SUITE: PASS 101/101 (1 flaky)`（total wall time: 767.4s）。1 回落ちた `exportsettings` は画面側の問題で、書き出し画面を開いた直後の一瞬、前回捨てた値が見えていた。値を表示前に入れるよう直し、書き出し画面の検査を回し直した。
- 2026-12-24: SV を merge。プロジェクトの一覧の保存をディレクトリごとの順番待ちにし（`src/renderer/store/projectSaves.ts`）、切り替えの直前の変更が消えないようにした。窓を閉じる・終了するときは先に保存する（`src/main/closeGate.ts`。未保存が無ければすぐ閉じる、応答が 5 秒無ければ閉じる）。Esc は開いている一覧だけを閉じる（`useMenuEscape`）。Fable のレビュー 9 件（中 1・低 8）のうち 8 件を修正し、1 件は `docs/tech-debt.md` に記録。後で保存されるものを足すときは `closeWouldSave` に、文書や設定を書く IPC は `handleWrite` で足す。未確認: macOS の実際のシャットダウンとログアウト。
- 2026-12-24: SV まで入れた `e778689` で全検査: `SUITE: PASS 101/101`（total wall time: 672.6s）。
