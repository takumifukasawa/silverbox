# store-split: decompose appStore.ts into zustand slices

Source brief: `docs/brief-bank/appstore-decomposition.md` (the slice
mechanism and the reasoning). This spec is the authority where they differ.
Decisions: `docs/decisions/0005-store-split-context.md`.

## 目的

`src/renderer/store/appStore.ts` (9,987 lines on 2026-11-26) becomes a set
of files under `src/renderer/store/` that a reviewer can navigate, with
**no behavior change**. Value is maintainability only.

## 受け入れ条件

Every task, and the whole branch at the end:

1. **Move only.** Code is moved verbatim (same statements, same comments).
   Allowed edits are the ones a move forces: imports/exports, the slice
   function wrapper, `ctx.` prefixes for shared helpers, and type
   annotations on the wrapper. No renames, no logic edits, no "while I'm
   here" cleanups.
2. `AppState` keeps its exact shape (same keys, same types). Missing or
   duplicated keys are a type error by construction.
3. **Every importer is unchanged.** `appStore.ts` stays the entry point and
   re-exports everything other files import from it today
   (`useAppStore`, `seedDefaultLook`, `captureLook`, `rawOpenPresetSlug`,
   types, …). `git diff --stat` touches only `src/renderer/store/**`
   (plus `.harness/checks.sh` / scripts for the checks, and docs).
4. `harness check` green, which includes `npm run typecheck`, the unit
   tests, and the full verify suite (`npm run verify`). No new test is
   needed or allowed: a split that needs one changed behavior.
5. Slice files import only `graphOps.ts`, `storeContext.ts`,
   `storeTypes.ts` and engine/shared modules — **never each other**.
   Cross-slice calls go through `get()`.
6. One slice (or one shared module) per commit, message
   `store: extract <name> (no behavior change)` with the task id.

## 形（決定 0005）

- `storeTypes.ts` — `AppState` and the store's own types, moved verbatim.
- `graphOps.ts` — the module-level helpers and module-level state above
  the `create` call (seedDefaultLook, captureLook, chainScope,
  withRawOpenPreset, the caches and timers, …).
- `storeContext.ts` — `createStoreContext(set, get)`: the body of today's
  `create((set, get) => { … })` up to its `return {`, moved verbatim
  (raiseNotice, revalidateShaders, ensureActiveProject,
  applySyncEntryGraphs, shaderEpoch, quickSessionDir, …), returning them
  as one `ctx` object.
- `slices/<name>Slice.ts` — `createXxxSlice(set, get, ctx)` returning the
  slice's initial state fields and actions, typed
  `Pick<AppState, XxxKeys>`.
- `appStore.ts` — `create<AppState>((set, get) => { const ctx =
  createStoreContext(set, get); return { ...createUiSlice(set, get, ctx),
  … }; })`, the module-level `useAppStore.subscribe` blocks at the end of
  today's file, and the re-exports.

## 範囲外

- Consolidating the six "as a fresh open would" seed sites into one
  (later, separate task — it is a rewrite, not a move).
- Splitting `AppState` into per-slice interfaces.
- Any behavior, naming or comment change.

## 未確定

- None open (task decomposition: `docs/plans/active/store-split.md`).
