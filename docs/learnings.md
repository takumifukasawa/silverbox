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

## 2026-12-23 アプリの `button {}` が vernia-ui のボタンを上書きする
- 症状: vernia-ui の CSS を `@import ... layer(vernia)` で読むと、`base.css` の要素セレクタ `button { background; border; padding }` が vernia-ui のボタン（◂ ▸、Button、Checkbox）の見た目を消す。
- 原因: layer に入っていない CSS は、詳細度に関係なく layer の中の CSS に勝つ。
- 対処 / 再発したら: アプリ側の要素セレクタは `button:where(:not([class*='vn-']))` のように vernia-ui の要素を外す。`:where()` で詳細度を上げないので、画面ごとの上書きは今までどおり効く。生の `input` / `select` に要素セレクタを足すときも同じ形にする。

## 2026-12-23 フォーカスした NumberField で Backspace がノードを消す
- 症状: vernia-ui の NumberField は `<div role="spinbutton">` なので、フォーカスがあっても React Flow は入力欄と見なさず、Backspace / Delete で選択中のノードを消す。
- 原因: React Flow は `input` / `select` / `textarea` / contenteditable と `.nokey` の中のキーだけを無視する。
- 対処 / 再発したら: kit の NumberField と Checkbox / Switch の外側に `nokey` を付けている。kit に新しいフォーカスを取る部品を足すときも `nokey` を付け、`kit/keys.ts` にその部品のキーを足す。

## 2026-12-23 verify を 1 本だけ直接回すと、全体の実行では通る検査が落ちる
- 症状: `npm run verify:ms4` が「autosave persists the arranged positions」の前の `waitForFunction(!graphDirty)` で timeout する。`npm run verify` の中では通る。
- 原因: 直接回すと `scripts/run-verify.mjs` の隔離（テスト画像のハードリンク、空の userData、空の project）が無く、手元の設定や前に残った sidecar の影響を受ける。同じコードを隔離して回すと 23 件すべて通る。
- 対処 / 再発したら: コードを疑う前に、`SILVERBOX_TEST_ARW` / `SILVERBOX_TEST_JPG` / `SILVERBOX_USER_DATA` / `SILVERBOX_TEST_PROJECT` に一時フォルダのパスを渡して回し直す（渡し方は `run-verify.mjs` の `setupIsolation`）。

## 2026-12-23 userData を分けても、プリセットの検査は利用者の本物のライブラリに書く
- 症状: 一時フォルダを `SILVERBOX_USER_DATA` に渡して verify を回したのに、`~/Silverbox/Library` に検査用のプリセットができた。残ったファイルのせいで `verify-presets` も落ちた。
- 原因: ライブラリの場所は userData ではなく `settings.json` の `libraryDir`（既定は `~/Silverbox/Library`）で決まる。空の userData を渡すと既定の場所になる。単独で回したときに自分で `libraryDir` を用意するスクリプトも、`SILVERBOX_USER_DATA` が渡されていると用意しない。
- 対処 / 再発したら: verify を自作のスクリプトから回すときは、`scripts/lib/testProject.mjs` の `seedLibraryDir(<userData>)` を先に呼ぶ（`run-verify.mjs` と同じ）。回した後に `~/Silverbox/Library` の更新日時が変わっていないことも見る。

## 2026-12-23 `useEffect(() => el.scrollIntoView())` が画面全体を消す
- 症状: 部品が消えるときに React の木がまるごと外れ、画面が空になる。verify では `window.__debug` が undefined になる。型検査は通る。
- 原因: 同梱の Chromium の `scrollIntoView` は Promise を返す。波括弧の無い矢印関数だと、それが effect の後始末の関数として React に渡り、呼び出しで例外になる。
- 対処 / 再発したら: effect の中の DOM の呼び出しは波括弧で囲み、何も返さない。

## 2026-12-24 写真の切り替え中は `imagePath` と編集中の内容が別の写真を指す
- 症状: 前の写真の編集が次の写真に入る、前の写真の look に次の写真の `photo` / `fingerprint` が書かれる。PC の負荷が高いときだけ画面検査が落ちる（verify-reroute の「the look file feeds the output exactly once」など）。
- 原因: `openImageByPath` は `imagePath` を先に新しい写真へ変え、`graph` / `currentLookPath` / `sidecar*` は読み込みが終わるまで前の写真のまま残す。読み込みに失敗すると、その状態が続く。プロジェクトの切り替えでは、`project` が変わってから最初の写真の読み込みが始まるまで、前のプロジェクトの写真が `ready` のまま残る。
- 対処 / 再発したら: `src/renderer/store/appStore.ts` で編集中の内容の持ち主を知るときは `imagePath` でなく `documentPhoto(state)` を使う。`await` をまたぐ処理は、前に `documentToken(get())` を取り、後で `isOpenDocument(token)` を確かめる。順序を固定した再現は `src/renderer/store/appStore.photoSwitch.test.ts`。look を読んで変えて書く処理は、読む前に `using _turn = await lookTurn(lookPath)`（`src/renderer/store/lookSaves.ts`）で順番を取る。その中で `saveGraph` や `openImageByPath` を待つと、互いに待ち合って止まる。画面検査でプロジェクトを切り替えた後は、`projectState().dir` と `ready` だけでなく `folderState().currentPath` が新しい写真になるまで待つ。

## 2026-12-24 `page.waitForFunction(fn, { timeout })` の時間の指定は効かない
- 症状: 120 秒待つつもりの画面検査が、負荷の高いときに 30 秒で「Timeout 30000ms exceeded」になる。
- 原因: 2 番目の引数は `fn` に渡す値で、設定は 3 番目。間違えても何も報告されず、Playwright の既定の 30 秒になる。351 か所にあった。
- 対処 / 再発したら: `waitForFunction(fn, null, { timeout })` と書く。`scripts/check-verify-waits.mjs`（commit 時の検査）が見つける。直すときに 30 秒未満の指定は 30 秒にした（それまで実際に待っていた時間より短くしないため）。
