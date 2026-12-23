# Brief: ICC プロファイルの同梱（AdobeRGB 互換 / Display P3）

Status: 調査完了・未承認（調査日 2026-12-24）。実装タスクは未着手。

法律の専門家による確認ではない。条文は配布元の原文を読んだが、解釈が要る点は UNVERIFIED と書く。

## 推奨案

**同梱できる。AdobeRGB 互換は CC0 の `AdobeCompat-v2.icc` を使う。Display P3 は追加のファイルが要らない**（CC0 の互換プロファイルを sharp が既に内蔵している）。Adobe と Apple の純正ファイルは同梱しない。

### 同梱できるファイルと出典

| 用途 | ファイル | 出典 | ライセンス | 判断 |
|---|---|---|---|---|
| AdobeRGB 互換 | `AdobeCompat-v2.icc`（374 B） | [Compact-ICC-Profiles](https://github.com/saucecontrol/Compact-ICC-Profiles/blob/master/profiles/AdobeCompat-v2.icc) | [CC0 1.0 全文](https://github.com/saucecontrol/Compact-ICC-Profiles/blob/master/license) | **推奨** |
| 同上（ICC v4） | `AdobeCompat-v4.icc`（480 B） | [同](https://github.com/saucecontrol/Compact-ICC-Profiles/blob/master/profiles/AdobeCompat-v4.icc) | 同上 | 可。v2 を推す理由は後述 |
| 同上 | `ClayRGB1998.icm`（576 B） | [ArgyllCMS 3.5.0 ソース](https://www.argyllcms.com/Argyll_V3.5.0_src.zip) の `ref/` | public domain（同 zip の `ref/ReadMe.txt` とファイルの cprt タグ） | 予備 |
| Display P3 | `DisplayP3Compat-v4.icc`（480 B） | [Compact-ICC-Profiles](https://github.com/saucecontrol/Compact-ICC-Profiles/blob/master/profiles/DisplayP3Compat-v4.icc) | CC0 1.0（上と同じ） | **sharp が内蔵済み。何も足さない** |

SHA-256（2026-12-24 に取得した実物）:

- `AdobeCompat-v2.icc`: `60fb2adecacf82132db0b1c09b303316f3bbd9e2823e7ba096d01627d12d57c9`
- `AdobeCompat-v4.icc`: `1e35b53d118eba6835a7bac06137ea87cd5ad6eee97b20a88b29ab6356b00e43`
- `ClayRGB1998.icm`: `e945897dbf449f1a5edb7c82cdab7473c08d39193cde0ad3f8286ba33c1f1b61`
- `DisplayP3Compat-v4.icc`: `231752984cd4a5278e1b8d2390fe496767d4511fc81f54e1a5c69ae9ab4c42b5`

### 落選案（同梱しないファイル）と理由

| ファイル | 理由 |
|---|---|
| Adobe 純正 `AdobeRGB1998.icc` | 契約上は同梱できるが、利用者の同意の取得と Adobe への補償の義務が付く |
| Apple 純正 `Display P3.icc` | 著作権は Apple にあり、再配布の許諾が見つからない |
| `ClayRGB-elle-*.icc` | CC BY-SA 3.0。同梱の余地はあるが、CC0 の同等品があるので表示と継承の条件を負う理由がない |

## 現状の実装

- リポジトリに `.icc` / `.icm` は無い。`src/main/exportIcc.ts` の `iccProfileName()` が sharp の内蔵プロファイル名 `'p3'` / `'srgb'` を返し、`src/main/imageExport.ts` が `withIccProfile()` に渡す。
- sharp 0.35.3（libvips 8.18.3）が埋め込む P3 を取り出して比べた。480 B、cprt タグは `CC0`、desc タグは `sP3C` で、`DisplayP3Compat-v4.icc` と SHA-256 が一致した。libvips の commit にも "Uses the CC0-licensed ICC v4 profiles provided by" Compact-ICC-Profiles とある（[d6ec96f](https://github.com/libvips/libvips/commit/d6ec96f82551662afc0b59112d1d3607ec2ce86c)）。
- 内蔵の sRGB も cprt タグが `CC0` だった。
- アプリ本体は MIT（`LICENSE`）。同梱物の表記先は `THIRD_PARTY_NOTICES.md` で、`package.json` の `build.extraResources` によりアプリに入る。

## 1. Adobe の規約

Adobe の契約は 2 種類あり、入手経路で条件が逆になる。

**同梱用（Color Profile Bundling Agreement）** — [Adobe の原文](https://www.adobe.com/support/downloads/iccprofiles/icc_eula_mac_dist.html) / [全文の写し](https://scancode-licensedb.aboutcode.org/adobe-color-profile-bundling.LICENSE)

> Adobe also grants you the rights to distribute the Software: (a) on a standalone basis (b) as embedded within digital image files. (c) as embedded within hardware products [...] and (d) as bundled with your own application software, provided that you comply with all the distribution requirements in Section 3 below.

Exhibit A の対象に Adobe RGB (1998) が入っている。第 3 条などの条件は次のとおり。

- 配布から生じる請求について Adobe を補償する（"defend, indemnify and hold harmless Adobe"）。
- 配布の前に利用者の同意を得る（"by first obtaining the agreement of the end user"）。Adobe の EULA か、条件を満たす自前の契約を使う。
- 改変しない。プロファイルは ICC の記述文字列の名前で示す。

**エンドユーザー用（Color Profile License Agreement）** — 上の写しの Exhibit B / [Adobe の原文](https://www.adobe.com/support/downloads/iccprofiles/icc_eula_win_end.html)

> No other distribution of the Software is allowed; including, without limitation, distribution of the Software when incorporated into or bundled with any application software.

エンドユーザー用にダウンロードしたファイルや macOS 付属のファイルを、そのまま同梱してはいけない。

MIT で公開するアプリに利用者の同意画面と補償を足すことになるので、純正の同梱は勧めない。なお画像への埋め込みは両方の契約が認めている。

**名称**: [Adobe RGB (1998) 仕様書](https://www.adobe.com/digitalimag/pdfs/AdobeRGB1998.pdf) p.2 は、ライセンスを受けていない会社の製品に Adobe RGB の商標を使うことを認めていない。互換を示す場合は、事実であり消費者を混同させない限り "compatible with the Adobe RGB (1998) ICC profile" と書いてよいとしている。[Adobe のページ](https://www.adobe.com/digitalimag/adobergb.html) も、他社が作ったプロファイルは "Adobe RGB (1998)" と呼べず、"compatible with Adobe RGB (1998)" のような表現が要るとする。

## 2. 互換プロファイルの候補

- **Compact-ICC-Profiles（CC0）**: [readme](https://github.com/saucecontrol/Compact-ICC-Profiles/blob/master/readme.md) に "All profiles in this collection are released to the public domain under the Creative Commons CC0 license" とある。Adobe 純正との差は 1/2^16 以内と記載されている。オープンソースかどうかを問わず同梱でき、表示義務も無い。
- **Elle Stone の ClayRGB（CC BY-SA 3.0）**: [LICENSE](https://github.com/ellelstone/elles_icc_profiles/blob/master/LICENSE) によると、プロファイルは CC BY-SA 3.0（[全文](https://creativecommons.org/licenses/by-sa/3.0/legalcode)）、生成コードは GPL v2 以降。無改変で同梱するなら作者名とライセンスの表示が要る。アプリ本体に継承が及ぶか、書き出した画像への埋め込みがどう扱われるかは **UNVERIFIED**。
- **ArgyllCMS**: `ref/ReadMe.txt` が `ClayRGB1998.icm` を public domain に挙げている。desc タグは "Interchangeable with Adobe RGB (1998)"。同じフォルダの `DisplayP3.icm` は AGPL v3 側の一覧にあるので使わない。
- **colord（GPL v2）**: ICC ではなく生成元の [XML](https://github.com/hughsie/colord/blob/main/data/profiles/AdobeRGB1998.iccprofile.xml) を持つ。XML の license 欄は CC0、名称は "Compatible with Adobe RGB (1998)"。名称の付け方の前例になる。ICC への変換が要るので採らない。
- **Oyranos / OpenICC**: `compatibleWithAdobeRGB1998.icc` の存在は [2006 年の投稿](https://lists.freedesktop.org/archives/openicc/2006q3/000776.html) で確認した。ライセンス原文は確認できておらず **UNVERIFIED**。候補から外す。
- **ICC 公式**: [Profile Library](https://registry.color.org/profile-library/) に自由な再配布を認める文言があるが、対象は "Where ICC is the copyright owner" に限る。ページの一覧に AdobeRGB 互換は見当たらない。

タグを読んで比べたところ、`AdobeCompat-v2/v4` と ClayRGB-elle の V2/V4（g22）の RGB の色度値は小数 5 桁まで同じだった。ガンマは `AdobeCompat-v2` が仕様どおりの 2.19921875、`AdobeCompat-v4` が 2.19999695 で、v4 は暗部の傾き制限も入れている。仕様の値と一致し、v2 しか読めないソフトでも使えるので v2 を推す。

## 3. Display P3

- [ICC の Display P3 のページ](https://registry.color.org/rgb-registry/displayp3) が配る `Display P3.icc` は、macOS 付属のものと SHA-256 が同じだった。cprt タグは "Copyright Apple Inc., 2022" なので、上の ICC の許諾文は当てはまらないと読める。
- [macOS Tahoe の SLA](https://www.apple.com/legal/sla/docs/macOSTahoe.pdf) 2.J は、明示的に許された場合を除き "you may not rent, lease, lend, sell, redistribute or sublicense the Apple Software" とする。ColorSync のプロファイルに限った許諾は見つからなかった。ICC のサイトから取ったファイルの再配布条件は **UNVERIFIED**。
- 代替は CC0 の `DisplayP3Compat-v4.icc`。純正に近い `DisplayP3-v4.icc`（CC0）もあるが、赤の Z が負（-0.00105）で、readme は ICC 仕様に反するため一部のソフトで問題が出うると警告している。今の内蔵品のままでよい。

## 4. 同梱しない場合の代替と、実装上の制約

**`withIccProfile` はファイルが要る**: 受け取るのは内蔵名かファイルパスで、Buffer は渡せない。asar の中のパスを libvips は読めないので、パスで渡すなら asar の外に置く必要がある（asar の挙動は未実測）。

**AdobeRGB に `withIccProfile(ファイル)` を使うと色が壊れる**: sharp は入力を sRGB（8-bit）か P3（16-bit）とみなして変換する（`node_modules/sharp/src/pipeline.cc:350` と `:893`）。AdobeRGB で符号化済みの (255,0,0) が (219,0,0) になった。`docs/decisions/0007-export-icc-attach-only.md` の P3 の問題と同じ原因で、AdobeRGB には 16-bit にして避ける手も効かない。

**変換なしで添付する方法はある**: 画素を無圧縮 TIFF にして ICC タグを付け、`sharp(tiff).keepIccProfile()` で書き出す。sharp 0.35.3 で次を確認した。

| 条件 | タグなしで同じ処理をした結果との最大差 |
|---|---|
| PNG / JPEG | 0 / 0 |
| 縮小（PNG） | 0 |
| 縮小 + シャープ + EXIF + XMP（PNG / JPEG） | 0 / 0（ICC・EXIF・XMP とも残る） |
| 16-bit TIFF（縮小なし） | 0 |

タグの追記は既存の `src/main/tiffIccTag.ts` の `appendIccProfileTag` と同じ方式で、今はファイルにしか書けないので、メモリ上の TIFF に書く処理が要る。16-bit TIFF の書き出しは、完成したファイルに `appendIccProfileTag` で追記する今の sRGB の経路をそのまま使える。ICC は Buffer で扱うので、asar の制約も受けない。

**実行時に生成する道**: ライブラリは不要。行列とガンマだけの ICC v2 を標準の Buffer で約 30 行で組み、472 B のプロファイルを作れた。libvips で読み込め、変換結果は AdobeCompat-v2 と一致した（比べたのは先頭 12 個の値と最大差）。desc に "Compatible with Adobe RGB (1998)" と書ける。ColorSync や Photoshop では未確認。

| ライブラリ | ライセンス | 生成 |
|---|---|---|
| [cmx-icc](https://www.npmjs.com/package/cmx-icc) 0.2.0 | MIT OR Apache-2.0 | できる（WASM、約 370 KB） |
| [iccdev](https://www.npmjs.com/package/iccdev) 2.3.28 | BSD-3-Clause | XML から作れる（約 150 MB で過大） |
| [lcms-wasm](https://www.npmjs.com/package/lcms-wasm) 1.0.5 | MIT | 生成 API の有無は未確認 |
| [jscolorengine](https://www.npmjs.com/package/jscolorengine) 1.7.3 | MPL-2.0 | 読み取りと変換が中心 |

ライセンスは npm の登録情報による。sharp が内包する lcms2（MIT）の生成 API は、sharp の JS から呼べない。

## 実装タスクへの提案

1. `AdobeCompat-v2.icc` を無改変で置き、`THIRD_PARTY_NOTICES.md` に出典・CC0・SHA-256 を書く（CC0 に表示義務は無いが来歴を残す）。sharp 内蔵の P3 / sRGB の来歴も併記するとよい。
2. 添付は `keepIccProfile()` の方式にし、画素差 0 のテストで固定する。`withIccProfile(ファイル)` は使わない。
3. 画面の表記は「Adobe RGB (1998) 互換」/ "Compatible with Adobe RGB (1998)" にする。
4. AdobeRGB の行列とガンマで画素を符号化する処理（レンダラ側）が別に要る。

## 未確定事項

- UNVERIFIED: 書き出し先の選択肢に短く "AdobeRGB" とだけ書くことが商標上許されるか。上の 3 の表記なら Adobe の指示に沿う。
- UNVERIFIED: Adobe の契約が現在も有効な最新のものか。ページは公開されているが、日付の記載は確認していない。仕様書（2005 年）は同梱に追加の契約への署名が要ると書いており、今の契約との関係も不明。
- 判断が要る: `AdobeCompat-v2.icc` の desc は `A98C` で、Photoshop などに出るプロファイル名がこの略号になる見込み（実機未確認）。分かりやすい名前にするなら、desc を書き換えるか自前で生成する。CC0 なのでどちらも許される。
- 未確認: 中間の TIFF を作ることによるメモリと時間の増加（検証は最大 600×400）。16-bit で縮小やシャープと併用した場合。Photoshop / Preview / ブラウザでの表示。

## 検証の範囲

ICC の比較と sharp の検証は使い捨てのスクリプトで行い、リポジトリには含めていない。
