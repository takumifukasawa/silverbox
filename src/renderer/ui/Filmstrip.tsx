import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/appStore';
import type { FolderImageEntry } from '../../../shared/ipc';
import { getThumbnail, getDevelopAwareThumbnail, revokeAllThumbnails } from '../engine/thumbnail/thumbnailCache';
import {
  buildPlan,
  describeExportOverridesRaw,
  DEVELOP_KIND,
  MAX_RATING,
  parseGraphDoc,
  stripNoCpuMirrorSteps,
  type RenderPlan,
} from '../engine/graph/graphDoc';
import { stripSpatialDevelopParams } from '../engine/graph/developNode';
import { keepInWindow } from './keepInWindow';
import { Button, Select } from './kit';

/**
 * Develop-aware thumbnail plan builder (docs/brief-bank/
 * develop-aware-thumbnails-impl.md, semantic 2 — "build the RenderPlan from
 * the photo's look file the same way the CLI/thumbnail-less paths do"):
 * reads + parses `lookPath` and buildPlan's it exactly like every other
 * CPU-mirror caller (CanvasView.tsx's cpuReferenceMean). Never throws — an
 * unreadable file, a parse failure, or any other surprise all resolve to
 * null, which FilmstripCell treats as "no develop-aware plan, show the
 * plain preview" (same posture as thumbnailCache.ts's own getThumbnail).
 * `cameraModel` rides along from the look's own wrapper metadata (`source.
 * cameraModel`, written at seed/save time) when present — a closed photo
 * has no decoded PreparedImage to read it from otherwise, so this is the
 * one piece of real per-camera calibration this approximate pass gets for
 * free; everything else (white balance model, in particular) falls back to
 * buildPlan's own DEFAULT_WB_MODEL, part of the honesty cost documented in
 * thumbnailCache.ts's own doc comment. `allowExternal: false` degrades an
 * external-tool step to identity (skip it, keep evaluating the rest of the
 * chain) rather than letting it become an unmirrorable step that aborts the
 * whole CPU pass — buildPlan never actually RUNS the external command
 * either way (that's graphRenderer.ts's job at real render time), so this
 * is purely about which steps the CPU mirror below can walk through.
 *
 * BUG FIX (2026-07-21, brief's own "ROOT CAUSE" — see the brief's top
 * block): this used to buildPlan the look's FULL chain and hand it straight
 * to cpuEvalPlan, which THROWS on the first no-CPU-mirror step — and a real
 * RAW's default look ALWAYS seeds Detail (sharpening amount 40,
 * appStore.seedDefaultLook), a spatial step, so getDevelopAwareThumbnail's
 * catch fell back to the plain preview for EVERY real-RAW cell, discarding
 * the exposure/contrast/WB/curve/HSL/grading edits that ARE mirrorable.
 * Two-part fix, in compile order:
 *  1. `stripSpatialDevelopParams` zeroes Detail (NR + sharpen) and the
 *     spatial Effects ops (clarity/texture) on every Develop node BEFORE
 *     buildPlan runs — compileDevelop's `cpu` is an ALL-OR-NOTHING property
 *     of the WHOLE Develop node (one 'passes' step bundles tone/curve/HSL/
 *     BW/grading/etc. together with Detail), so leaving Detail active would
 *     null out the CPU mirror for the mirrorable sections too, not just
 *     Detail's own contribution — see that function's own doc comment.
 *  2. `stripNoCpuMirrorSteps` then bypasses any REMAINING no-CPU-mirror
 *     step from a DIFFERENT node (spots with spots present, a custom WGSL
 *     node, external, denoise, an image-composite node) rather than
 *     aborting the whole plan — it reuses cpuEvalPlan's own "no CPU mirror"
 *     criterion (graphDoc.ts's stepHasCpuMirror), never a separately-
 *     maintained list, so it can never drift from what actually throws.
 * A look whose ONLY edits are spatial ends up with `steps.length === 0`
 * after both steps — getDevelopAwareThumbnail's existing identity-plan
 * check already treats that as "nothing to show, fall back to the plain
 * preview", which is correct: there IS no color/tone edit to show.
 */
async function buildDevelopPlanForLook(lookPath: string): Promise<RenderPlan | null> {
  let text: string | null;
  try {
    text = await window.silverbox.readSidecar(lookPath);
  } catch {
    return null;
  }
  if (text === null) return null;
  try {
    const parsed = parseGraphDoc(text);
    for (const node of parsed.graph.nodes) {
      if (node.kind === DEVELOP_KIND && node.develop) {
        node.develop = stripSpatialDevelopParams(node.develop);
      }
    }
    const plan = buildPlan(parsed.graph, { cameraModel: parsed.source?.cameraModel ?? null, allowExternal: false });
    return stripNoCpuMirrorSteps(plan);
  } catch {
    return null;
  }
}

/**
 * Missing-photo placeholder cell (project-storage migration §"Missing
 * photos", stage 3): the playlist row's path no longer resolves. Two
 * affordances, per the brief — "Relink…" (native file dialog, verifying a
 * `fingerprint` if the look has one — appStore.ts's relinkPhoto handles the
 * match/mismatch/no-fingerprint cases) and "Scan folder…" (pick a folder,
 * main fingerprints candidates in it and relinks on the first match —
 * scanFolderForRelink). A plain `<div>`, not a `<button>` (it holds real
 * buttons of its own — nesting interactive controls inside a `<button>`
 * is invalid HTML and would make the inner ones unreachable).
 */
function MissingFilmstripCell({ entry, playlistIndex }: { entry: FolderImageEntry; playlistIndex: number }) {
  const relinkPhoto = useAppStore((s) => s.relinkPhoto);
  const scanFolderForRelink = useAppStore((s) => s.scanFolderForRelink);
  const removeFromProject = useAppStore((s) => s.removeFromProject);

  return (
    <div
      className="filmstrip-cell filmstrip-cell--missing"
      data-testid="filmstrip-cell"
      data-path={entry.path}
      title={`${entry.name} — file not found`}
    >
      <span className="filmstrip-missing-badge" data-testid="filmstrip-missing-badge">
        ?
      </span>
      <div className="filmstrip-relink-actions">
        <Button
          data-testid="filmstrip-relink-button"
          tip="Locate this photo's new location"
          onClick={() => {
            void (async () => {
              const result = await window.silverbox.openImageDialog();
              if (!result.canceled) await relinkPhoto(playlistIndex, result.path);
            })();
          }}
        >
          Relink…
        </Button>
        <Button
          data-testid="filmstrip-scan-folder-button"
          tip="Scan a folder for this photo (matched by content, not just filename)"
          onClick={() => {
            void (async () => {
              const result = await window.silverbox.openFolderDialog();
              if (!result.canceled) await scanFolderForRelink(playlistIndex, result.path);
            })();
          }}
        >
          Scan folder…
        </Button>
        <Button
          data-testid="filmstrip-remove-button"
          tip="Remove this row from the project's playlist (never deletes the photo file; a look file, if any, stays on disk)"
          onClick={() => void removeFromProject([entry.path])}
        >
          Remove from project
        </Button>
      </div>
    </div>
  );
}

/**
 * One cell: a thumbnail button that opens its image on click. The thumbnail
 * itself loads lazily — an IntersectionObserver (rooted at the scrolling
 * strip, `.filmstrip`) fires getThumbnail() the first time the cell actually
 * scrolls into view, not on mount, so opening a 400-image folder doesn't
 * decode 400 previews eagerly (thumbnailCache.ts's own concurrency queue
 * caps how many run at once regardless). A `missing` entry renders as
 * MissingFilmstripCell instead (its own relink affordances) — see that
 * component's doc comment.
 *
 * Multi-select (docs/brief-bank/multi-select-sync.md): plain click keeps
 * today's unchanged behavior (open + collapse the selection); ⌘-click
 * toggles this cell's SECONDARY membership without opening it; ⇧-click
 * extends a range from the last plain-clicked cell to this one, over
 * `visibleOrder` (the strip's own currently-visible path list, so a range
 * never reaches through a cell hidden by the ★n+/pick-reject filters).
 */
function FilmstripCell({
  entry,
  current,
  secondary,
  playlistIndex,
  visibleOrder,
}: {
  entry: FolderImageEntry;
  current: boolean;
  secondary: boolean;
  playlistIndex: number;
  visibleOrder: string[];
}) {
  const cellRef = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  // Develop-aware thumbnail (docs/brief-bank/develop-aware-thumbnails-impl.md):
  // null keeps the cell on the plain preview `url` above (the default-look
  // common case — zero CPU work, semantic 5); non-null overlays the develop
  // pass's own blob: URL. `lookVersion` is the per-path counter appStore.ts
  // bumps every time THIS session writes `entry.path`'s look file (semantic
  // 3 — publish fan-out, apply-preset-to-selection, repair-sheet apply,
  // link/revert/unlink, single-photo autosave); subscribing to it is what
  // makes the OTHER (closed) cells repaint themselves.
  const [developUrl, setDevelopUrl] = useState<string | null>(null);
  const lookVersion = useAppStore((s) => s.lookVersions[entry.path] ?? 0);
  const lookPathForPhoto = useAppStore((s) => s.lookPathForPhoto);
  // Fixed-position popup, anchored to the CLICK point (not to the cell via
  // `position:absolute`) — `.filmstrip`'s own `overflow-y: hidden` (needed so
  // the horizontally-scrolling strip doesn't grow the canvas column taller)
  // would otherwise clip an absolutely-positioned popup regardless of which
  // direction it opened, since clipping applies to the ancestor's bounding
  // box on every side, not just the one the popup happened to overflow past.
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  // Virtual-copy count badge popover (docs/brief-bank/virtual-copy.md) — same
  // fixed-position-anchored-to-the-pointer pattern as `menuPos` above, kept
  // as its own state since the two can't both be open (Remove's context menu
  // is right-click only; this is hover/click on the badge itself).
  const [outputPopoverPos, setOutputPopoverPos] = useState<{ x: number; y: number } | null>(null);
  const openImageByPath = useAppStore((s) => s.openImageByPath);
  const toggleFilmstripSelection = useAppStore((s) => s.toggleFilmstripSelection);
  const rangeSelectFilmstrip = useAppStore((s) => s.rangeSelectFilmstrip);
  const setFilmstripSelection = useAppStore((s) => s.setFilmstripSelection);
  const setFilmstripSelectionAnchor = useAppStore((s) => s.setFilmstripSelectionAnchor);
  const removeFromProject = useAppStore((s) => s.removeFromProject);
  const imagePath = useAppStore((s) => s.imagePath);
  const filmstripSelection = useAppStore((s) => s.filmstripSelection);

  useEffect(() => {
    const el = cellRef.current;
    if (!el || entry.missing) return; // nothing to decode for a photo that doesn't resolve — see MissingFilmstripCell
    let cancelled = false;
    const observer = new IntersectionObserver(
      (observed) => {
        if (!observed.some((o) => o.isIntersecting)) return;
        observer.disconnect();
        void getThumbnail(entry.path).then((loaded) => {
          if (!cancelled) setUrl(loaded);
        });
      },
      { root: el.closest('.filmstrip'), rootMargin: '200px' }
    );
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [entry.path, entry.missing]);

  // Develop-aware recompute (semantic 3's "initial load + every look-file
  // write" trigger): waits for the plain preview `url` above to exist first
  // (the lazy IntersectionObserver load, unchanged) — a cell that hasn't
  // scrolled into view yet simply has nothing cached to develop over, and
  // this effect re-runs once `url` lands, same as any other dependency
  // change. Re-runs on every `lookVersion` bump regardless of visibility,
  // reusing the ALREADY-cached preview pixels (thumbnailCache.ts) — NEVER a
  // RAW decode.
  //
  // Deliberately does NOT gate on `entry.hasLook`: `folderEntries` (which
  // `entry` comes from) is a point-in-time snapshot, refreshed only by an
  // explicit `refreshPlaylistStatus()` call — every batch write point this
  // feature hooks (publish/apply-preset/repair-sheet/link) already calls it
  // right where it bumps `lookVersion`, so `entry.hasLook` is fresh by the
  // time THEIR bump lands. The one write point that does NOT —
  // writeGraphSaveSnapshot (single-photo save/autosave, covering the
  // CURRENTLY OPEN photo's own cell) — leaves `entry.hasLook` stale at
  // whatever it was when the folder was last (re)opened, same known gap
  // verify-filmstrip.mjs's own "edited dot" check documents for that badge.
  // Gating on it here would silently break the open photo's own cell on its
  // very first save. `buildDevelopPlanForLook`'s null-safety (a missing look
  // file just resolves to null) already gives every OTHER cell the same
  // "cheap, no-op for an untouched photo" cost this pre-filter would have —
  // one readSidecar IPC round trip the first time `url` loads, never
  // repeated for a path whose `lookVersion` never bumps.
  useEffect(() => {
    if (!url) {
      setDevelopUrl(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const lookPath = lookPathForPhoto(entry.path);
      if (!lookPath) {
        if (!cancelled) setDevelopUrl(null);
        return;
      }
      const plan = await buildDevelopPlanForLook(lookPath);
      const developed = plan ? await getDevelopAwareThumbnail(entry.path, plan) : null;
      if (!cancelled) setDevelopUrl(developed);
    })();
    return () => {
      cancelled = true;
    };
  }, [url, entry.path, lookVersion, lookPathForPhoto]);

  if (entry.missing) return <MissingFilmstripCell entry={entry} playlistIndex={playlistIndex} />;

  // "Remove from project" context menu (item C): right-clicking a cell that's
  // PART of the current selection (primary or secondary) removes the WHOLE
  // selection, same "act on the whole selection" convention the rating/flag
  // keys already follow (App.tsx) — right-clicking an unselected cell removes
  // just that one photo.
  const removalPaths = current || secondary ? [...(imagePath ? [imagePath] : []), ...filmstripSelection] : [entry.path];

  return (
    <div className="filmstrip-cell-container">
      {/* The thumbnail is itself the button: an EXCEPTIONS entry of scripts/check-ui-kit.mjs, matched on this line. */}
      <button ref={cellRef}
        type="button"
        className={`filmstrip-cell${current ? ' filmstrip-cell--current' : ''}${secondary ? ' filmstrip-cell--secondary-selected' : ''}`}
        data-testid="filmstrip-cell"
        data-path={entry.path}
        data-selected={current || secondary ? 'true' : undefined}
        title={entry.name}
        onClick={(ev) => {
          if (ev.metaKey || ev.ctrlKey) {
            toggleFilmstripSelection(entry.path);
            return;
          }
          if (ev.shiftKey) {
            rangeSelectFilmstrip(entry.path, visibleOrder);
            return;
          }
          // Plain click (unchanged behavior): open it, collapse any
          // multi-select back to single, and move the ⇧-click range anchor
          // here (LR muscle memory).
          setFilmstripSelection([]);
          setFilmstripSelectionAnchor(entry.path);
          void openImageByPath(entry.path, { keepFolderContext: true });
        }}
        onContextMenu={(ev) => {
          ev.preventDefault();
          setMenuPos({ x: ev.clientX, y: ev.clientY });
        }}
      >
      {url && (
        // Rejected cells dim the THUMBNAIL only (reject-flag pack,
        // docs/brief-bank/reject-flag.md — "≈45% opacity on the thumbnail,
        // not the border"): the cell's own hover/current border rings stay
        // at full opacity, so a rejected cell is still legible as a real
        // clickable cell, just visually de-emphasized.
        <img
          src={developUrl ?? url}
          alt=""
          className={`filmstrip-thumb${entry.flag === 'reject' ? ' filmstrip-thumb--rejected' : ''}`}
          data-testid="filmstrip-thumb"
        />
      )}
      {entry.hasLook && (
        <span className="filmstrip-edited-dot" data-testid="filmstrip-edited-dot" title="Has a saved look" />
      )}
      {entry.outputCount > 1 && (
        // Virtual-copy count badge (docs/brief-bank/virtual-copy.md) — the
        // ONLY badge in the top-left corner (edited-dot is top-right, rating
        // is bottom-left, flag is bottom-right — see those badges' own
        // comments). Informational only: hover/click shows a popover listing
        // each output's name + export-override badge (reuses
        // describeExportOverridesRaw); no open-a-specific-output action here
        // (opening a photo always opens the whole doc — picking which output
        // previews/exports happens via the existing OutputSelector once
        // it's open, unchanged). A nested interactive span (not a <button>,
        // which can't nest inside this cell's own <button>) — stopPropagation
        // keeps a badge click/hover from also opening the photo.
        <span
          className="filmstrip-output-badge"
          data-testid="filmstrip-output-badge"
          title={`${entry.outputCount} outputs (virtual copies) — hover/click for names`}
          onMouseEnter={(ev) => setOutputPopoverPos({ x: ev.clientX, y: ev.clientY })}
          onMouseLeave={() => setOutputPopoverPos(null)}
          onClick={(ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            setOutputPopoverPos((p) => (p ? null : { x: ev.clientX, y: ev.clientY }));
          }}
        >
          {entry.outputCount}
        </span>
      )}
      {entry.rating > 0 && (
        // Tiny rating indicator (ratings pack) — read cheaply off the
        // sidecar wrapper by main's listImages handler (see shared/ipc.ts's
        // FolderImageEntry.rating doc comment), not re-parsed here.
        <span
          className="filmstrip-rating"
          data-testid="filmstrip-rating"
          data-rating={entry.rating}
          title={`${entry.rating} star${entry.rating === 1 ? '' : 's'}`}
        >
          {'★'.repeat(entry.rating)}
        </span>
      )}
      {entry.flag && (
        // Pick/reject glyph (reject-flag pack) — same "read cheaply off the
        // wrapper, don't re-parse here" pattern as the rating span above.
        // Bottom-right so it never collides with the edited-dot (top-right)
        // or the rating stars (bottom-left). Coloring is the shared
        // .flag-glyph--pick/--reject rule (styles/base.css) also used by the
        // toolbar's own flag button (UX pack item 3) — one rule, not a copy.
        <span
          className={`filmstrip-flag flag-glyph--${entry.flag}`}
          data-testid="filmstrip-flag"
          data-flag={entry.flag}
          title={entry.flag === 'pick' ? 'Pick' : 'Reject'}
        >
          {entry.flag === 'pick' ? '⚑' : '⨯'}
        </span>
      )}
      </button>
      {menuPos && (
        <>
          <div className="filmstrip-popup-backdrop" onClick={() => setMenuPos(null)} />
          <div
            ref={keepInWindow}
            className="filmstrip-popup filmstrip-cell-menu"
            data-testid="filmstrip-cell-menu"
            style={{ position: 'fixed', left: menuPos.x, top: menuPos.y, transform: 'translateY(-100%)' }}
          >
            <Button
              variant="ghost"
              data-testid="filmstrip-remove-button"
              tip="Never deletes/moves the photo file — a look file, if any, stays on disk (recoverable by re-dropping the photo)"
              onClick={() => {
                setMenuPos(null);
                void removeFromProject(removalPaths);
              }}
            >
              Remove from project{removalPaths.length > 1 ? ` (${removalPaths.length})` : ''}
            </Button>
          </div>
        </>
      )}
      {outputPopoverPos && entry.outputs && (
        <div
          ref={keepInWindow}
          className="filmstrip-popup"
          data-testid="filmstrip-output-popover"
          style={{ position: 'fixed', left: outputPopoverPos.x, top: outputPopoverPos.y, transform: 'translateY(-100%)' }}
          onMouseLeave={() => setOutputPopoverPos(null)}
        >
          {entry.outputs.map((o, i) => {
            const badge = describeExportOverridesRaw(o);
            return (
              <div key={i} className="filmstrip-output-popover-row" data-testid="filmstrip-output-popover-row">
                <span className="filmstrip-output-popover-name">{o.name}</span>
                {badge && (
                  <span className="filmstrip-output-popover-badge" data-testid="filmstrip-output-popover-badge">
                    {badge}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * "★n+" view-only filter (ratings pack): narrows the visible cells to
 * `rating >= minRating`, purely client-side over the already-fetched
 * `folderEntries` — never persisted, never touches the filesystem again
 * (same "browse a folder, not a catalog" spirit as the strip itself). Lives
 * as local component state in Filmstrip below, reset to "All" on every
 * folder switch (the strip itself remounts per folder — see this file's own
 * doc comment on `key={dir}`).
 */
function RatingFilter({ value, onChange }: { value: number; onChange: (rating: number) => void }) {
  return (
    <label className="filmstrip-rating-filter" title="Show only images rated at least this high (view only — not saved)">
      <Select
        data-testid="filmstrip-rating-filter"
        aria-label="Rating filter"
        value={value}
        onChange={(ev) => onChange(Number(ev.target.value))}
      >
        <option value={0}>All ratings</option>
        {Array.from({ length: MAX_RATING }, (_, i) => i + 1).map((n) => (
          <option key={n} value={n}>
            {'★'.repeat(n)}+
          </option>
        ))}
      </Select>
    </label>
  );
}

/** Session-only flag filter values (reject-flag pack) — the second segment alongside the ★n+ filter, composed with it by AND. */
type FlagFilterValue = 'all' | 'hideRejected' | 'picksOnly';

/**
 * Pick/reject view-only filter (reject-flag pack, docs/brief-bank/reject-
 * flag.md): "All" / "Hide rejected" / "Picks only" — same purely client-side,
 * never-persisted, `key={dir}`-resets-it-to-"All" shape as RatingFilter
 * above (this is deliberately a SEPARATE control, not folded into the same
 * `<select>`, since the two filters compose by AND rather than being
 * mutually exclusive options of one axis).
 */
function FlagFilter({ value, onChange }: { value: FlagFilterValue; onChange: (value: FlagFilterValue) => void }) {
  return (
    <label className="filmstrip-flag-filter" title="Show only picked/non-rejected images (view only — not saved)">
      <Select
        data-testid="filmstrip-flag-filter"
        aria-label="Flag filter"
        value={value}
        onChange={(ev) => onChange(ev.target.value as FlagFilterValue)}
      >
        <option value="all">All flags</option>
        <option value="hideRejected">Hide rejected</option>
        <option value="picksOnly">Picks only</option>
      </Select>
    </label>
  );
}

/**
 * Folder filmstrip (ROADMAP "nice to have" — browse a folder, NOT a
 * catalog): a horizontal, lazily-thumbnailed strip below the canvas,
 * rendered whenever a PROJECT is active (appStore.ts's folderDir — UX pack
 * round 2, item B: ANY photo open activates one, including a standalone
 * single-file open, which shows a 1-cell strip that grows). Post-project-
 * storage-migration (stage 1), the cells are the
 * active PROJECT's whole playlist (appStore.ts's folderEntries, rebuilt from
 * `project.photos` — see buildPlaylistEntries), not one folder's raw
 * listing — a playlist doesn't own photos, they can come from anywhere (see
 * FolderImageEntry's own doc comment). `key={dir}` at the mount site forces
 * a full remount on every folder/project switch, which is what actually
 * drives the thumbnail-cache cleanup: this component's unmount effect below
 * runs for the OLD folder before the new one's instance mounts fresh (see
 * App.tsx).
 */
export function Filmstrip() {
  const folderEntries = useAppStore((s) => s.folderEntries);
  const imagePath = useAppStore((s) => s.imagePath);
  // Multi-select (docs/brief-bank/multi-select-sync.md): SECONDARY paths
  // only — the primary is `imagePath` itself (see this field's own doc
  // comment in appStore.ts).
  const filmstripSelection = useAppStore((s) => s.filmstripSelection);
  // ★n+ filter (ratings pack): strip-local view state, reset to "All" every
  // time this component remounts (a fresh folder — see the doc comment
  // above on `key={dir}`), never persisted.
  const [minRating, setMinRating] = useState(0);
  // Pick/reject filter (reject-flag pack): same reset-on-remount, session-
  // only state, composed with the ★n+ filter above by AND (a photo must
  // satisfy BOTH to stay visible).
  const [flagFilter, setFlagFilter] = useState<FlagFilterValue>('all');

  // Folder-switch cleanup: this instance is remounted (key={dir} at the
  // mount site — see App.tsx) whenever the folder changes, so this cleanup
  // runs for the OUTGOING folder's cached blob: URLs right as the new
  // instance takes over — never leaked, never revoked while still in use.
  useEffect(() => () => revokeAllThumbnails(), []);

  // Indexed BEFORE the rating filter: folderEntries is 1:1 with the active
  // project's `photos` array in order (buildPlaylistEntries, appStore.ts),
  // so an entry's position here IS its playlist index — relinkPhoto/
  // scanFolderForRelink (Missing photos, stage 3) need that index, and the
  // ★n+ filter below must not renumber it.
  const indexedEntries = useMemo(() => folderEntries.map((entry, playlistIndex) => ({ entry, playlistIndex })), [folderEntries]);
  const visibleEntries = useMemo(
    () =>
      indexedEntries.filter(({ entry }) => {
        if (minRating > 0 && entry.rating < minRating) return false;
        if (flagFilter === 'hideRejected' && entry.flag === 'reject') return false;
        if (flagFilter === 'picksOnly' && entry.flag !== 'pick') return false;
        return true;
      }),
    [indexedEntries, minRating, flagFilter]
  );

  // ⇧-click's range order — the currently VISIBLE path list, so a range
  // never silently reaches through a cell hidden by either filter above.
  const visibleOrder = useMemo(() => visibleEntries.map(({ entry }) => entry.path), [visibleEntries]);
  const secondarySelected = useMemo(() => new Set(filmstripSelection), [filmstripSelection]);
  // "N selected" (multi-select-sync.md's toolbar badge): the primary
  // (imagePath) counts once, plus every secondary — filmstripSelection never
  // contains imagePath itself (see appStore.ts's own invariant), so no dedup
  // is needed here.
  const totalSelectedCount = (imagePath ? 1 : 0) + filmstripSelection.length;

  return (
    <div className="filmstrip-wrap" data-testid="filmstrip-wrap">
      <div className="filmstrip-toolbar">
        {totalSelectedCount >= 2 && (
          <span className="filmstrip-selection-count" data-testid="filmstrip-selection-count">
            {totalSelectedCount} selected
          </span>
        )}
        <RatingFilter value={minRating} onChange={setMinRating} />
        <FlagFilter value={flagFilter} onChange={setFlagFilter} />
      </div>
      <div className="filmstrip" data-testid="filmstrip">
        {visibleEntries.map(({ entry, playlistIndex }) => (
          <FilmstripCell
            key={entry.path}
            entry={entry}
            current={entry.path === imagePath}
            secondary={secondarySelected.has(entry.path)}
            playlistIndex={playlistIndex}
            visibleOrder={visibleOrder}
          />
        ))}
      </div>
    </div>
  );
}
