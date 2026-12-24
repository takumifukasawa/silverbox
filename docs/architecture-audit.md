# Architecture audit — risk register (Fable conductor, 2026-07-12)

Not a bug list (the suite is green); a register of DESIGN-level risks and
where they'd bite, ordered by expected cost. Written from two days of
conducting every feature landing; each entry says how to probe it.

## 1. openImageByPath is a god-function under async pressure

It decodes, parses sidecars, seeds defaults (WB, base curve, lens
profile), arms watchers, manages preview overlays, folder context, and
the epoch guard — ~200 lines with three awaits and a dozen `set()`s.
Every new open-time feature (preview, filmstrip, hot-reload baseline,
epoch) patched more state into it. RISK: the next feature added here
misses one of {epoch staleness, preview revocation, lastSidecarText,
folder context, watcher re-arm} and re-introduces a race.
PROBE/REMEDY: extract an OpenSession object (epoch + owned cleanups) so
a stale session's teardown is structural, not per-line `if (stale())`.
Do this BEFORE the next open-path feature, not after.

## 2. The store is becoming the app

appStore.ts is ~2400 lines: engine calls, IPC, UI state, CLI runner,
presets, exports. Zustand tolerates it, reviewers don't. RISK: agents
keep appending (every brief says "follow the existing pattern"), merge
conflicts between parallel features rise, and subtle cross-feature
coupling (e.g. tool exclusivity, overlay auto-clear subscribes) hides at
the file bottom. REMEDY: split by domain into slice files combined at
create() — mechanical, zero behavior change, one focused brief. Do it at
a quiet moment; every open agent branch conflicts with it.

## 3. Test-mode divergence is accumulating

testFlags now gates THREE fresh-open defaults (lens profile, base curve,
CLI forceDefaults). Production default-ON paths run only in
verify-lensprofile / verify-basecurve / verify-cli. RISK: a feature
interacting with the REAL default look (e.g. presets capturing a doc
that includes the base curve) is tested mostly against the suppressed
look. PROBE: one "defaults-on integration" script that opens with ALL
defaults enabled and runs a representative flow (edit, save, reload,
export) — cheap insurance against pairwise default interactions.

## 4. Sidecar semantics vs external writers (the AI loop's edge)

Hot-reload compares raw text (lastSidecarText). An external writer that
round-trips our JSON with different key order/whitespace reads as a
change (reload fires — harmless), but an external write that lands
BETWEEN our save() and its fs-watch echo… is handled; the UNhandled
case: two DIFFERENT external writers interleaving with a dirty session —
the Reload button applies whichever landed last with no diff shown.
REMEDY (later, cheap): show a one-line summary of what changed (node
count / changed params) in the reload notice; full diff UI is overkill.

## 5. Render worker protocol has no versioning

renderProtocol messages grew fields feature-by-feature (overlay, outputId,
dims for anchor space). Main-side and worker-side buildPlan MUST stay in
lockstep (same bundle today, so safe), but a future split build (e.g.
worker from CDN cache, main hot-reloaded in dev) would desync silently.
REMEDY: none needed now; add a protocol version assert if the bundling
story ever changes. Recorded so nobody "optimizes" the bundle apart.

## 6. GPU resource lifetime is counted, not owned

Counted create/destroy wrappers (perf work) found no leaks, but
ownership is by convention (per-pass try/finally). New pass authors can
still leak on early-return paths. PROBE: perf:probe after any new pass
type; REMEDY eventually: RAII-ish helper (withBuffer/withTexture) —
mechanical refactor, good first task for a cheap model.

## 7. Anchor space is correct but non-obvious

Three coordinate spaces now exist (anchor / output / screen) and five
call sites convert. The helpers are centralized (good) but nothing STOPS
a new overlay from reading shape coords raw — it renders correctly at
identity geometry and drifts under crop, exactly the class of bug the
user already caught once. REMEDY: name the raw fields to scream (e.g. a
type-brand `AnchorNorm` on maskNode/spotsNode fields) — type-level, no
runtime change; medium-size refactor, bank for a quiet moment.

## 8. Suite wall-time will creep

44 scripts / ~90-120s today; each feature adds one. The pool hides cost
until the longest script dominates (exportsettings and cli are already
heavy). REMEDY: keep per-script budgets visible (runner prints times —
watch for >30s scripts), split fat scripts rather than raising timeouts,
and keep verify:smoke honest (it should include one NEW-feature script
per era, not only ms1-era).

## Deliberately NOT risks

- JSON sidecars at photo-archive scale (text-first is the product).
- No Windows path handling yet (explicitly deferred).
- cpuEvalPlan divergence — the 1/255 parity checks make drift loud.
- The Develop node's per-node (not per-section) CPU-mirror granularity —
  costs LUT-export precision only, already documented there.

## 2026-12-10 横断レビュー

対象は `refactor/store-split` の `ed55e5f` と作業ツリー。main、preload、shared、renderer の UI・store・engine、検証・配布経路を境界単位でレビューした。以下は修正前に再現した項目とコードから確認できたリスク。実行時の再現が必要なものはその旨を記載した。

| 優先度 | 所見と根拠 | 対応と受け入れ条件 |
|---|---|---|
| P1・修正済み | `src/main/settings.ts` の並行した初回更新で片方が失われ、書き込み失敗時も未保存の設定がキャッシュに出ていた | 初期化を共有し、更新を直列化。最初の並行更新で両方を保持し、書き込み失敗後も最後に保存した値を読み出せることを unit test で確認 |
| P1・修正済み | `appStore.ts` の manifest 保存は単一の debounce をプロジェクト間で共有していた。切り替えが先に来ると前の playlist 編集が保存されず、既に発行した保存と Quick project 移行も競合した。書き込みの失敗も通知されなかった | ディレクトリ別の保存キューと flush（`src/renderer/store/projectSaves.ts`）を設けた。A→B 切り替え、Quick 移行、失敗・再試行を、書き込みの完了を手で遅らせる unit test（`appStore.projectSave.test.ts`）で確認 |
| P1 | `main/index.ts` の IPC はファイル読み込みを任意パスに許し、外部プロセスの起動確認は renderer 側にある。preload は `sandbox: false` で、main window に明示的なナビゲーション制限と popup 拒否が見当たらない。CSP と context isolation は有効 | main が選択済みパスと実行許可を保持し、送信元 frame と入力サイズを検証する。読み込み、CLI、D&D、外部ツールの既存操作を回帰テストで固定し、未承認操作が main で拒否されることを確認する |
| P1 | 2026-12-10 の `npm audit` は 33 package（critical 3、high 15、moderate 15）を報告。Electron 43.1.0 と sharp 0.35.3 は high。critical は Vitest、tinypool、cross-spawn の開発依存経路。Electron は devDependencies にあっても製品ランタイム | まず Electron と sharp を更新候補にし、macOS package と encode/decode を検証する。開発依存の更新は CI と verify runner を通してから取り込む。advisory と実際に到達するコードは個別に照合する |
| P2 | `engine/gpu/renderClient.ts` の worker RPC は pending を reply で解決する。worker の異常終了時に保留を reject する経路が見当たらず、export 等が待ち続ける可能性がある。decode 側は既存 pending を reject するが worker は保持する | worker の終了・`messageerror`・同期送信エラーをテストし、保留から解放して再初期化またはエラー表示に到達させる |
| P2 | `monacoSetup.ts` は WGSL 用の generic worker だけを指定するが、静的な package root import が初期 bundle に入る。生成物は renderer entry 9,465 kB、TS worker 約12 MB、CSS/HTML/JSON worker も出力される | WGSL editor を遅延ロードし、editor API の限定 import を評価する。起動時ロード量、初回 editor 表示、`verify:ms7` を前後で計測。生成サイズは確認済みで、起動への寄与は未計測 |
| P2 | `graphRenderer.ts` は export 時に step ごとの全解像度 texture を作り、最後に CPU readback する。複雑なグラフでピーク VRAM と待ち時間が増える構造 | RAW サイズ・step 数別に export 時間とピーク GPU メモリを測定。生存区間が重ならない texture の再利用は参照画像の一致を条件に検討する |
| P3 | `verify:serial` は `verify:lensprofile`、`verify:basecurve`、`verify:profilefit`、`verify:loupe`、`verify:panels` を含まず、並列 runner と対象がずれている。重複する手書き一覧と Monaco の未使用言語資産が整理候補 | runner の一覧を正本にして serial 実行モードを設け、既存利用者の移行後に旧一覧を削除する。通常依存の削除を判断する前に、動的 import・実行ファイル・packaging を確認する |

進める順は **ランタイム依存・IPC の安全性 → manifest 保存の回帰テストと修正 → 既存 store-split 計画 → GPU worker の寿命管理 → Monaco と export の計測・最適化**。store 分割と保存挙動の変更は別差分にして、切り分け可能にする。

試験の入口は `npm run test:unit`（Node の unit test）、`npm run verify`（Electron/WebGPU/packaging）、`npm run perf:probe`（編集と接続変更の負荷診断）。coverage の割合は未計測。次に追加する回帰ケースは並行 manifest 保存、worker 異常終了、main の IPC 許可、製品既定値での open→編集→保存→再読込→export。

### パフォーマンス実測

2026-12-10、検証で作った既存ビルドを使い、分離した userData とテスト RAW 1枚で `perf-probe.mjs` を実行した。露出スライダー300回の平均はバッチごとに 2.28〜3.56 ms。エッジの切断・再接続60サイクルはバッチ平均 92.90〜108.10 ms。両方で計測中の JS heap は約104 MB、live GPU buffer は1、texture は2で横ばいだった。接続変更の計測値は probe 全体の操作時間。GPU 時間の内訳、起動、全解像度 export は別途計測する。

### 検証時の環境

設定の回帰テスト2件はいずれも修正前に失敗し、修正後は unit test 420件と型検査が通った。隔離環境での Electron verify は fixture の hard link が `EPERM` になったため、許可を得て `harness check --full --jobs 3` を再実行した。runner の個別ログは `test-artifacts/logs/` に出る。
