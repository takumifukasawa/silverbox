# Brief: AI マスクと内容を理解する修復（外部ツール経由）

Status: 調査完了・未承認（調査日 2026-12-24）。実装タスクは §8 の判断を受けてから切る。

表記: **[コード]** はこのリポジトリのコードで確認、**[実測]** は開発機（Apple M4 Pro、macOS 15.6.1、gmic 4.0.6）で実行、**[出典]** は §10 のページで確認。**UNVERIFIED** は推測か未確認。

## 1. 推奨案

1. **実行モデル**: ボタンを押したときに外部ツールを 1 回だけ実行し、結果をプロジェクト内のファイルに保存して rig を組む。文書にはファイル参照と生成元の記録だけを書き、コマンドは書かない。描画中にはツールを実行しない。
2. **マスク**: image node に `role: 'mask'` を足し、写真に固定された座標（anchor space）で評価する。現在の image node をそのまま blend の `mask` port に繋ぐと、crop や回転でマスクがずれる（§2）。
3. **被写体・人物のツール**: Apple Vision を呼ぶ小さな Swift CLI。モデルの配布が要らず、手元で動作を確認した。
4. **空のツール**: Vision では作れる見込みがなく、別の手段が要る。初回の範囲から外す（§4）。
5. **修復**: 最初のツールは G'MIC の `inpaint_matchpatch`。結果はマスクと同じ「1 回実行して保存」で持つ案を推す。ただし DESIGN.md 原則 1 の "never as baked pixels" に触れるので、ユーザーの判断が要る（§8-1）。

## 2. 現在のコードで確認した制約 [コード]

| # | 事実 | 影響 |
|---|---|---|
| C1 | image node は出力フレームへ中央寄せの cover-fit で描かれる（`src/renderer/engine/gpu/graphRenderer.ts` の `IMAGE_COVER_SHADER` / `coverFit`）。crop・角度・perspective を見ない | 写真全体のマスクは、crop や角度補正をした時点で被写体からずれる。解析的な mask node は anchor space で保存されるのでずれない（`anchorSpace.ts`） |
| C2 | PNG は sRGB の画像としてデコードされ、線形化される（`decodeWorker.ts` の `linearizeRgba8`）。blend はその `.r` を重みに使う | PNG の 128（約 50%）は重み約 0.22 になり、柔らかい輪郭が細る |
| C3 | 相対パスは**写真のフォルダ**を基準に解決される（`CanvasView.tsx:1210` と `appStore.ts:3715` の `dirnameOf(imagePath)`）。`imageNode.ts` のコメントは「sidecar のディレクトリ基準」で、project 方式への移行後の実態と合わない | `<project>/masks/` を相対パスで指せない。絶対パスではプロジェクトを移動すると切れる |
| C4 | デコード結果はパスごとに保持され、写真を切り替えるまで読み直されない（`imageNodeSource.ts`） | 同じファイル名へ上書きしても画面に出ない。ファイル名に内容の hash を入れる |
| C5 | image node は長辺 2560px に縮小される（`PREVIEW_LONG_EDGE`）。書き出しでも同じ画像が使われる | マスクは拡大で済む。修復画像にはフル解像度の読み込みが要る |
| C6 | external node の戻りは 8-bit・3 channel・入力と同じ寸法を前提にする（`src/main/externalTool.ts` の `fromRawChannels`）。`{out}` は `out.tiff` 固定 | 1 channel のマスクを返すツールには別の読み込み処理が要る |
| C7 | external node は書き出し時にフル解像度で再実行される。batch export では実行されず警告だけ出る。CLI は `--allow-external` が要る | 修復を external node で作ると、batch export で消したはずの物が戻る |
| C8 | external の確認は `(docKey, command)` ごとで、そのセッションだけ有効 | コマンドを文書に書く方式では、開くたびに確認が要る |
| C9 | 子プロセスの環境変数は PATH / HOME / TMPDIR だけ | HOME があるので `~/.rembg` は使える。Finder から起動したアプリの PATH には Homebrew や pip の場所が入らない可能性がある（UNVERIFIED）ので、設定では絶対パスを勧める |
| C10 | spots は手動のクローンのみ（自動の source 選択なし、上限 32 個） | 修復の代わりにはならない |

前提の訂正: DESIGN.md に「ML ランタイムを同梱しない」という非目標は**無い**。この記述は `docs/brief-bank/denoise-hook-node.md` の v1 の範囲にある。denoise v2 では `onnxruntime-node` が既に依存に入り、同意を取ってモデルをダウンロードする仕組みもある（`src/main/denoiseModel.ts`）。DESIGN.md が禁じているのは sidecar の "raster mask data" である。

## 3. 被写体・人物・空のツール候補

| 候補 | ライセンス（コード / weights） | CLI とマスク出力 | macOS arm64 と導入 | 速度 | 評価 |
|---|---|---|---|---|---|
| **Apple Vision** | OS の機能。weights の配布なし | 既製の CLI は見つからず。約 20 行の Swift で PNG を出せた [実測] | 被写体は macOS 14 以降、人物は 12 以降 [出典 1, 2]。`swiftc` で約 72KB [実測] | 被写体 1.1 秒（7008×4672、PNG 保存込み）。人物 0.3〜0.5 秒、初回だけ 3.2 秒 [実測] | **採用候補**。空の分類は無い |
| **rembg** 2.0.97 | MIT / モデルごとに別。**既定の RMBG-2.0 は商用利用に有償契約が必要** [出典 3, 4] | `rembg i -m <model> -om in out` [出典 3] | `pip install "rembg[cpu,cli]"`、Python 3.12〜3.14。README に macOS の記載なし。provider の自動選択に CoreML は無く CPU になる [出典 3, 5] | UNVERIFIED | Vision が使えない環境向け。`-m birefnet-general` などを必ず明示する |
| **BiRefNet** | MIT / MIT（商用可と明記。学習データは別条件）[出典 6] | 推論 CLI の記載なし。rembg から使える | README に macOS の記載なし | A100 で 87ms、Mac は UNVERIFIED | rembg のモデルとして使う |
| **transparent-background** | MIT / weights の記載なし [出典 7] | あり。`--type map` でマスクのみ | pip。MPS は `PYTORCH_ENABLE_MPS_FALLBACK=1` が必要 | UNVERIFIED | 落選: PyTorch が必要で、weights の条件が不明 |
| **skyseg（空）** | MIT と表示。配布者は著作権者ではなく、元リポジトリも MIT。学習データの記載なし [出典 8, 9] | 専用 CLI は確認できず。ONNX 176MB | onnxruntime で動く見込み（UNVERIFIED） | UNVERIFIED | 空の第 1 候補。ラッパーが要る |
| **skywater_seg（空・水・人）** | MIT と表示。学習に使った ADE20K の画像は**非商用の研究・教育目的のみ** [出典 10, 11] | `skywater-infer --onnx … --input …`。出力形式は UNVERIFIED | 記載の `pip install skywater-seg` は、PyPI の JSON API が 404 を返し確認できず | 記載値で CoreML 約 3ms、入力 384×384 | 保留: 学習データの条件と導入方法が未解決 |

Vision の実測の詳細:
- 写真 4 枚（夜景、樹木、夕景、屋内）で試し、被写体は樹木の 1 枚だけ検出された。残り 3 枚は「被写体なし」で、明確な主役が無い構図である。「見つからない」場合の表示が要る。
- 樹木のマスクは幹と樹冠の輪郭を分離できた。内部の `instanceMask` は 512×512 で、API が元の寸法（4672×7008）へ拡大した。PNG は 308KB だった。
- 人物マスクは 1512×2016 で返る。4 枚とも真っ黒だった（1 枚には遠景に小さな人物がいる）。**人物が大きく写った写真での品質は未確認。**
- macOS 27 以降には、タップや囲みで対象を選ぶ API がある [出典 12]。手元の macOS 15.6.1 では試せない。

## 4. 空の扱い

Vision の資料では空を選ぶ API を見つけられなかった（無いことの確認ではない）。選択肢は 3 つ。

- **S1（推奨）**: 初回は出さず、既存の ColorKey と linear mask で対応する。
- S2: skyseg を既存の `onnxruntime-node` で動かす。denoise v2 の同意・ダウンロード・hash 検証を流用できる。176MB の配布とライセンスの確認が要る。
- S3: 設定欄に利用者が自分のコマンドを登録する。アプリ側の作業は少ないが、動く既製コマンドを案内できない。

## 5. 修復（inpainting）のツール候補

| 候補 | ライセンス | マスクを渡せるか | macOS arm64 と導入 | 状態と速度 | 評価 |
|---|---|---|---|---|---|
| **G'MIC `inpaint_matchpatch`** | CeCILL 2.1 | 渡せる。白（255）を埋める [実測] | `brew install gmic`、Apple Silicon の bottle あり [出典 13] | 2560px で 4.7〜6.1 秒、7008×4672 で 29 秒 [実測] | **採用候補** |
| **IOPaint** 1.6.0 | Apache-2.0。モデルは別 | `iopaint run --model=lama --image --mask --output` [出典 14] | pip、Apple Silicon 対応と記載。`Pillow==9.5.0` などを固定 | **2025-08-13 に archive 済み**、最終リリースは 2025-03-18 [出典 14, 15] | 落選: 保守が止まっている |
| **simple-lama-inpainting** 0.1.2 | PyPI に記載なし [出典 16] | `simple_lama <image> <mask> <out>`、255 を埋める | pip、PyTorch が必要 | 2023-07 が最終 | 落選: ライセンス不明 |
| **LaMa 本家** | Apache-2.0。weights の条件は README に記載なし [出典 17] | `bin/predict.py`、`<名前>_maskXXX` の命名規則 | macOS の手順なし | 研究用の構成 | 落選: 導入が重い |
| **LaMa ONNX（Carve）** | Apache-2.0 と表示 [出典 18] | モデルの入力にマスクがある。CLI なし | onnxruntime で動く見込み（UNVERIFIED） | 入力 512×512 固定、約 208MB | 第 2 段階の候補。切り出しと合成を自前で書く |

G'MIC の実測で分かったこと:

```
gmic {in} {mask} -inpaint_matchpatch[0] [1] -keep[0] -cut 0,255 -o {out},uint8
```

- **マスクの外も変わる**（最大で 255 段階中 47）。アプリ側で `mix(入力, 結果, マスク)` の合成が必須になる。
- **同じ入力でも 2 回の出力が一致しない**。preview と書き出しで別々に実行すると、埋まり方が変わりうる。
- 樹木の輪郭をまたぐ穴では、建物の断片のような模様が出た。周囲が均一な場所向きで、生成 AI による除去の代わりにはならない。試したのは 1 枚・1 組のマスクだけである。

## 6. 設計案

### 6.1 マスク

文書に書く形（フィールド名は仮）:

```json
{ "type": "image",
  "image": {
    "path": "project:masks/DSC001.ARW-subject-3fa91c02.png",
    "role": "mask",
    "generated": { "kind": "subject", "tool": "apple-vision", "inputHash": "…" } } }
```

- `role: 'mask'`: 値を線形のデータとして読み（C2）、anchor space から出力フレームへ変換して描く（C1）。変換には既存の `anchorPerspectiveMap` が使える見込み（UNVERIFIED）。省略時は現在と同じ動作にする。
- `project:` で始まるパスはプロジェクトのフォルダを基準に解決する（C3）。既存の相対パスの意味は変えない。
- `generated` は由来の記録で、実行には使わない。

ワンクリックの流れ:
1. Toolbar に「Subject mask」「Person mask」を置く。既存の「+ Local Adjustment」と同じ並びにする。
2. 現在の写真を crop・角度・perspective・利用者の回転なし、レンズ補正ありで描き、sRGB の一時 TIFF にする。既存の `captureExternalInput` を使える見込み（UNVERIFIED）。長辺 2560px で足りる。
3. main process がツールを実行する。実行中は表示を出し、取り消せるようにする。
4. 結果を検査し（寸法の比、全面黒）、`<project>/masks/` に一時ファイル経由で保存する。
5. Develop + image（mask）+ blend を 1 つの undo で組む。配線は `addLocalAdjustment` と同じにする。
6. 失敗または被写体なしなら、文書を変えずに理由を出す。実行中に写真が切り替わったら結果を捨てる。

### 6.2 修復

| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| **R-A（推奨）** | 1 回実行し、修復した範囲だけを `<project>/repairs/` に保存する。blend の `b` に修復画像、`mask` にマスクを繋ぐ | preview・書き出し・batch・CLI・別の Mac で同じ結果になる。描画中の実行も確認も要らない | 画素を保存する。フル解像度で読む経路が要る（C5）。上流を変えると古くなる |
| R-B | external node に `mask` port と `{mask}` を足し、アプリ側で合成する | 文書は意図だけを持つ。既存の cache を使える | batch export で修復が消える（C7）。preview と書き出しの結果が変わりうる。コマンドが文書に入り、確認が毎回要る |
| R-C | spots に自動の source 選択と明るさの馴染ませを足す | 外部ツールが不要で、センサーのゴミに足りる | 大きな物は消せない |

- R-A の修復は input の直後に置く。露出や色を変えても作り直さずに済む。入力は [0,1] に収めるため、修復範囲の内側では 1.0 を超えるハイライトが失われる。外側は合成で元の値が残る。
- 16-bit TIFF の往復は G0 で正確と確認済みなので、修復の経路は最初から 16-bit にできる。上の gmic コマンドは `uint8` なので、`uint16` で値の範囲がどうなるかの確認が要る（UNVERIFIED）。
- マスクの作り方は、初回は spots と同じ円の列か、被写体マスクを広げたものにする。自由な形はブラシ（vector stroke）の実装後になる。
- R-C は R-A と競合しない。ゴミ取りが主な用途なら R-C を先に作るほうが効果が早い。

### 6.3 セキュリティ

- コマンドは**アプリの設定**にだけ置き、文書には書かない。文書を開くとファイルが読まれるだけで、何も実行されない。
- 実行のきっかけは利用者のクリックだけにする。文書の `generated.tool` は表示用で、再生成には手元の設定のコマンドを使う。
- `shell: false`、環境変数の制限、時間制限は `externalTool.ts` と同じにする。
- `project:` のパスは `..` でプロジェクトの外へ出られないように検査する。
- 既存の external node の確認方式は変えない。

### 6.4 再実行のタイミング

| きっかけ | 動作 |
|---|---|
| 色や露出、crop・角度・perspective の変更 | 何もしない |
| レンズ補正の変更 | `inputHash` が合わなくなる。「古い」と表示し、再生成ボタンを出す。自動では実行しない |
| 再生成 | 新しい hash の名前で保存し、参照を差し替える。undo で前のファイルに戻る |
| 参照が消えたファイル | 自動では削除しない（undo と git の履歴が参照しうる） |
| ファイルが見つからない | マスクは重み 0 にして印を出す。現在の灰色 0.5 のままだと調整が半分かかる |

## 7. 落選案と理由

- **現在の image node にそのまま繋ぐ**: crop でずれ（C1）、輪郭の重みも変わる（C2）。
- **sidecar に base64 でマスクを入れる**: DESIGN.md の非目標そのもの。
- **mask node に raster の shape を足す**: 古いバージョンは未知の shape で例外を投げ、文書を開けない（`sanitizeMaskShape`）。image node への追加なら開ける。ただし古いバージョンで保存すると `sanitizeImageParams` が `role` を落とす。
- **userData の cache にだけ置く**: 別の Mac や git から復元できず、文書だけでは描画できない。
- **マスク生成を external node で行う**: 描画のたびに実行の判定が走り、確認と batch export の制約（C7、C8）も受ける。

## 8. DESIGN.md と衝突する点・判断が要る点

1. **修復画像を保存してよいか**: 原則 1 は編集を "never as baked pixels" とする。R-A を採るなら「外部ツールの結果はファイル参照で持てる」という例外を DESIGN.md に書く必要がある。認めないなら R-B になる。
2. **マスクのファイルは非目標に触れないか**: "No raster mask data in the sidecar" には触れない。ただし同じ項は "Vector strokes only" と続くので、生成マスクは対象外だと明記したほうがよい。
3. **macOS 専用の補助プログラムを同梱してよいか**: 原則 8 は Windows を予定の対象とする。main process に閉じ込め、Windows では設定のコマンドを使う形なら両立する。同梱しない場合、利用者に `swiftc` の実行を求めることになる。
4. **空を初回に含めるか**（§4）。
5. **修復は R-A と R-C のどちらを先に作るか**（§6.2）。
6. **copy / paste・sync・preset の扱い**: 生成マスクはその写真専用なので、他の写真へ写す対象から外すことを推す。
7. **プロジェクトの移動**: 「Save as project…」が `masks/` と `repairs/` も運ぶ必要がある。
8. **git に入れるか**: 入れることを推す。マスクは 1 枚 308KB だった。修復画像の容量は未計測。

## 9. 未確定事項

- 人物が大きく写った写真、髪、暗い RAW での Vision の品質。
- 現像前の画像と現像後の画像のどちらをツールに渡すと検出が安定するか。
- 補助プログラムを同梱したときの署名と Gatekeeper の動作（現在の設定は `identity: null`）。
- 複数の被写体から 1 つを選ぶ操作。Vision は個別のマスクを返せるが、画面の設計が要る。
- skyseg の学習データの条件と、rembg の独自モデル機能で動くか。
- rembg は初回に最大約 1GB のモデルを取得する。現在の 5 分の時間制限に収まるか。
- rembg・IOPaint・LaMa・skyseg は手元で動かしていない。

実装を切るときの分け方（案）:
1. M1: image node の `role: 'mask'` と `project:` パス。手描きの PNG だけで検証できる。
2. M2: Vision の補助プログラムとワンクリックの rig。
3. M3: 修復（§8-1 の決定後）。
4. M4: 空（§8-4 の決定後）。

## 10. 出典（2026-12-24 閲覧）

1. https://developer.apple.com/documentation/vision/vngenerateforegroundinstancemaskrequest
2. https://developer.apple.com/documentation/vision/vngeneratepersonsegmentationrequest
3. https://github.com/danielgatis/rembg と https://pypi.org/project/rembg/
4. https://huggingface.co/briaai/RMBG-2.0
5. https://raw.githubusercontent.com/danielgatis/rembg/main/rembg/sessions/base.py
6. https://github.com/ZhengPeng7/BiRefNet
7. https://github.com/plemeri/transparent-background
8. https://huggingface.co/JianyuanWang/skyseg
9. https://github.com/xiongzhu666/Sky-Segmentation-and-Post-processing
10. https://huggingface.co/Realcat/skywater_seg
11. https://ade20k.csail.mit.edu/terms/
12. https://developer.apple.com/documentation/vision/segmenting-objects-using-taps-scribbles-or-rectangles
13. https://formulae.brew.sh/formula/gmic と https://www.gmic.eu/reference/inpaint_matchpatch.html
14. https://github.com/Sanster/IOPaint
15. https://pypi.org/project/iopaint/
16. https://pypi.org/project/simple-lama-inpainting/
17. https://github.com/advimman/lama
18. https://huggingface.co/Carve/LaMa-ONNX （208MB は派生モデルのページ https://huggingface.co/othytenk/lama-int4-int8 の記載）
