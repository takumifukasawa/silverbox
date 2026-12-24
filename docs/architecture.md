# architecture — 境界と不変条件

## モジュールの地図

| 境界 | 責務 |
|---|---|
| `src/main/` | Electron の lifecycle と IPC。ファイル・設定・キャッシュの永続化、sharp による書き出し、外部プロセス、ONNX 推論を担当する |
| `src/preload/`、`shared/` | `contextBridge` で `SilverboxApi` を公開する。共有の IPC 型、設定、純粋ロジックを置く |
| `src/renderer/ui/` → `src/renderer/store/` | React から Zustand の編集操作を呼ぶ。store が画像 open、undo、保存、watcher、CLI を調停する |
| `src/renderer/ui/kit/`、`src/renderer/styles/` | UI 部品（vernia-ui の薄いラッパーと `ParamRow`）、テーマ（`kit/theme.ts`）、キーの持ち主の判定（`kit/keys.ts`）、ダイアログが開いている間のキー（`kit/modal.ts`）。CSS は画面の領域ごとのファイルで、`styles/index.css` の import 順がカスケードの順 |
| `src/renderer/i18n/`、`shared/language.ts` | 画面の文字の辞書（区画ごとに英語と日本語）と、表示中の言語。設定 `language` の値は store が渡す。store からも使うので、store を import しない。main が出す窓の文字は `src/main/texts.ts` |
| `src/renderer/engine/` | RAW/JPEG デコード、色変換、グラフの実行計画、WebGPU 描画。decode worker と render worker を使い分ける |
| `scripts/`、`bin/` | 開発用検証と CLI 入口。CLI は Electron の非表示ウィンドウから同じ renderer を使う |

画像の open は main での読み込み、preload の IPC、decode worker、store のグラフ構築、render worker の順に進む。ファイル形式の契約は [sidecar-spec.md](sidecar-spec.md) を参照。

## 不変条件と強制手段

| 不変条件 | 強制手段 |
|---|---|
| preload・main・renderer で IPC 契約を共有する | TypeScript 型検査。実行時の送信元検証と payload 制限は個別実装 |
| 新しい画像 open が古い open に優先する | `OpenSession` と unit test。GPU・ファイル書き込みへのキャンセル保証は個別実装 |
| アプリ設定の更新は順に永続化し、成功した値をキャッシュする | main の設定更新キューと `settings.test.ts` |
| sidecar と project manifest の置換は同一ファイルシステムで atomic rename する | 各 main handler |
| 1 つの look、1 つの manifest への書き込みは頼んだ順に 1 つずつ行い、最後の内容が残る | `store/lookSaves.ts`、`store/projectSaves.ts` と unit test。store の外から `writeSidecar` / `writeProjectManifest` を呼ばない |
| ウィンドウは、書き出し中のファイルと未保存の編集を保存してから閉じる。renderer が答えないときは 5 秒で閉じる。保存するものが無いときは最初の close を取り消さない（取り消すと OS のシャットダウンやログアウトも取り消されうる） | `main/closeGate.ts` と unit test、`verify:project` の 11。保存するものの有無は store の `reportUnsavedWork` だけが main に知らせるので、保存待ちの種類を増やしたら `closeWouldSave` に足す。文書や設定を書く IPC は `handleWrite` で登録する（閉じる前に完了を待つ対象になる） |
| kit の外で生の `<button>` / `<input>` / `<select>` と vernia-ui の import を使わず、`tokens.css` と `kit/theme.ts` の外に色を書かない | `scripts/check-ui-kit.mjs`（fast 検査）。意図した例外だけを `EXCEPTIONS` に理由付きで書く |
| 画面のコードに訳を通さない日本語を書かない。英語と日本語の辞書は同じ形にする | `scripts/check-i18n.mjs`（fast 検査）と TypeScript の型検査。画面に出る結果は `verify:i18n` |
| store 分割後の slice 同士に直接依存を作らない | 作業ブランチの `scripts/check-store-slices.sh`。分割計画は [store-split](plans/active/store-split.md) |

設計リスクと対応順は [architecture-audit.md](architecture-audit.md) を参照。
