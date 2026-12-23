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

## 2026-12-23 sharp の 16-bit TIFF は呼び方を 1 つ欠くと黙って 8-bit や別の値になる
- 症状: `src/main/externalTool.ts` に「同梱の sharp 0.35.3 では 16-bit TIFF の往復が壊れる」と記録されていた。G0 で Electron 43 の main で測ると、0〜65535 の全値と 7008×4672 の乱数画像が完全に一致した。
- 原因: エラーにならずに結果だけが変わる箇所が 4 つある。書くときに `toColourspace('rgb16')` が無いと 8-bit になる。`tiff()` の圧縮を指定しないと JPEG になり、これも 8-bit になる。読むときに `.raw({ depth: 'ushort' })` の前に `toColourspace('rgb16')` が無いと値が変わる。16-bit の画像に `withIccProfile('srgb')` を付けると、sharp は元を P3 とみなして変換する（`withIccProfile('p3')` は画素を変えない）。ICC 付きの 16-bit TIFF を既定のまま読むと、P3 への変換が掛かる。
- 対処 / 再発したら: 書きは `sharp(Uint16Array, { raw }).toColourspace('rgb16').tiff({ compression: 'deflate', predictor: 'horizontal' })`、読みは `sharp(file, { ignoreIcc: true }).toColourspace('rgb16').raw({ depth: 'ushort' })` を `Uint16Array` で見る。sRGB の ICC は、ICC なしで書いたファイルの IFD0 にタグ 34675 を足して付ける（G0 で画素が変わらないこと、sharp・sips・tiffinfo が読めることを確認した）。8-bit の書き出しの ICC が画素を変える件は `docs/decisions/0007-export-icc-attach-only.md`。
