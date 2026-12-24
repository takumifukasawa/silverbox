# Brief: 手動の遠近補正の設計

Status: DESIGN（2026-12-23、Fable のレビュー反映済み）。受け入れ条件は [../spec/perspective.md](../spec/perspective.md)。行番号は `08a2905` 時点。

## 式

W×H は 90°・反転の後の寸法、O は中心、R = √(W²+H²)/2、κ = 0.5、`k = −(κ/R)·(horizontal, vertical)/100`。`rot` は `cropFit.ts` の回転。

- 順（写真 q → 平面 p）: `r = rot(q − O, +a)`、`w = 1 + k·r`、`p = O + r/w`
- 逆（シェーダー）: `v = p − O`、`d = 1 − k·v`、`q = O + rot(v/d, −a)`
- 順序は 90°・反転 → 角度 → 遠近 → 切り抜き。レンズ補正は今の位置（逆変換では q の後）。
- 切り抜きは [0,1] の中なので `d ≥ 1 − √2/2 ≈ 0.293`。念のため `d <= 1e-4` は黒。画面の輪郭を描くときは、線分をアンカー空間で `w = 1e-4` の直線で切ってから順変換する。
- 焦点距離は使わない。EXIF に依存すると文書だけで描画できなくなる（DESIGN.md 原則 9）。

## 値が 0 のとき

`RESAMPLE_SHADER` の文字列、48 バイトの uniform、パイプラインを変えない。遠近用は別の文字列・パイプライン・64 バイトの uniform（`p3` に k）。0 なら `plan.geometry.perspective` を付けない。シェーダーは `resampleShader(perspective: boolean)` の 1 つの関数から作り、`false` の出力が今の文字列と一致することを unit test で固定する。パイプラインと uniform の選択も 1 つの関数にまとめ、呼び出し 3 か所（プレビュー、`renderToPixels`、`captureCutPointPixels`）が使う。plan には k でなく `{ horizontal, vertical }` を載せ、k は `perspective.ts` の 1 つの関数で作る。stats に遠近用のパイプラインを作ったかを出す。`isIdentityGeometry` と `isIdentityMap` に遠近の判定を足す。

## マスクとスポット

画素ごとにアンカー空間へ戻して評価する。`v = S·uv + t`（S = diag(crop.w·W, crop.h·H)、t = crop.xy·(W,H) − O）、`den = 1 − k·v`、`anchor = (rot(v, −a) + O·den)/den`。係数の行列は CPU の倍精度で作る。保存されたままの形と今の式を W×H の寸法で当てる。スポットの複製元は `anchor + (src − dst)` を順変換し、最も近い画素を 1 回読む（双線形だと複製した範囲だけ粒状感が減るため）。重みが 0 なら読まない。shaderId は `mask/analytic-persp`、`spots/clone-persp`（パイプラインは shaderId で使い回される）。`cpuMaskShape` にも同じ経路を足す（unit test の期待値用。アプリ内では実行されない）。`buildPlan` に寸法が渡らないとき（サムネイルなど）は、今の shaderId を変換なしで使う。

落選: 円のまま半径を換算（最大 294 px ずれる）、中心での近似楕円（247 px）、厳密な楕円（ぼかしの帯が合わない）、遠近の前に処理（グラフの順序が変わる）。

## 切り抜き

空白が入らない条件（v は O から、c = cos a、s = sin a）: `±(c·vx − s·vy) ≤ W/2·(1 − k·v)`、`±(s·vx + c·vy) ≤ H/2·(1 − k·v)`（`rot(v, −a)` の 2 成分）。有効な範囲は凸。

- 合わせ方: 元の切り抜き中心の写真の点を新しい変換で移す → 元の大きさが [0,1] に収まるまで中心を O へ寄せる → 最大の縮小率 s ≤ 1 を閉じた式で解く。幅か高さが 0.05 を切るときは、中心から O までの線分上で `s·min(w0, h0) ≥ 0.05` を満たす最も手前の点を二分探索で求める。O でも満たせないときは、[0,1] に収めるため寄せた後の中心へ戻し、短い辺を 0.05 に固定して長い辺だけを同じ式で解き直す。それでも有効判定に落ちたら、O を中心にした 0.05×0.05 を返す。
- スライダーは、ドラッグ開始時の切り抜きから毎回計算する。値が開始時と等しいときは、計算せずに開始時の切り抜きを返す。
- 移動: 大きさを固定した有効な中心の集合は、半平面 8 本（写真の 4 辺 × 最も張り出す隅、[0,1] の 4 辺）の交わりで凸多角形になる。提案された中心を、その最も近い点へ移す。
- 拡大縮小: `constrainRectAlongPath` を遠近対応の有効判定で使う。比率の選択: 中心を保って縮め、判定に落ちたら合わせ直す。角度の変更: `fitRotatedCrop` でなく上の合わせ方を使う。
- 遠近 0 の文書では今の関数をそのまま使う。

## 90° と反転での値の入れ替え（新しい horizontal, vertical）

左 90°: (V, −H)。右 90°: (−V, H)。反転（`quarterTurns` が偶数）: (−H, V)。奇数: (H, −V)。遠近が 0 でないときは切り抜きも同時に回す。左 90°: `{x: y, y: 1−x−w, w: h, h: w}`。右 90°: `{x: 1−y−h, y: x, w: h, h: w}`。反転: 偶数で `x → 1−x−w`、奇数で `y → 1−y−h`。最後に有効判定をし、落ちたら合わせ直す。反転で `angle` の符号が変わらない今の動きは、この作業では直さない。

## 保存

`geometry` の中に置くと、変更前のバージョンの `sanitizeGeometry` / `clampGeometry` が落とす。input ノード直下なら残る。メモリ上では `GeometryParams.perspective` に畳み、**必須**の項目にする（0 のときも `{ vertical: 0, horizontal: 0 }`）。`geometry` を手で組み直す所（`CropOverlay.tsx` の 6 か所、`CanvasView.tsx` の切り抜きモード、`clampGeometry`）が落とすのを、型検査で見つけるため。0 のときに省くのは `serializeGraphDoc` と `buildPlan` だけ。`clampGeometry` は −100〜100 に収めて返す。`KNOWN_NODE_KEYS` に足し、畳んだ後はノード直下から消す。input 以外のノードの `perspective` は知らないキーとして残す。v4 より前の座標の移行では遠近を無視する。

## タスク

| # | 内容 | 主なファイル | 依存 |
|---|---|---|---|
| K1 | 型・保存・恒等判定・plan・差分、`CropOverlay` / `CanvasView` の最小の追従 | `graphDoc.ts`、`diffLook.ts`、`sidecar-spec.md` | K2、F3b |
| K2 | 変換と切り抜きの計算 | 新規 `perspective.ts`（引数は数値で受け、K1 の型に依存しない） | なし |
| K3 | 読み直しのシェーダー | `graphRenderer.ts` | K1 |
| K4 | マスクとスポットのシェーダー | `maskNode.ts`、`spotsNode.ts`、`anchorSpace.ts`、`graphDoc.ts` の mask・spots の分岐 | K1（K3 と並行可） |
| K5 | 実アプリの検査（期待値はスクリプト側で独立に計算） | `verify-perspective.mjs` | K3、K4 |
| K6 | 切り抜きモードの操作（移動・比率・角度・90°・反転の制約を含む） | `CropOverlay.tsx`、`CanvasView.tsx` | K3、vernia-ui T05 |
| K7 | マスク・スポットの輪郭とハンドル | overlay 各種、`InspectorPanel.tsx` | K4、K6、vernia-ui T02 |

K1〜K6 はまとめて main に入れる。`graphDoc.ts` を共有する F3b とは同時に進めない。

## 未測定・未確認

細長い切り抜きでは、スライダーの 1 目盛りで切り抜きが大きく跳ぶことがある。K6 で 6000×4000・角度 0・1 軸の無作為な切り抜きを短い辺の大きさごとに 2000 個測ると、1 目盛りで 0.03（画像の幅・高さに対する比）を超えて跳ぶものは、開始時の短い辺が 0.05 で 18%、0.06 で 7%、0.08 以上で 0.1% だった。最大は 0.95（上端の 0.997×0.05 の切り抜きが中心へ寄った後に 0.05×0.05 になる）。空白は入らず、同じドラッグの中で戻せば元に戻る。原因は `perspective.ts` の `fitFromCentre` が、中心でも最小寸法を満たせなくなったときに別の合わせ方へ切り替わること。直すかは手触り確認で決める。縮む側の画質（最大約 3 倍の縮小を双線形 1 回で読む）、スポット 32 個の速度、Lightroom の符号と強さ。K5 で格子を見て、必要なら遠近用だけ 4 点の平均にする。
