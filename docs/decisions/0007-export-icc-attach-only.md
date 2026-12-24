# 0007: 書き出しの ICC は添付だけにし、画素を変えない

- 日付: 2026-12-23
- 状態: 採用（実装済み。P3 の書き出しの色が変わることはユーザーの確認待ちで、確認が取れるまで main に入れない）

## 背景

レンダラは書き出しの色空間（sRGB か Display P3）で符号化した RGBA8 を main に渡し、`src/main/imageExport.ts` が sharp で JPEG / PNG にして ICC を付ける。コメントには「`withIccProfile` は添付するだけ」と書いてあったが、sharp 0.35.3 の `withIccProfile` は「処理用のプロファイル」からの `icc_transform` もする。処理用のプロファイルは画像の解釈で決まり、8-bit の入力は sRGB、16-bit（`rgb16`）の入力は P3 とみなされる（sharp の `src/pipeline.cc` の `processingProfile`）。

そのため P3 に符号化済みの画素が sRGB とみなされ、もう一度 P3 へ変換されていた。(255,0,0) は (234,51,34) になり、P3 の書き出しは意図より彩度が低かった。`verify:exportsettings` の実写の比較では、sRGB の範囲内の画素で最大 23/255 ずれていた。sRGB の書き出しは sRGB → sRGB の変換で恒等なので、影響を受けていない。

## 採用案

P3 の書き出しでは、RGBA8 を値 × 257 の `Uint16Array`（RGB の 3 チャンネル）にして sharp に渡す。sharp は 16-bit の入力を P3 とみなすので、P3 → P3 の変換は恒等になり、符号化のときの 16 → 8-bit の変換で元の値に戻る。sRGB の書き出しは今までの処理のまま変えない。処理は `src/main/exportIcc.ts` にまとめた。

結果（`src/main/imageExport.test.ts` と `verify:exportsettings` で確かめる）:

- P3 の PNG は、ICC を無視して読んだ画素がレンダラの画素と完全に一致する。
- P3 の JPEG は、タグなしで同じ画素を圧縮した結果と一致する。
- 縮小は 16-bit で行われ、8-bit で縮小した結果との差は 1/255 以内。
- sRGB の書き出しは、修正の前後でファイルのバイト列が一致する。

この方法は sharp の内部の振る舞いに頼る。そのため単体テストで固定し、sharp を更新して振る舞いが変わればテストが落ちる。

## 落選案と落選理由

- **ICC を付けずに書き出し、PNG の iCCP / JPEG の APP2 を自前でファイルに書き足す**: sharp の内部に頼らないが、PNG のチャンクの CRC と順序、JPEG のセグメントの分割、EXIF との並びを自前で持つことになる。今の sharp で目的を満たせるので、コードを増やす理由が弱い。16-bit の sRGB の TIFF は sharp だけでは画素を変えずに ICC を付けられないので、そちらでは G0 の調査結果に従って自前で付ける（G6）。
- **`withIccProfile(..., { attach: false })` と `keepIccProfile()` の組み合わせ**: 生の画素の入力には ICC が無く、付ける手段にならない。
- **P3 の書き出しで、渡す前に P3 → sRGB に戻しておく**: 量子化を 2 回通り、画素が意図した値からずれる。

## 影響・やり直す条件

- 既存の P3 の書き出しは、同じ写真を書き出し直すと色が変わる（彩度が上がり、意図した色になる）。ユーザーの確認待ち（`docs/spec/features-next-2.md` の「利用者の確認待ち」の S0）。
- P3 の書き出しでは main のメモリが一時的に増える（33 MP で RGB16 の約 200 MB）。
- sharp を更新して `imageExport.test.ts` の P3 のテストが落ちたら、自前で ICC を書き足す案に切り替える。
