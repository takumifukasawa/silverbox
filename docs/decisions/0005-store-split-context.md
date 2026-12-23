# 0005: store-split shares the store's closure helpers through one context object

- 日付: 2026-11-26
- 状態: 採用（ユーザー OK 2026-11-26）

## 背景

The decomposition brief (`docs/brief-bank/appstore-decomposition.md`)
assumes every slice needs only zustand's `(set, get)`. The real store body
is `create<AppState>((set, get) => { … return { … } })`, and its first
~1,080 lines are shared closure helpers and closure state used by many
would-be slices (raiseNotice, revalidateShaders, ensureActiveProject,
applySyncEntryGraphs, shaderEpoch, quickSessionDir, validationSeq, …).

## 採用案

- **Context object.** Move that closure prefix verbatim into
  `storeContext.ts` as `createStoreContext(set, get)`, returning the helpers
  as `ctx`. Each slice is `createXxxSlice(set, get, ctx)`. Closure state
  stays closure state inside the one context.
- **`appStore.ts` stays the entry point** and re-exports what importers use
  today, so no file outside `src/renderer/store/` changes.
- **The full verify suite is a registered check** (`.harness/checks.sh`,
  scoped with `on` to `src/ shared/ scripts/`), so "no behavior change" is
  judged by the machine, not by an agent's report.

## 落選案と落選理由

- **Module-level functions taking `(set, get)`, closure state as module
  variables.** Cleaner long term, but every helper is rewritten instead of
  moved, which breaks the move-only rule and makes review a real diff
  read instead of a mechanical check.
- **Change importers to point at the new files.** Spreads the change
  outside the store for no behavior gain.
- **Judge "no behavior change" by typecheck + unit tests only.** The unit
  tier barely covers the store; only the Electron verify suite exercises it.

## 影響・やり直す条件

- `harness check` after a code change now runs the verify suite (minutes).
- Revisit the context object if it grows into a second god-object; the
  follow-up is to move helpers into the one slice that uses them.
