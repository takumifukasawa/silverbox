/**
 * LUT import node — main-thread load orchestration (mirrors
 * imageNodeSource.ts's shape almost exactly: render-isolation, DESIGN.md
 * §10, puts the render worker off-limits for file IO, so a referenced .cube
 * is read + parsed HERE and the resulting table travels to the render
 * worker exactly like an image-node decode does).
 *
 * Lazy + cached, same "simplest correct" call as the Image node:
 * `syncLutSources` is meant to be invoked from CanvasView's render effect
 * (every time the doc or the main image changes); a path already settled
 * (successfully OR unsuccessfully) is never re-attempted until
 * `clearLutSourceCache` runs — CanvasView calls that on every main-image
 * switch, same reasoning as the Image node: a doc opened against a
 * DIFFERENT photo must never see a stale relative-path→wrong-file mapping
 * survive from the previous one (LUT paths are sidecar-relative too — see
 * imageNode.ts's resolveImagePath, reused verbatim here).
 *
 * Unlike the Image node, a settled result here is the PARSED TABLE, not
 * decoded pixels — it travels to the worker via renderClient.ts's
 * setLutTable, which threads it into buildPlan's ctx.lutTables (so the CPU
 * mirror closure can be built worker-side, buildPlan's own job — see
 * graphDoc.ts) AND (3D tables only) into GraphRenderer's per-path strip-
 * texture cache (see graphRenderer.ts's setLutTexture).
 */
import { parseCubeLut, type CubeLut } from '../color/lutCube';
import { LUT_KIND } from './lutNode';
import { resolveImagePath } from './imageNode';
import type { GraphDoc } from './graphDoc';

/** Bumped once per REAL parse attempt (cache miss) — verify-lut.mjs's cache check reads this via window.__debug.lutSourceDecodeCount(). */
let decodeCount = 0;
export function lutSourceDecodeCount(): number {
  return decodeCount;
}

type PathStatus = 'ok' | 'bad';
/** Settled outcome per RAW path (as-authored `lut.path`) — present once a load attempt has finished, either way. */
const pathStatus = new Map<string, PathStatus>();
/** Loads currently in flight, by path — prevents a second concurrent attempt for the same path, and is what loadLutSources awaits. */
const inFlight = new Map<string, Promise<void>>();
/**
 * MAIN-THREAD copy of every parsed table, keyed by raw path — the render
 * worker gets its own copy via renderClient.ts's setLutTable (see
 * renderProtocol.ts's 'lutTable' doc comment), but a handful of call sites
 * build a RenderPlan on the main thread directly (CanvasView.tsx's
 * cpuReferenceMean — the verify harness's GPU/CPU parity check depends on
 * it) and need the SAME table without reaching into the worker's isolated
 * memory. Populated in lockstep with `pathStatus`; cleared alongside it.
 */
const tableCache = new Map<string, CubeLut | null>();

/** Reset all load state — called on every main-image switch (see this file's doc comment). */
export function clearLutSourceCache(): void {
  pathStatus.clear();
  inFlight.clear();
  tableCache.clear();
}

/** Main-thread snapshot of every parsed table loaded so far — see `tableCache`'s doc comment. Threaded into CompileContext.lutTables by any MAIN-THREAD buildPlan caller (CanvasView.tsx's cpuReferenceMean). */
export function lutTableCache(): ReadonlyMap<string, CubeLut | null> {
  return tableCache;
}

export interface LutSourceClient {
  setLutTable(path: string, table: CubeLut | null): void;
}

async function loadAndPost(
  rawPath: string,
  sidecarDir: string | null,
  client: LutSourceClient,
  stale: () => boolean,
  onSettled: () => void
): Promise<void> {
  try {
    const resolved = resolveImagePath(rawPath, sidecarDir);
    const bytes = await window.silverbox.readFile(resolved);
    if (stale()) return;
    const text = new TextDecoder('utf-8').decode(bytes);
    const table = parseCubeLut(text);
    decodeCount++;
    if (stale()) return;
    pathStatus.set(rawPath, table ? 'ok' : 'bad');
    tableCache.set(rawPath, table);
    client.setLutTable(rawPath, table);
    onSettled();
  } catch {
    // Missing/unreadable file: settle as 'bad' and still notify the caller —
    // same "the render effect must re-run at least once more to flip the
    // missing-badge state" contract as imageNodeSource.ts's decodeAndPost.
    if (!stale()) {
      pathStatus.set(rawPath, 'bad');
      tableCache.set(rawPath, null);
      client.setLutTable(rawPath, null);
      onSettled();
    }
  }
}

/** Start one path's load and register it as in flight until it settles (a load from before a cache clear never unregisters a newer one). */
function startLoad(rawPath: string, sidecarDir: string | null, client: LutSourceClient, stale: () => boolean, onSettled: () => void): void {
  const load: Promise<void> = loadAndPost(rawPath, sidecarDir, client, stale, onSettled).finally(() => {
    if (inFlight.get(rawPath) === load) inFlight.delete(rawPath);
  });
  inFlight.set(rawPath, load);
}

/** Every distinct non-empty `lut.path` in `doc`. */
function lutPathsOf(doc: GraphDoc): string[] {
  const paths = new Set<string>();
  for (const node of doc.nodes) {
    if (node.kind === LUT_KIND && node.lut?.path) paths.add(node.lut.path);
  }
  return [...paths];
}

/**
 * Scan `doc` for 'lut' nodes with a non-empty path; kick off a load for each
 * distinct raw path not yet settled/in flight, and report each such node's
 * current missing-state via `onMissing(nodeId, missing)` — same contract as
 * imageNodeSource.ts's syncImageNodeSources (called every render-effect
 * pass; `missing` only flips true once a load has actually FAILED or
 * produced an unparsable file, never while merely loading). `onSettled`
 * fires ONCE per load that actually finishes — the caller's signal to
 * re-run its own effect and post a fresh render. No-op when `client` is
 * null.
 */
export function syncLutSources(
  doc: GraphDoc,
  sidecarDir: string | null,
  client: LutSourceClient | null,
  stale: () => boolean,
  onMissing: (nodeId: string, missing: boolean) => void,
  onSettled: () => void
): void {
  if (!client) return;
  const seen = new Set<string>();
  for (const node of doc.nodes) {
    if (node.kind !== LUT_KIND) continue;
    const path = node.lut?.path ?? '';
    if (!path) {
      onMissing(node.id, false); // no file chosen yet — identity, but not a "missing file" badge
      continue;
    }
    if (!seen.has(path)) {
      seen.add(path);
      if (!pathStatus.has(path) && !inFlight.has(path)) startLoad(path, sidecarDir, client, stale, onSettled);
    }
    onMissing(node.id, pathStatus.get(path) === 'bad');
  }
}

/**
 * The awaitable form of syncLutSources, for a one-shot render (batch export,
 * CLI) that must not run before its tables are in the render worker: start
 * any of `doc`'s loads not yet settled or in flight (sharing the cache and
 * the in-flight loads with the preview's syncLutSources, so nothing loads
 * twice), wait until every one has settled, and resolve to the paths that
 * did NOT load (missing, unreadable or unparsable — rendered as
 * pass-through). A table is posted to the worker before its load settles,
 * so a render requested after this resolves sees it. The wait is bounded
 * only by the loads themselves. Call it only once the worker has the main
 * image the render is for: a later main-image switch clears the worker's
 * tables. A load dropped as stale counts as not loaded.
 */
export async function loadLutSources(
  doc: GraphDoc,
  sidecarDir: string | null,
  client: LutSourceClient,
  stale: () => boolean,
  onSettled: () => void
): Promise<string[]> {
  const paths = lutPathsOf(doc);
  for (const path of paths) {
    if (!pathStatus.has(path) && !inFlight.has(path)) startLoad(path, sidecarDir, client, stale, onSettled);
  }
  await Promise.all(paths.map((path) => inFlight.get(path)));
  return paths.filter((path) => pathStatus.get(path) !== 'ok');
}
