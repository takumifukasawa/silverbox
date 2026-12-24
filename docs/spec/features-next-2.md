# 次の機能群 第 2 段階: 合成モード・出力シャープ・16-bit TIFF・再現情報

状態: E は合意済。F・G・H は 2026-12-23 の Fable のレビューを反映済み（「仮決め」は利用者の確認待ち）。順番は [../plans/active/features-next.md](../plans/active/features-next.md)。

## E. blend node の合成モード

目的: 2 つの画像の重ね方を、単純な混合以外からも選べるようにする。

1. 種類は normal、multiply、screen、overlay、soft-light、hard-light、darken、lighten、color、luminosity の 10 個。`a` が下、`b` が上。
2. normal は今の式のまま変えない（linear の値の `mix(a, b, t)`）。モードの無い文書と normal の文書は、変更前と画素が一致する。
3. normal 以外は、作業色空間の値を 0〜1 に収めて sRGB の曲線で符号化し、W3C Compositing の式を適用して linear に戻す。結果を `mix(a, 結果, t)` で混ぜる。`t` は今と同じ（量、mask があれば mask × 量）。color と luminosity の輝度には `engine/color/workingSpace.ts` の `WORKING_LUMA`（0.2126, 0.7152, 0.0722）を、符号化した値に掛ける。W3C の (0.3, 0.59, 0.11) ではないので、検査の期待値はこの係数で計算する。
4. 量が 0 のときは、どのモードでも `a` と一致する。mask が 0 の画素も同じ。`a` の 1 を超える値は、量に応じてだけ失われる。
5. GPU と CPU の式を対で書く。CPU の式は分岐ごとの既知の値で unit test する。GPU は、符号化後の画像全体の平均が CPU の参照と各チャンネル 1/255 以内で一致する。
6. モードはノードの新しいフィールド `blendMode`（文字列）に保存し、normal なら書かない。`schemaVersion` は上げない。知らない値は normal で描画し、値は保存で残す。文字列でない値と、blend 以外のノードに付いた値も、描画に使わずそのまま残す。`docs/sidecar-spec.md` に書く。
7. プリセット、共有ルック、look の差分、出力の複製で失われない。LUT の書き出しは、mask の無い blend なら全モードを焼き込む。
8. 画面では Inspector の blend の欄で選ぶ（描画の後の別タスク）。

検査: 式の unit test（全モードの既知の値）と `scripts/verify-blendmodes.mjs`。

## S0. 書き出しの ICC（既存の不具合の修正）

sharp の `withIccProfile` は添付だけでなく変換もする。8-bit の生データは sRGB とみなされるので、P3 に符号化済みの画素がもう一度 P3 へ変換され、彩度が下がっている（(255,0,0) が (234,51,34) になる）。

1. ICC は添付するだけで、画素を変えない。sRGB でも P3 でも、ICC を無視して読んだ画素が、レンダラが渡した画素と一致する（PNG は完全一致。JPEG は、タグなしで同じ画素を圧縮した結果と一致。縮小した場合は差 1/255 以内）。
2. sRGB の書き出しは、修正の前後でバイト列が一致する。
3. P3 の書き出しの色は変わる（正しくなる）。`docs/decisions/` に残す。

## F. 出力シャープ

目的: 縮小した書き出しの甘さを補う。

1. 値は「なし」「弱」「標準」「強」。既定は「なし」で、今の書き出しとバイト列が一致する。
2. 縮小の後、符号化の前に掛ける。縮小しない書き出しにも掛かる。
3. 書き出しの既定値、出力ごとの上書き、export preset、CLI（`--sharpen`）で指定できる。値の無い古い設定は「なし」。出力の複製は、今の `export` の上書きと同じく写さない。
4. `sanitizeExportOverrides` と export preset の読み込みを、知らないキーを残す形に直す。これより前のバージョンで保存すると出力ごとのシャープの値が消えることを `docs/sidecar-spec.md` に書く。既存のキー（`metadata`、`colorSpace`）に新しい値は足さない。
5. 強さは sharp の `sharpen` の `sigma`・`m1`・`m2` の表で持つ。値は 2048 px に縮小した写真で実装役が決めてここに書き、利用者が手で確かめる。
   - 2026-12-23 の値（`src/main/exportSharpen.ts`。`x1`・`y2`・`y3` は sharp の既定のまま）: 弱 `sigma 0.6, m1 0.1, m2 1.0`、標準 `sigma 0.8, m1 0.2, m2 1.5`、強 `sigma 1.0, m1 0.3, m2 2.0`。
   - 2048 px に縮小した `test.ARW` と `test.JPG` で、輝度の勾配エネルギーは「なし」に対して弱で約 1.1〜1.2 倍、標準で約 1.5 倍、強で約 2.1 倍になった。暗い器の平らな部分のノイズの増え方は、弱では 1.1 倍前後に収まる。強では暗部のノイズの粒が目に見えて粗くなる。強い縁に白や黒の縁取り（ハロー）は見えなかった。
   - JPEG と PNG では、掛ける対象は常に 8-bit の画素。TIFF では 16-bit の画素に掛ける（8-bit に落とすと階調を失うため）。16-bit で掛けると、libvips が内部で使う LabS の量子化で、平らな彩度の高い色が最大 41/65535 ずれ、8-bit に戻すときに 1 段ずれることがある。P3 の書き出しも 8-bit で縮小とシャープを済ませてから 16-bit に広げて ICC を付ける。このため sRGB と P3 で効き具合は同じになる。
6. 輝度の勾配エネルギーは、「なし」に対して弱で 1.05 倍以上、かつ弱 < 標準 < 強。一様な色の画像は、8-bit で差 0、16-bit（TIFF）で差 64/65535 以内（sharp の `sharpen` は内部で LabS に変換するため、実測で最大 41/65535 ずれる）。

## G. 16-bit TIFF

目的: 印刷や他のソフトへの受け渡しで階調を失わない。

1. 書き出しの形式に TIFF（16-bit 整数、RGB、deflate + horizontal predictor）を足す。sharp の既定の圧縮は JPEG なので、圧縮方式を必ず指定する。main には `Uint16Array` で渡し、`toColourspace('rgb16')` を付ける（無いとエラーなしに 8-bit になる）。ファイルの `bitsPerSample` が 16 であることを検査する。
2. GPU からは half float のまま読み戻し、0〜65535 に丸める。8-bit を経由しない。精度は half float で決まり、明るい側で約 11 bit になる。
3. 0〜1 を横切る緩やかなグラデーションで、1 チャンネルの値の種類が 2000 を超え、257 の倍数でない値がある。
4. 読み戻しは行の帯に分け、1 回のバッファを 64 MiB 以下にする（WebGPU の既定の上限は 256 MiB で、33 MP の rgba16float はその 97.6% になる）。
5. main には RGB の 3 チャンネルで渡す。読み戻し・転送・符号化のどこで失敗しても、その出力を失敗として報告し、書きかけのファイルを残さない。33 MP の写真が 1 枚と一括 3 枚で通ることを検査する。
6. ICC は S0 の 1 と同じく、画素を変えずに添付する。手段は下の G0 の結果に従う。
7. 長辺、色空間、CLI、一括書き出しは JPEG と同じに効く。品質の値は使わない。
8. sharp は TIFF に EXIF を書かない。カメラの情報は、TIFF では XMP の `tiff:` / `exif:` に入れる（仮決め）。「minimal」と「none」の絞り方は JPEG と同じ。
9. 形式は `jpeg`・`png`・`tiff`。1 枚の書き出しは保存ダイアログの種類、CLI は `--format`、一括は書き出しの設定で選び、拡張子を合わせる（`.tif`）。出力ごとの上書きと export preset には入れない（仮決め）。JPEG と PNG の出力は変わらない。

G0 の結果（2026-12-23、Electron 43.1.0 の main、sharp 0.35.3）:

- 16-bit TIFF の往復は、0〜65535 の全値と 33 MP の乱数画像で完全に一致した。書きと読みの両方に `toColourspace('rgb16')` が要る。TIFF は sharp で書く。
- P3 の ICC は `withIccProfile('p3')` で画素を変えずに付く。sRGB の ICC は、ICC なしで書いたファイルの IFD0 にタグ 34675 を足して付ける（画素は不変。sharp、sips、tiffinfo で読める）。
- 196 MB の `Uint16Array` は IPC を壊れずに通る（約 0.13 秒、main のメモリは約 200 MB 増える）。

実装（2026-12-23、`verify:tiff`）:

- 形式は出力パスの拡張子だけで決まる（`shared/exportFormat.ts`。`.tif` / `.tiff` が TIFF）。1 枚の書き出しは保存ダイアログの「TIFF (16-bit)」、CLI は `--format jpeg|png|tiff`（既定 `jpeg` で今の `.jpg`。`--check` などとは併用できない）、一括は `BatchExportOptions.format`、無ければ設定の `export.format`（既定 `jpeg`）。export preset は `format` を持たない（`settings.json` の preset に書いてあっても読み込みで捨てる）。
- TIFF は常に書き出し先の隠し一時ファイルに書き、sRGB の ICC を付けてから名前を確定する。1 枚の書き出しと CLI は同じ名前のファイルを置き換え、一括は番号を付ける。どの段階で失敗しても一時ファイルは消え、同じ名前の既存のファイルは変わらない。
- sRGB の ICC は `src/main/tiffIccTag.ts` がファイルの末尾に足す（2 GiB − 1 を超える場合と BigTIFF は断る）。カメラの情報の XMP は `src/main/exportXmp.ts` が作る。

## H. 再現情報の埋め込み

目的: 書き出したファイルだけを見て、どの look から作られたかが分かる。

1. アプリのバージョン、look のハッシュ、`baselineExposureEV` を 1 つの JSON にして、XMP の専用の名前空間に入れる（JPEG・PNG・TIFF で同じ）。EXIF には入れない（非 ASCII が `?` に変わり、大きすぎる値が黙って捨てられるため）。
2. ハッシュは、書き出しを始めた時点の文書（external と denoise の書き換えの前）を `serializeGraphDoc` に通し、`{ "schemaVersion", "graph" }` だけを取り出した `JSON.stringify`（インデントなし、UTF-8）の SHA-256。手順を `docs/sidecar-spec.md` に書き、`silverbox-render --look-hash <look.json>` で同じ値が出る。
3. DCP、参照するファイルの中身、外部コマンドの結果、denoise のモデルはハッシュに表れないと明記する。
4. ファイルパス、写真の名前、利用者の名前、出力名は入れない。出力名は利用者が自由に書く文字列で、メタデータの既定が「all」のため毎回入ってしまう（仮決め）。
5. メタデータが「all」のときだけ入れる。「minimal」と「none」では入れない。
6. CLI の `--json` の結果にも同じ内容を出す。JSON は 2,000 バイト以下。入れられないときと sharp が例外を出したときは、再現情報なしで書き出し、警告を出す。

実装（2026-12-23、`verify:cli`・`verify:exportsettings`・`verify:batchexport`・`verify:tiff`・`verify:sidecar-spec`）:

- ハッシュは `src/renderer/engine/graph/lookHash.ts` の `lookHash` 1 つで求める（1 枚の書き出し・一括・CLI・`--look-hash`）。手順と、ハッシュに表れないもの（H3）は `docs/sidecar-spec.md` §11 に書いた。一括と CLI は写真を開いて look を当てた直後の文書を使い、DCP / Adobe Color の読み込みで起きるトーンカーブの差し替えの前に取る。
- `--look-hash` は写真を開かずにファイルだけから求める。ハッシュが写真によって変わる look はエラーにする: マスクやスポットの位置の変換に写真の寸法が要る schemaVersion 4 より前の look と、ホワイトバランスが撮影時の値の仮置き（`temp: 0`）のままの look（アプリは開くときに写真の値で埋める）。
- XMP の名前空間は `urn:silverbox:xmp:reproduction:1`（接頭辞 `silverbox`）、プロパティは `silverbox:Reproduction`。JSON は `{"appVersion","lookHash","baselineExposureEV","outputId"}` の順。JPEG と PNG は独自の XMP パケット、TIFF はカメラの情報と同じパケットに入る。`minimal` と `none` のファイルは以前とバイト単位で同じ。
- `outputId`（2026-12-24 に追加）は、書き出した出力ノードの ID。1 枚、すべての出力、一括、CLI のすべてで入る。追加前のファイルには無いので、読む側では省略可能として扱う。ID は look ファイルを手で書けば任意の文字列にできるため、ASCII の英数字・`-`・`_` の 1〜64 文字でないときはキーを出さない（アプリが付ける ID は `out` と `output-<n>`）。出力名は今までどおり入れない（H4）。`lookHash` は出力によらず同じ。
- 埋め込みに失敗したときは、カメラの情報を残したまま再現情報だけを外して書き直し、警告を出す（CLI の `warnings`、一括の写真ごとの警告）。アプリの 1 枚の書き出しは、書き出しのダイアログに警告を全文で出す。
- TIFF の解像度を 72 ppi にした（sharp の既定は 1 px/mm で、25.4 ppi と表示されていた）。`xres = 72 / 25.4` px/mm と `resolutionUnit: 'inch'` で、ファイルには 72/1 が入る（sips と tiffinfo で 72）。

## 範囲外

- 合成モードの追加（difference など）、TIFF の 32-bit、レイヤー付きの書き出し、WebP / AVIF。

## 利用者の確認待ち

- S0: P3 の書き出しの色が変わってよいか。
- G8: TIFF のカメラの情報を XMP に入れるか。G9: 形式を出力ごとの上書きに入れないか。
- H4: 出力名を入れないか。
- H1: 出力の ID（利用者が付けた名前ではない）を足すか。今は、1 つの文書の複数の出力（仮想コピーを含む）が同じハッシュになり、どの出力から書き出したかは分からない。
- F5: シャープの効き具合（実物で確かめる）。
