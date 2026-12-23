# Brief: 手動の遠近補正の設計

Status: DESIGN（2026-12-23、レビュー待ち）。受け入れ条件は [../spec/perspective.md](../spec/perspective.md)。行番号は `08a2905` 時点。

## 式

W×H は 90°・反転の後の寸法、O は中心、R = √(W²+H²)/2、κ = 0.5、`k = −(κ/R)·(horizontal, vertical)/100`。`rot` は `cropFit.ts` の回転。

- 順（写真 q → 平面 p）: `r = rot(q − O, +a)`、`w = 1 + k·r`、`p = O + r/w`
- 逆（シェーダー）: `v = p − O`、`d = 1 − k·v`、`q = O + rot(v/d, −a)`
- 順序は 90°・反転 → 角度 → 遠近 → 切り抜き。レンズ補正は今の位置（逆変換では q の後）。
- 切り抜きは [0,1] の中なので `d ≥ 1 − √2/2 ≈ 0.293`。念のため `d <= 1e-4` は黒。枠の外のマスク端点・スポット複製元の順変換だけ `w` を 1e-4 で下限にする。
- 焦点距離は使わない。EXIF に依存すると文書だけで描画できなくなる（DESIGN.md 原則 9）。

## 値が 0 のとき

`RESAMPLE_SHADER` の文字列、48 バイトの uniform、パイプラインを変えない。遠近用は別の文字列・パイプライン・64 バイトの uniform（`p3` に k）。0 なら `plan.geometry.perspective` を付けない。`isIdentityGeometry` と `isIdentityMap` に遠近の判定を足す。

## マスクとスポット

画素ごとにアンカー空間へ戻して評価する。`v = S·uv + t`（S = diag(crop.w·W, crop.h·H)、t = crop.xy·(W,H) − O）、`den = 1 − k·v`、`anchor = (rot(v, −a) + O·den)/den`。係数の行列は CPU の倍精度で作る。保存されたままの形と今の式を W×H の寸法で当てる。スポットの複製元は `anchor + (src − dst)` を順変換し、`textureLoad` 4 回の双線形で読む。shaderId は `mask/analytic-persp`、`spots/clone-persp`（パイプラインは shaderId で使い回される）。`cpuMaskShape` にも同じ経路を足す。

落選: 円のまま半径を換算（最大 294 px ずれる）、中心での近似楕円（247 px）、厳密な楕円（ぼかしの帯が合わない）、遠近の前に処理（グラフの順序が変わる）。

## 切り抜き

空白が入らない条件（v は O から、c = cos a、s = sin a）: `±(c·vx + s·vy)` は `W/2·(1 − k·v)` 以下、`±(−s·vx + c·vy)` は `H/2·(1 − k·v)` 以下。上の `rot` の向きに合わせて実装する。有効な範囲は凸。

- 合わせ方: 元の切り抜き中心の写真の点を新しい変換で移す → 元の大きさが [0,1] に収まるまで中心を O へ寄せる → 最大の縮小率 s ≤ 1 を閉じた式で解く。幅か高さが 0.05 を切るときは中心をさらに寄せて解き直し、それでも足りないときだけ短い辺を 0.05 にして縦横比を崩す。最後に必ず有効判定をする。
- スライダーは、ドラッグ開始時の切り抜きから毎回計算する。
- 遠近 0 の文書では今の関数をそのまま使う。

## 90° と反転での値の入れ替え（新しい horizontal, vertical）

左 90°: (V, −H)。右 90°: (−V, H)。反転（`quarterTurns` が偶数）: (−H, V)。奇数: (H, −V)。反転で `angle` の符号が変わらない今の動きは、この作業では直さない。

## 保存

`geometry` の中に置くと、変更前のバージョンの `sanitizeGeometry` / `clampGeometry` が落とす。input ノード直下なら残る。メモリ上では `geometry.perspective?` に畳み、保存と読み込みの所だけで出し入れする。両方 0 ならメモリ上でもキーを付けない。`geometry` を手で組み直す所（`CanvasView.tsx` の切り抜きモード、`CropOverlay.tsx` の `setGeometry` 5 か所）は落とすので `{ ...geometry, crop }` にする。型検査では見つからない。

## タスク

| # | 内容 | 主なファイル | 依存 |
|---|---|---|---|
| K1 | 型・保存・恒等判定・plan・差分 | `graphDoc.ts`、`diffLook.ts`、`sidecar-spec.md` | G1 |
| K2 | 変換と切り抜きの計算 | 新規 `perspective.ts`、`anchorSpace.ts`、`cropFit.ts` | K1 |
| K3 | 読み直しのシェーダー | `graphRenderer.ts` | K2 |
| K4 | マスクとスポットのシェーダー | `maskNode.ts`、`spotsNode.ts`、`graphDoc.ts` | K2 |
| K5 | 実アプリの検査（期待値はスクリプト側で独立に計算） | `verify-perspective.mjs` | K3、K4 |
| K6 | 切り抜きモードの操作 | `CropOverlay.tsx`、`CanvasView.tsx` | K3、vernia-ui T05 |
| K7 | マスク・スポットの輪郭とハンドル | overlay 各種、`InspectorPanel.tsx` | K4、K6、vernia-ui T02 |

K6 が入るまで、手書きの `perspective` は切り抜きの操作で消える。K1〜K6 はまとめて main に入れる。`graphDoc.ts` を共有する F3b とは同時に進めない。

## 未測定・未確認

縮む側の画質（最大約 3 倍の縮小を双線形 1 回で読む）、スポット 32 個の速度、Lightroom の符号と強さ。K5 で格子を見て、必要なら遠近用だけ 4 点の平均にする。
