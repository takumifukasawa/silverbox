# design — デザインガイドライン

| 場所 | 中身 |
|---|---|
| [guidelines/](guidelines/README.md) | どのプロジェクトでも同じ見た目と操作の規則。値は vernia-ui のテーマのキーで書く |
| [silverbox.md](silverbox.md) | silverbox だけの値、部品の対応、共通の規則からの差分 |

何を作り何を作らないか（製品の設計思想）は [../../DESIGN.md](../../DESIGN.md)、画面の配置は [../ui-architecture.md](../ui-architecture.md)。ここは部品の見た目と操作だけを決める。

## 分け方の規則

- `guidelines/` にはプロジェクトの名前・パス・決定の番号を書かない。リンクは `guidelines/` の中か外部の URL だけにする。`scripts/check-design-portable.mjs` が確かめる（`harness check` の「design guidelines are portable」）。
- silverbox だけの決定は `silverbox.md` に書く。
- `guidelines/` は render-riff の `docs/design/guidelines/` を 2026-12-23 にコピーしたもの。共通の規則を直したら両方に反映する。silverbox で先に足した規則は、`silverbox.md` の「共通の規則へ戻すもの」に挙げる。
- 部品の実装と既定のテーマは npm パッケージ [vernia-ui](https://www.npmjs.com/package/vernia-ui) が持つ。キー操作の一覧は vernia-ui の README を参照する。
