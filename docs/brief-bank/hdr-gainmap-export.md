# Brief: HDR 書き出し（gain map JPEG）

Status: 調査完了・未承認（調査日 2026-12-24）。実装タスクは「未確定事項」7 の判断を受けてから切る。

試作は使い捨てのスクリプトで行い、リポジトリには含めていない。

根拠の区別:

- **実測**: 導入済みの sharp 0.35.3 で試作ファイルを作り、macOS 15.6.1 の ImageIO / Core Image（Swift）で画素を読み戻した。
- **資料**: 出典のリンク先に書いてあること。
- **UNVERIFIED**: 確かめていないこと。

## 推奨案

**推奨は gain map JPEG。** SDR の本体は今の JPEG 書き出しのまま使い、gain map の JPEG を sharp で別に圧縮し、2 つを自前の TypeScript で 1 ファイルにまとめる。追加依存は無い。native addon も別プロセスの CLI も要らない。

理由:

1. HDR 非対応の環境では今と同じ SDR の JPEG として表示される。
2. SDR の見た目をユーザーの現像結果のまま保てる。sharp / libvips に任せる方法ではこれができない。
3. Instagram / Threads が HDR として受けたという報告があるのは gain map JPEG だけだった。
4. 実測で、組み立てたファイルを Apple の ImageIO が ISO gain map と認識し、元の HDR の値がほぼ戻った。

実装で最も大きい仕事はファイル形式ではなく、**1.0 を超える値を最後まで保つ HDR の描画を作ること**である（「実装の形」の 1）。

## 実測

試作の画像は 512×256、線形で 0〜8.0（SDR の白 = 1.0、3 stops）の傾斜。

| 試したこと | 結果 |
|---|---|
| 自前で組み立てた gain map JPEG（RGB の gain map） | ImageIO が ISO gain map と認識。headroom 8.0。確認した点で期待値との差は約 2.5% 以内（例: 4.902 → 4.882、1.915 → 1.909） |
| 同じ構成で Display P3 の本体 | 認識される。無彩色の点の値は上と同じ |
| 同じ構成で単チャンネルの gain map | 認識される。無彩色は RGB の gain map と同じ精度。**彩度の高いハイライトは白っぽくなる**（最も明るい点の線形 sRGB で RGB の gain map は 8.46 / 3.68 / 2.89、単チャンネルは 5.17 / 4.56 / 4.28）。試作の SDR がチャンネルごとに丸め込んだ色を、1 つの倍率では戻せないため |
| sharp の生 float 入力 → `toColourspace('scrgb').jpeg()` / `withGainMap().jpeg()` | ISO gain map 付きの JPEG はできる。ただし**入力が 1.0 で clip される**（1.915 も 7.659 も 1.000）。HDR にならない |
| 16-bit PNG に `cICP`（9/16/0/1）を 16 バイト足す | ImageIO が BT.2100 PQ と認識。16-bit の画素は完全一致。HDR の値も一致 |
| 10/12-bit AVIF を sharp だけで書く | 書けるが PQ の指定が無い。中身の色情報は BT.709 / sRGB になり、SDR として読まれる |
| その 10-bit AVIF に `colr nclx`（9/16/6/full）を後から足す | ImageIO が BT.2100 PQ と認識。確認した点の値の差は約 2.5% 以内 |

ImageIO で読めることは確認したが、Preview / Photos / Chrome の画面で HDR に光ることは見ていない（UNVERIFIED）。

## 1. gain map JPEG

### 書く手段

| 手段 | 判断 |
|---|---|
| **sharp で JPEG を 2 枚圧縮し、TypeScript で結合** | **推奨。** 追加依存なし |
| sharp の `withGainMap` / `keepGainMap` | 不採用。どちらも gain map 付き JPEG の入力を加工する API（0.35.0 で追加、experimental）。生の画素から任意の gain map を付ける入口が無い |
| libvips の scRGB → JPEG | 不採用。基本的なトーンマップで SDR を作り直し、ユーザーのトーンマップを保たないと公式文書に書いてある。sharp 経由では上の clip もある |
| libultrahdr の CLI / native addon | 不採用。SDR 本体 + gain map を渡す API（API-4）があり機能は足りる。リポジトリに prebuilt は見当たらず、自分でビルドして同梱・署名することになる。Homebrew には arm64 のバイナリ（2.0.2、Apache-2.0）があるが、利用者の環境には期待できない |
| `open-ultrahdr` 0.2.0（wasm） | 予備案。npm の表示で約 43 KB + wasm 約 659 KB、Apache-2.0 OR MIT。動作は UNVERIFIED |
| `@monogrid/gainmap-js` 3.7.5 | 不採用。約 886 KB、MIT。`three` が peer dependency に入る |

### sharp / libvips の対応状況

- libvips は 8.18 で UltraHDR に対応した。導入済みの sharp 0.35.3 の darwin-arm64 prebuilt は libvips 8.18.3 で、`versions.json` に `uhdr` がある。**prebuilt に入っている**。
- `npm view` では sharp の最新は 0.35.6。
- libvips 8.18.3 の `uhdr2scRGB` は、RGB の gain map にだけ sRGB の逆変換をかける（単チャンネルにはかけない）。実測でも RGB の gain map の読み戻しは暗部から中間で期待値の半分程度まで下がり、ImageIO の結果と合わなかった。**RGB の gain map の検証に sharp の読み戻しを使わないこと。**

### 規格

- ISO 21496-1 と、Android / Adobe の XMP（`hdrgm`）の **両方** を書く。Android の仕様が両方の書き込みを勧めている。Instagram は旧 Android XMP を使うという報告があるため、ISO だけでは不足する可能性がある。
- Apple 固有の旧形式は書かない。macOS 15 以降は ISO を読む。

## 2. PQ の AVIF

- sharp の prebuilt は AVIF を encode できる（aom 3.14.1、libheif 1.23.1）。10/12-bit も実測で書けた。
- **CICP 9/16/9 を指定する option は無い。** libvips 8.18.3 の `heifsave` にも無い。
- libvips **8.19.0（2026-11-30）** の ChangeLog に、`heifsave` / `pngsave` / `jxlsave` が CICP を書く変更が入った。sharp の安定版にはまだ無い。`sharp-libvips` の `next` は 1.4.0-rc.1（8.19 を含むかは UNVERIFIED）。sharp の API から指定できるようになるかも UNVERIFIED。
- 今書くなら ISOBMFF の `ipco` / `ipma` / `iloc` の書き換えが要る。matrix は libheif が使った値（実測では 6）に合わせる必要があり、9 と書くと色がずれる。
- gain map が無いため、SDR の画面での見え方は表示側のトーンマップ任せになる。

## 3. HDR PNG（cICP + PQ）

- PNG 第 3 版の `cICP` を使う。sharp の 16-bit PNG の IHDR の直後にチャンクを足すだけで、CRC 込みで数十行。libpng は 1.6.45 以降で読み書きできる。
- 可逆で画素も一致するため、**検証用と受け渡し用に向く**。
- ファイルが大きい。SDR の代替画像も持たない。W3C の実装報告では Chrome 137、Firefox 141、Safari Technology Preview 217 が試験対象に載っている。

## 4. 表示互換性

「資料」の行は主に写真家 Greg Benz の検証記事による。公式の保証ではない。

| 表示先 | gain map JPEG | PQ AVIF | PQ PNG（cICP） |
|---|---|---|---|
| macOS ImageIO（15.6.1） | ○ 実測 | ○ 実測（`nclx` 追加後） | ○ 実測 |
| Preview | ○ 資料（macOS 15 以降、ISO） | ○ 資料 | UNVERIFIED |
| Photos | ○ 資料（macOS 15 以降、ISO） | ○ 資料 | UNVERIFIED |
| Chrome | ○ 資料（XMP は 116 以降。ISO の試験ページは 137 以降を要求） | ○ 資料 | ○ 資料（cICP の試験対象） |
| Safari 26 | ○ 資料（26.0 は CSS の配置によって SDR になる。26.3 で修正） | ○ 資料 | ○ 資料 |
| Safari 18 以前 | SDR で表示 | HDR 非対応 | HDR 非対応 |
| Firefox | SDR で表示 | HDR 写真は非対応 | cICP は実装済み。HDR 表示は UNVERIFIED |
| Instagram / Threads | ○ 資料。PC のブラウザから投稿し、比率は「元のまま」にする。切り抜きや縮小が起きると HDR が消える | △ 受ける端末もあるが非推奨。拒否された報告もある | UNVERIFIED |
| Facebook / Flickr | 写真の HDR は非対応（資料） | 非対応（資料） | UNVERIFIED |
| X | UNVERIFIED | UNVERIFIED | UNVERIFIED |

SNS は変換の仕様を予告なく変えるので、公開前に実機で投稿して確かめる必要がある。

## 5. 推奨案の実装の形

### 1) HDR の描画（renderer。最も大きい部分）

今の経路は 2 か所で 1.0 を超える値を捨てる。

- 出口: `src/renderer/engine/gpu/graphRenderer.ts` の `buildEncodeShader` が 0〜1 に clamp する。`renderToPixels16` も同じシェーダーなので、**16-bit でも SDR のまま**で、そのままでは HDR の元データにならない。
- 途中: `src/renderer/engine/graph/developNode.ts` のトーンカーブ、Grading、Dehaze / Vignette / Grain の各 pass が 0〜1 に clamp する。base tone は 1.0 超を丸め込む。

HDR の作り方は 2 案ある。

| 案 | 内容 | 評価 |
|---|---|---|
| A | 各 pass を 1.0 超に対応させ、HDR 用にグラフをもう一度描く | LR に近い。カーブや Grading の 1.0 超の意味を決める必要があり、変更が大きい |
| B | SDR の結果に、base tone / clamp の前の輝度から求めた倍率をハイライトだけに掛ける | 小さく始められ、SDR は変わらない。ユーザーは HDR 部分を細かく調整できない |

**B で始めることを勧める。** 見え方の良し悪しは UNVERIFIED で、試作してユーザーが見て決める必要がある。

### 2) gain map の計算（renderer の GPU）

- SDR と HDR を、どちらも**本体と同じ原色の線形 RGB** にする。本体は Display P3 を勧める。変換は既存の `WORK_TO_P3`。Rec.2020 のまま比を取らない。
- 輝度の比を取る: `log2((Yhdr + 1/64) / (Ysdr + 1/64))`。最小値と最大値で 0〜1 に正規化し、8-bit にする。gamma は 1。
- チャンネル数は HDR の作り方で決める。**案 B なら単チャンネル**でよい（HDR が SDR × 1 つの倍率なので、色は失われない）。**案 A なら RGB の 3 チャンネル**にする（単チャンネルでは上の実測のように彩度が落ちる）。Android の仕様は可能なら単チャンネルを勧めている。
- 解像度は**縦横 1/2** で始める。Android の仕様の目安は縦横 1/4。1/2 は輪郭のにじみを避けるための提案で、比較はしていない。
- PQ の符号化は要らない。SDR の白を 1.0 とする相対値で足りる。
- HDR の上限は既定で +3 stops を提案する（根拠は一般的な端末の headroom が 1.5〜3 stops という資料）。

### 3) 圧縮と結合（main）

- 本体: 今の `buildPipeline` の JPEG。ICC と EXIF もそのまま。
- gain map: sharp で JPEG にする。RGB のときは `chromaSubsampling: '4:4:4'`。
- 結合する新しいモジュール（例: `src/main/gainMapJpeg.ts`、目安 150〜250 行）が次を書く。
  - 本体: XMP（`hdrgm:Version` と `Container:Directory`）、ISO の APP2（バージョンだけの 4 バイト）、MPF の APP2
  - gain map: XMP（`hdrgm` の各値）、ISO の APP2（分数で書いた各値）
- 注意:
  - 再現情報の XMP（`src/main/exportXmp.ts`）と `Container` は**同じ XMP packet にまとめる**。
  - セグメントを足すと位置が変わるので、MPF の長さと offset は最後に計算する。
  - 長辺の縮小は本体と gain map に同じ比率でかける。sharpen は本体だけにかける。
  - EXIF 付きの本体での結合は試していない（UNVERIFIED）。

### 4) テスト

- 単体テスト: セグメントを自前で読み、MPF の offset が 2 枚目の SOI を指すこと、ISO と XMP の値が一致すること、本体の画素が gain map なしの書き出しと一致すること。
- macOS だけの検証: ImageIO で HDR の値を読み戻す（ImageIO / Core Image を使う Swift のコード）。

### 追加依存

| 名前 | サイズ | ライセンス |
|---|---|---|
| なし（導入済みの sharp 0.35.3 を使う） | 0 | sharp は Apache-2.0、同梱の libvips は LGPL-3.0-or-later。今と変わらない |

## 落選案と理由

| 案 | 落選理由 | 再検討の条件 |
|---|---|---|
| PQ AVIF を主にする | SDR の代替画像が無い。SNS の対応が不安定。今の sharp では CICP を指定できない | sharp が libvips 8.19 以降になり、CICP を指定できるようになったとき。**2 番目の形式の候補** |
| PQ PNG を主にする | ファイルが大きく、SDR の代替画像が無い | 検証用に安く足せる |
| sharp の自動 gain map | SDR の見た目が現像結果と変わる。生の入力は 1.0 で clip される | sharp が base と gain map を別々に渡す API を持ったとき |
| libultrahdr の同梱 | ビルド、署名、更新の手間が増える。必要なのは結合だけ | 自前の結合に互換性の問題が出たとき。先に `open-ultrahdr` を試す |

## 未確定事項

1. UNVERIFIED: Preview / Photos / Chrome の画面での HDR 表示。HDR 対応の画面で人が見る必要がある。
2. UNVERIFIED: Instagram / Threads への実際の投稿。資料は 2024〜2025 年のもの。
3. UNVERIFIED: ISO 21496-1 の本文（有料）は読んでいない。バイト列は libultrahdr の実装に合わせた。
4. UNVERIFIED: Adobe の gain map 仕様の利用条件。Adobe のページを取得できなかった（HTTP 403）。
5. UNVERIFIED: 実写、33 MP での画質、時間、メモリ、ファイルサイズ。試作は小さな傾斜の画像だけ。
6. UNVERIFIED: Windows / Linux での表示。
7. 判断が要る点: HDR の作り方（A / B）、上限の stops、HDR プレビューを同時に作るか。プレビュー無しだと、ユーザーは HDR の見え方を確認せずに書き出すことになる。

## 出典

- sharp: [Output options](https://sharp.pixelplumbing.com/api-output/)、[v0.35.0 changelog](https://sharp.pixelplumbing.com/changelog/v0.35.0/)
- libvips: [Processing UltraHDR images](https://www.libvips.org/API/8.18/uhdr.html)、[What's new in 8.18](https://www.libvips.org/2025/12/04/What's-new-in-8.18.html)、[ChangeLog](https://github.com/libvips/libvips/blob/master/ChangeLog)、[heifsave.c (8.18.3)](https://github.com/libvips/libvips/blob/v8.18.3/libvips/foreign/heifsave.c)、[uhdr2scRGB.c (8.18.3)](https://github.com/libvips/libvips/blob/v8.18.3/libvips/colour/uhdr2scRGB.c)、[PR #5140](https://github.com/libvips/libvips/pull/5140)
- libultrahdr: [リポジトリ](https://github.com/google/libultrahdr)、[ISO メタデータの実装](https://github.com/google/libultrahdr/blob/main/lib/src/gainmapmetadata.cpp)
- npm: [open-ultrahdr](https://www.npmjs.com/package/open-ultrahdr)、[@monogrid/gainmap-js](https://www.npmjs.com/package/@monogrid/gainmap-js)
- 仕様: [Ultra HDR Image Format v1.1](https://developer.android.com/media/platform/hdr-image-format)、[ISO 21496-1](https://www.iso.org/standard/86775.html)、[PNG の PQ の W3C Note](https://www.w3.org/TR/png-hdr-pq)、[PNG 第 3 版の実装報告](https://w3c.github.io/png/Implementation_Report_3e/)
- 表示互換性: [Apple の ISO gain map 対応](https://gregbenzphotography.com/hdr-photos/apple-macos-ios-hdr-iso-gain-map-21496-1/)、[HDR 対応のまとめ](https://gregbenzphotography.com/hdr)、[Safari 26](https://gregbenzphotography.com/photography-reviews/apple-safari-now-supports-hdr-photography/)、[Safari 26.0 release notes](https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes)、[Safari 26.3](https://webkit.org/blog/17798/webkit-features-for-safari-26-3/)、[Instagram / Threads への投稿](https://gregbenzphotography.com/hdr-photos/how-to-share-hdr-photos-on-instagram-or-threads/)、[Instagram の AVIF の報告（Adobe Community）](https://community.adobe.com/questions-675/instagram-compatible-hdr-output-972306)、[Chrome の gain map（Mozilla Bug 1832622）](https://bugzilla.mozilla.org/show_bug.cgi?id=1832622)、[ISO gain map の試験ページ](https://people.csail.mit.edu/ericchan/hdr/jpeg-gain-map-iso.html)
