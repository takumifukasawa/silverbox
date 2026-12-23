# decisions — 決定記録

1 決定 = 1 ファイル。`NNNN-kebab-title.md`。書き換えず、覆す時は新しい決定を足して旧決定に「superseded by NNNN」を書く。

| # | タイトル | 状態 | 日付 |
|---|---|---|---|
| [0001](0001-base-tone-separate-stage.md) | Base tone is its own stage; user tone curve always starts flat | 採用 | 2026-10-06 |
| [0002](0002-neutral-default-base-tone.md) | Fresh RAW opens are neutral; base tones are named display transforms | 採用 | 2026-10-07 |
| [0003](0003-hide-acrlook-source.md) | Hide "Adobe Color (local)" from the profile Source picker (reversible) | 採用 | 2026-10-07 |
| [0004](0004-preset-on-open.md) | Preset applied on RAW open | 採用 | 2026-11-26 |
| [0005](0005-store-split-context.md) | store-split shares closure helpers through one context object | 採用 | 2026-11-26 |
| [0006](0006-vernia-ui.md) | vernia-ui を UI 部品に使い、ガイドラインを render-riff と共通にする | 採用 | 2026-12-23 |
| [0007](0007-export-icc-attach-only.md) | 書き出しの ICC は添付だけにし、画素を変えない | 採用（P3 の色の変化はユーザーの確認待ち） | 2026-12-23 |
| [0008](0008-ai-access-mcp-first.md) | AI からの操作は MCP サーバーから始め、アプリ内のチャットは使ってから決める | 採用（未着手。言語の切り替えの後） | 2026-12-24 |

## テンプレート

```markdown
# NNNN: タイトル

- 日付: YYYY-MM-DD
- 状態: 採用 / 廃止（superseded by NNNN）

## 背景
## 採用案
## 落選案と落選理由
## 影響・やり直す条件
```
