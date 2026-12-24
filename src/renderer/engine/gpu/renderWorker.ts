/**
 * Render worker (render-isolation, DESIGN.md §10, phase B): owns the
 * GPUDevice, the GraphRenderer instance, and the OffscreenCanvas
 * configure/present cycle. See renderProtocol.ts for the message shapes and
 * renderClient.ts for the main-thread side.
 *
 * buildPlan is pure and side-effect-free (graphDoc.ts), so it runs AGAIN
 * here, over the doc the main thread posts, exactly as CanvasView used to
 * run it before this split — the RenderPlan itself never crosses (its `cpu`
 * closures are not structured-cloneable).
 *
 * customShaderNode's validated-artifact cache (nodeId → compiled WGSL) is a
 * per-realm module singleton; this worker gets its OWN instance, mirrored
 * from the main thread's cache via shaderArtifactSet/shaderArtifactClear
 * commands sent from every appStore.ts call site that mutates it. Being only
 * eventually consistent (a custom node briefly renders as identity until its
 * artifact lands here) is not a new race — buildPlan already tolerates a
 * node with no artifact yet today (see its CUSTOM_KIND branch), which is
 * exactly what happens main-side too while validateWgsl is still in flight.
 *
 * The per-image WbModel is rebuilt HERE from the posted image's own color
 * metadata (createWbModel is a pure function of it — see whiteBalance.ts) —
 * cheaper and simpler than trying to structured-clone a WbModel, which
 * carries a bound `gains()` method and so isn't cloneable at all.
 *
 * Compare view (compare pack): a second OffscreenCanvas/GraphRenderer pair
 * lives HERE, in this SAME worker, rather than in a second Worker instance.
 * Both options were considered — a second Worker would be simpler to wire
 * (its own independent module scope, no risk of one surface's state leaking
 * into the other) but at the cost of a second GPUDevice/adapter (more GPU
 * memory) AND a second customShaderNode artifact cache that every
 * mirrorShaderArtifactSet/Clear call site would need to reach too, or a
 * custom-shader node would silently render as identity in the compare pane
 * only. Staying in this worker means getGpuDevice()'s module singleton
 * (graphRenderer.ts) is shared automatically (one adapter/device, two
 * GPUCanvasContexts) and the artifact cache needs no new plumbing at all —
 * the tradeoff is the two render "surfaces" (main vs compare) needing their
 * own generation counters below (currentGen / currentCompareGen) so a
 * compareRender's staleness check never gets confused by an unrelated main
 * 'render' bumping the shared client-side counter, and vice versa.
 */
import { GraphRenderer, setShaderDiagnosticsEnabled } from './graphRenderer';
import { buildPlan, type CompileContext, type GraphDoc, type RenderPlan } from '../graph/graphDoc';
import { setCustomShaderArtifact, clearCustomShaderArtifacts } from '../graph/customShaderNode';
import { createWbModel, type WbModel } from '../color/whiteBalance';
import { DEHAZE_NEUTRAL_ADAPTATION, dehazeAdaptationOf } from '../color/dehazeAdaptation';
import type { CubeLut } from '../color/lutCube';
import type { PreparedImage } from '../decoder/decodeWorker';
import type { RenderWorkerCommand, RenderWorkerRequest, RenderWorkerResponse } from './renderProtocol';
import type { DenoiseRunResult, ExternalToolResult } from '../../../../shared/ipc';

let resolveRenderer: ((r: GraphRenderer) => void) | null = null;
const rendererReady = new Promise<GraphRenderer>((resolve) => {
  resolveRenderer = resolve;
});

let offscreenCanvas: OffscreenCanvas | null = null;
/** Per-image WB model, rebuilt whenever a new 'image' command lands. */
let wbModel: WbModel = createWbModel({});
/** Decoded dims of the current preview image — fed to buildPlan for anchor-space mask/spot conversion. */
let currentImageDims: { width: number; height: number } | null = null;
/** Camera model of the current preview image — selects the per-camera profile lattice (profileFit.ts). */
let currentCameraModel: string | null = null;
/** DCP profile mode (docs/brief-bank/dcp-profile.md): the baked lattice for whichever DCP file is currently configured, mirrored here via the 'dcpLattice' command — see renderProtocol.ts's doc comment. */
let currentDcpLattice: readonly number[] | null = null;
/** "Adobe Color (local)" mode (stage base-2, fix ②): the baked lattice, mirrored here via the 'acrLookLattice' command — see renderProtocol.ts's doc comment. */
let currentAcrLookLattice: readonly number[] | null = null;
/** WB color-matrix correction (stage base-2, fix ①): mirrored here via the 'wbColorMatrixCorrection' command — see renderProtocol.ts's doc comment. */
let currentWbColorMatrixCorrection: readonly number[] | null = null;
/**
 * LUT import node (docs/brief-bank/lut-import-node.md): every 'lutTable'
 * command received so far, keyed by raw path — threaded into every
 * buildPlan() ctx as `lutTables` (mirrors `currentDcpLattice`'s role) AND
 * doubles as the replay list a compare pane initializing LATER needs (a 3D
 * entry is re-applied to a fresh GraphRenderer via setLutTexture — see
 * 'initCompare' below, mirroring `imageNodeCache`'s replay role). Cleared on
 * every 'image' command (main-image switch) — LUT paths are sidecar-
 * relative too (imageNode.ts's resolveImagePath, reused by lutSource.ts),
 * so a stale relative-path→wrong-file mapping must never survive into a
 * different photo's doc, same reasoning as `imageNodeCache`.
 */
const currentLutTables = new Map<string, CubeLut | null>();
/** Gen of the most recently applied 'image'/'render' command (main surface — see renderProtocol.ts). */
let currentGen = 0;

// --- Compare view (compare pack): second surface, same worker (see this file's doc comment) ---
let compareOffscreenCanvas: OffscreenCanvas | null = null;
let resolveCompareRenderer: ((r: GraphRenderer) => void) | null = null;
/** Null until the FIRST 'initCompare' lands (compare mode has never been entered this session) — every compare-* handler below no-ops on null instead of awaiting a promise that may never resolve. */
let compareRendererReady: Promise<GraphRenderer> | null = null;
/** Gen of the most recently applied 'image'/'compareRender' command (compare surface). Tracked SEPARATELY from currentGen — see this file's doc comment for why a shared counter would be wrong. */
let currentCompareGen = 0;
/** Most recently received 'image' command's payload, replayed onto the compare renderer if it initializes AFTER an image is already loaded (the ordinary case: the main canvas/image load first, compare mode is a later toggle). */
let lastImage: PreparedImage | null = null;
/** Preview photo's dehaze strength, for every preview/compare buildPlan() ctx (measured on first use, then memoized per image). */
const previewDehazeAdaptation = (): number => (lastImage ? dehazeAdaptationOf(lastImage) : DEHAZE_NEUTRAL_ADAPTATION);

/**
 * Image node (composite/mask-by-another-file feature): every 'imageNode'
 * command received so far, keyed by its raw path — mirrors `lastImage`'s
 * replay role, but for image-node textures instead of the main decode: a
 * compare pane initialized AFTER one or more image nodes already loaded
 * (the ordinary case — main canvas first, compare mode a later toggle)
 * needs every one of them applied to its OWN GraphRenderer too, not just
 * whichever loaded most recently. Cleared on every 'image' command (main
 * image switch) — see that handler's own comment for why a stale
 * relative-path→wrong-file mapping must never survive into a new doc.
 */
const imageNodeCache = new Map<string, PreparedImage>();
/**
 * External-tool results replay list (mirrors imageNodeCache's role): the
 * worker's GraphRenderers each hold their own bounded texture LRU, but a
 * compare pane that initializes AFTER a result landed needs the bytes
 * replayed — and every result must reach BOTH renderers (double-check
 * finding: results previously reached the main renderer only, so a chain
 * containing an external node rendered pass-through in the compare pane
 * while the main pane showed the tool's output). Bounded to the same
 * capacity as the per-renderer texture LRU; insertion-order eviction.
 */
const externalResultCache = new Map<string, { encoded: boolean; result: ExternalToolResult }>();
const EXTERNAL_RESULT_CACHE_CAPACITY = 12;
/** In-engine ML denoise (denoise v2, stage 1): same replay-list role as `externalResultCache`, minus the `encoded` flag (denoise always encodes). */
const denoiseResultCache = new Map<string, DenoiseRunResult>();
const DENOISE_RESULT_CACHE_CAPACITY = 12;

function post(message: RenderWorkerResponse, transfer: Transferable[] = []): void {
  (self as unknown as Worker).postMessage(message, transfer);
}

/** Build the plan for a preview render: pure buildPlan, with the SAME graph-broken / showBefore fallbacks CanvasView applied before this split. */
function buildPreviewPlan(doc: GraphDoc, ctx: CompileContext, showBefore: boolean): RenderPlan {
  let plan: RenderPlan;
  try {
    plan = buildPlan(doc, ctx);
  } catch {
    plan = { steps: [], output: -1, nodeSteps: {} };
  }
  if (showBefore) plan = { steps: [], output: -1, nodeSteps: {} };
  return plan;
}

async function handleRequest(req: RenderWorkerRequest): Promise<void> {
  const renderer = await rendererReady;
  // stale-request drop (efficiency only — see renderProtocol.ts doc comment;
  // never applied to renderToPixels, a deliberate one-shot export action
  // that must never be silently skipped just because the preview moved on).
  // compareReadbackMean checks the COMPARE surface's own gen (currentCompareGen)
  // — the shared client-side counter (renderClient.ts's `this.gen`) is stamped
  // onto both surfaces' commands, but a main 'render' bumping past a
  // compareRender's gen (or vice versa) must never mark the OTHER surface's
  // request stale — see this file's doc comment.
  const staleAgainst = req.method === 'compareReadbackMean' ? currentCompareGen : currentGen;
  if (req.method !== 'renderToPixels' && req.method !== 'renderToPixels16' && req.gen < staleAgainst) {
    post({ type: 'response', reqId: req.reqId, gen: staleAgainst, ok: true, result: null });
    return;
  }
  try {
    switch (req.method) {
      case 'compareReadbackMean': {
        if (!compareRendererReady) {
          post({ type: 'response', reqId: req.reqId, gen: currentCompareGen, ok: true, result: null });
          return;
        }
        const compareRenderer = await compareRendererReady;
        const result = await compareRenderer.readbackMean();
        post({ type: 'response', reqId: req.reqId, gen: currentCompareGen, ok: true, result });
        return;
      }
      case 'stats': {
        const result = await renderer.stats();
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result });
        return;
      }
      case 'scopeSamples': {
        const result = await renderer.scopeSamples(req.maxCols, req.maxRows);
        post(
          { type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result },
          result ? [result.data.buffer] : []
        );
        return;
      }
      case 'readbackMean': {
        const result = await renderer.readbackMean();
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result });
        return;
      }
      case 'readbackLinearMean': {
        const result = await renderer.readbackLinearMean();
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result });
        return;
      }
      case 'readbackSharpness': {
        const result = await renderer.readbackSharpness();
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result });
        return;
      }
      case 'rendererStats': {
        const result = renderer.rendererStats();
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result });
        return;
      }
      case 'statsCrop': {
        const result = await renderer.statsCrop(req.x0, req.y0, req.w, req.h);
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result });
        return;
      }
      case 'encodedCropForVerify': {
        const result = await renderer.encodedCropForVerify(req.x0, req.y0, req.w, req.h);
        post(
          { type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result },
          result ? [result.buffer] : []
        );
        return;
      }
      case 'proofPixelsForVerify': {
        const result = await renderer.proofPixelsForVerify(req.space);
        post(
          { type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result },
          result ? [result.data.buffer] : []
        );
        return;
      }
      case 'thumbnails': {
        const result = await renderer.thumbnails(req.nodeSteps, req.longEdge);
        // Batch, never per-node messages (this pack's other flagged fragile
        // spot) — ONE response carries every node's bytes; transfer every
        // DISTINCT buffer so the structured clone doesn't copy them. Several
        // nodeIds legitimately share the SAME underlying buffer (identity/
        // bypassed nodes — see GraphRenderer.thumbnails()'s doc comment), so
        // this dedupes by reference first: postMessage throws if the same
        // ArrayBuffer appears twice in one transfer list.
        const transfer = result ? [...new Set(Object.values(result).map((t) => t.data.buffer))] : [];
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result }, transfer);
        return;
      }
      case 'renderToPixels':
      case 'renderToPixels16': {
        // export's own WbModel, freshly derived from the export request's
        // image (identical camera metadata to the preview in practice, but
        // never assumed — see this file's doc comment).
        const wb = createWbModel(req.image.color ?? {});
        const plan = buildPlan(req.doc, {
          wb,
          renderScale: req.renderScale,
          outputId: req.outputId,
          srcWidth: req.image.width,
          srcHeight: req.image.height,
          cameraModel: req.image.capture?.cameraModel ?? null,
          dehazeAdaptation: () => dehazeAdaptationOf(req.image),
          dcpLattice: currentDcpLattice,
          acrLookLattice: currentAcrLookLattice,
          wbColorMatrixCorrection: currentWbColorMatrixCorrection,
          lutTables: currentLutTables,
          allowExternal: req.allowExternal,
        });
        // Both bit depths share the plan build above verbatim.
        const result =
          req.method === 'renderToPixels16'
            ? await renderer.renderToPixels16(req.image, plan, req.colorSpace, {
                maxBandBytes: req.maxBandBytes,
                faultAtBand: req.faultAtBand,
              })
            : await renderer.renderToPixels(req.image, plan, req.colorSpace);
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result }, [result.data.buffer]);
        return;
      }
      case 'captureExternalInput': {
        // External-tool hook node export cut point (task #41) — see
        // appStore.ts's export-time doc-rewrite. `inspectNodeId` truncates
        // the plan at the node FEEDING the external node (buildPlan's own
        // "render up to node X" mechanism), exactly the same cut-point
        // machinery the preview's inspect mode uses.
        const wb = createWbModel(req.image.color ?? {});
        const plan = buildPlan(req.doc, {
          wb,
          renderScale: req.renderScale,
          outputId: req.outputId,
          srcWidth: req.image.width,
          srcHeight: req.image.height,
          cameraModel: req.image.capture?.cameraModel ?? null,
          dehazeAdaptation: () => dehazeAdaptationOf(req.image),
          dcpLattice: currentDcpLattice,
          acrLookLattice: currentAcrLookLattice,
          wbColorMatrixCorrection: currentWbColorMatrixCorrection,
          lutTables: currentLutTables,
          inspectNodeId: req.inspectNodeId,
        });
        const result = await renderer.captureCutPointPixels(req.image, plan, req.encoded);
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result }, [result.data.buffer]);
        return;
      }
      case 'decodeExternalResult': {
        const data = await renderer.decodeExternalResultToCpu(new Float32Array(req.data), req.width, req.height, req.encoded);
        post({ type: 'response', reqId: req.reqId, gen: currentGen, ok: true, result: { data } }, [data.buffer]);
        return;
      }
    }
  } catch (err) {
    post({
      type: 'response',
      reqId: req.reqId,
      gen: currentGen,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

self.onmessage = (ev: MessageEvent<RenderWorkerCommand | RenderWorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'request') {
    void handleRequest(msg);
    return;
  }
  switch (msg.type) {
    case 'init': {
      offscreenCanvas = msg.canvas;
      setShaderDiagnosticsEnabled(msg.isTest);
      GraphRenderer.create(msg.canvas).then(resolveRenderer!, (err) => {
        post({ type: 'initError', message: err instanceof Error ? err.message : String(err) });
      });
      return;
    }
    case 'image': {
      currentGen = msg.gen;
      currentCompareGen = msg.gen;
      wbModel = createWbModel(msg.image.color ?? {});
      currentImageDims = { width: msg.image.width, height: msg.image.height };
      currentCameraModel = msg.image.capture?.cameraModel ?? null;
      lastImage = msg.image;
      // Image-node cache invalidation on main-image switch (see
      // `imageNodeCache`'s own doc comment) — each GraphRenderer instance
      // clears its OWN per-path GPU texture map inside setImage() itself
      // (graphRenderer.ts); this worker-level cache is the separate replay
      // list for a compare pane that initializes later, and must be wiped
      // in lockstep so it never replays a since-abandoned photo's textures.
      imageNodeCache.clear();
      externalResultCache.clear();
      denoiseResultCache.clear();
      // LUT import node cache invalidation on main-image switch — see
      // `currentLutTables`'s own doc comment (sidecar-relative paths can
      // resolve to a DIFFERENT file per photo).
      currentLutTables.clear();
      // fire-and-forget, but a failure (e.g. a lost GPU device) must still
      // surface to the UI (task #45/worker-error-surfacing) instead of
      // vanishing silently — see renderProtocol.ts's 'error' response doc.
      void rendererReady
        .then((renderer) => renderer.setImage(msg.image))
        .catch((err) => {
          post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        });
      // Compare pane (compare pack): only push if the compare surface has
      // ever been initialized this session (initCompare) — a fresh doc's
      // 'initCompare' handler below replays `lastImage` itself, so there is
      // no ordering requirement between the two.
      if (compareRendererReady) {
        void compareRendererReady
          .then((renderer) => renderer.setImage(msg.image))
          .catch((err) => {
            post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
          });
      }
      return;
    }
    case 'dcpLattice': {
      currentDcpLattice = msg.lattice;
      return;
    }
    case 'acrLookLattice': {
      currentAcrLookLattice = msg.lattice;
      return;
    }
    case 'wbColorMatrixCorrection': {
      currentWbColorMatrixCorrection = msg.matrix;
      return;
    }
    case 'lutTable': {
      // Cached here (not just applied) so a compare pane created LATER can
      // replay every LUT table loaded so far — mirrors `imageNodeCache`'s
      // own replay role. buildPlan's own ctx.lutTables read (every 'render'/
      // 'compareRender' above) picks up the new entry on the NEXT render,
      // same "eventually consistent" tolerance every other async-resource
      // command in this file gets.
      currentLutTables.set(msg.path, msg.table);
      const table = msg.table;
      if (table && table.kind === '3d') {
        void rendererReady
          .then((renderer) => renderer.setLutTexture(msg.path, table))
          .catch((err) => {
            post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
          });
        if (compareRendererReady) {
          void compareRendererReady
            .then((renderer) => renderer.setLutTexture(msg.path, table))
            .catch((err) => {
              post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
            });
        }
      }
      return;
    }
    case 'imageNode': {
      // Cached here (not just applied) so a compare pane created LATER
      // (initCompare below) can replay every image node loaded so far, not
      // just whichever arrives after the pane exists — mirrors `lastImage`'s
      // own replay role for the main decode.
      imageNodeCache.set(msg.path, msg.image);
      void rendererReady
        .then((renderer) => renderer.setImageNodeTexture(msg.path, msg.image))
        .catch((err) => {
          post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        });
      if (compareRendererReady) {
        void compareRendererReady
          .then((renderer) => renderer.setImageNodeTexture(msg.path, msg.image))
          .catch((err) => {
            post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
          });
      }
      return;
    }
    case 'render': {
      currentGen = msg.gen;
      const gen = msg.gen;
      // newest-wins, mirroring the cancellation check the old main-thread
      // effect did after its own await(s) — rendererReady/setGraph() are the
      // only await points, so a STALE render (superseded by a newer 'render'
      // message while awaiting either) must not draw over the current state.
      void rendererReady
        .then(async (renderer) => {
          if (gen !== currentGen) return;
          const plan = buildPreviewPlan(
            msg.doc,
            {
              wb: wbModel,
              renderScale: msg.renderScale,
              outputId: msg.outputId,
              srcWidth: currentImageDims?.width,
              srcHeight: currentImageDims?.height,
              cameraModel: currentCameraModel,
              dehazeAdaptation: previewDehazeAdaptation,
              dcpLattice: currentDcpLattice,
              acrLookLattice: currentAcrLookLattice,
              wbColorMatrixCorrection: currentWbColorMatrixCorrection,
              lutTables: currentLutTables,
              inspectNodeId: msg.inspectNodeId ?? undefined,
            },
            msg.showBefore
          );
          renderer.viewMode = msg.viewMode;
          renderer.proof = msg.proof;
          await renderer.setGraph(plan);
          if (gen !== currentGen) return;
          const overlayStepIndex = msg.overlayMaskNodeId
            ? plan.steps.findIndex((s) => s.nodeId === msg.overlayMaskNodeId)
            : -1;
          renderer.render(overlayStepIndex >= 0 ? overlayStepIndex : null);
          // Flicker fix: this IS the moment `gen`'s frame actually lands in
          // the canvas's backing store — see renderProtocol.ts's
          // 'framePresented' doc comment for why the main thread needs this
          // (it has no other way to tell "the switch's own frame is up" from
          // "imageStatus just says ready").
          post({ type: 'framePresented', gen });
          // External-tool hook node (task #41): fire-and-forget scan for any
          // 'external' steps in THIS plan — see GraphRenderer.checkExternalNodes'
          // doc comment. Never awaited (readback+hash is cheap but not free;
          // this must not delay the render() call above, and a superseding
          // render's own gen check inside checkExternalNodes drops a stale scan).
          void renderer.checkExternalNodes(
            plan,
            (reqPayload) => post({ type: 'externalRunRequest', ...reqPayload }, [reqPayload.data]),
            (nodeId) => post({ type: 'externalNodeReady', nodeId })
          );
          // In-engine ML denoise (denoise v2, stage 1): same fire-and-forget
          // shape as checkExternalNodes just above — see its doc comment.
          void renderer.checkDenoiseNodes(
            plan,
            (reqPayload) => post({ type: 'denoiseRunRequest', ...reqPayload }, [reqPayload.data]),
            (nodeId) => post({ type: 'denoiseNodeReady', nodeId })
          );
        })
        .catch((err) => {
          post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        });
      return;
    }
    case 'externalResult': {
      externalResultCache.delete(msg.cacheKey);
      externalResultCache.set(msg.cacheKey, { encoded: msg.encoded, result: msg.result });
      while (externalResultCache.size > EXTERNAL_RESULT_CACHE_CAPACITY) {
        const oldest = externalResultCache.keys().next().value;
        if (oldest === undefined) break;
        externalResultCache.delete(oldest);
      }
      void rendererReady
        .then((renderer) => renderer.setExternalResult(msg.cacheKey, msg.encoded, msg.result))
        .catch((err) => {
          post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        });
      if (compareRendererReady) {
        void compareRendererReady
          .then((renderer) => renderer.setExternalResult(msg.cacheKey, msg.encoded, msg.result))
          .catch((err) => {
            post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
          });
      }
      return;
    }
    case 'denoiseResult': {
      denoiseResultCache.delete(msg.cacheKey);
      denoiseResultCache.set(msg.cacheKey, msg.result);
      while (denoiseResultCache.size > DENOISE_RESULT_CACHE_CAPACITY) {
        const oldest = denoiseResultCache.keys().next().value;
        if (oldest === undefined) break;
        denoiseResultCache.delete(oldest);
      }
      void rendererReady
        .then((renderer) => renderer.setDenoiseResult(msg.cacheKey, msg.result))
        .catch((err) => {
          post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        });
      if (compareRendererReady) {
        void compareRendererReady
          .then((renderer) => renderer.setDenoiseResult(msg.cacheKey, msg.result))
          .catch((err) => {
            post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
          });
      }
      return;
    }
    case 'resize': {
      if (offscreenCanvas) {
        offscreenCanvas.width = msg.width;
        offscreenCanvas.height = msg.height;
      }
      return;
    }
    case 'initCompare': {
      compareOffscreenCanvas = msg.canvas;
      compareRendererReady = new Promise((resolve) => {
        resolveCompareRenderer = resolve;
      });
      GraphRenderer.create(msg.canvas).then(
        (renderer) => {
          // Replay whatever image is already loaded — the ordinary case is
          // compare mode being toggled ON well after the main image opened
          // (see this file's doc comment on `lastImage`).
          if (lastImage) renderer.setImage(lastImage);
          // Same replay for every image-node texture loaded so far (compare
          // Mode B can show a chain containing an image node) — setImage
          // above already cleared the fresh renderer's OWN per-path map, so
          // this is the full, correct set for whatever doc is current.
          for (const [path, image] of imageNodeCache) renderer.setImageNodeTexture(path, image);
          for (const [key, entry] of externalResultCache) renderer.setExternalResult(key, entry.encoded, entry.result);
          for (const [key, result] of denoiseResultCache) renderer.setDenoiseResult(key, result);
          // LUT import node: replay every 3D table loaded so far (1D tables
          // need no GPU texture — see lutNode.ts) — mirrors imageNodeCache's
          // replay above.
          for (const [path, table] of currentLutTables) {
            if (table && table.kind === '3d') renderer.setLutTexture(path, table);
          }
          resolveCompareRenderer!(renderer);
        },
        (err) => {
          post({ type: 'initError', message: err instanceof Error ? err.message : String(err) });
        }
      );
      return;
    }
    case 'compareResize': {
      if (compareOffscreenCanvas) {
        compareOffscreenCanvas.width = msg.width;
        compareOffscreenCanvas.height = msg.height;
      }
      return;
    }
    case 'compareRender': {
      currentCompareGen = msg.gen;
      const gen = msg.gen;
      // No-op until initCompare has landed (compare mode not yet entered
      // this session) — mirrors 'render''s own rendererReady await, just
      // over a promise that may not exist yet at all.
      if (!compareRendererReady) return;
      void compareRendererReady
        .then(async (renderer) => {
          if (gen !== currentCompareGen) return;
          const plan = buildPreviewPlan(
            msg.doc,
            {
              wb: wbModel,
              renderScale: msg.renderScale,
              outputId: msg.outputId,
              srcWidth: currentImageDims?.width,
              srcHeight: currentImageDims?.height,
              cameraModel: currentCameraModel,
              dehazeAdaptation: previewDehazeAdaptation,
              dcpLattice: currentDcpLattice,
              acrLookLattice: currentAcrLookLattice,
              wbColorMatrixCorrection: currentWbColorMatrixCorrection,
              lutTables: currentLutTables,
            },
            msg.showBefore
          );
          renderer.viewMode = msg.viewMode;
          renderer.proof = msg.proof;
          await renderer.setGraph(plan);
          if (gen !== currentCompareGen) return;
          renderer.render(null);
        })
        .catch((err) => {
          post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        });
      return;
    }
    case 'shaderArtifactSet': {
      setCustomShaderArtifact(msg.nodeId, msg.artifact);
      return;
    }
    case 'shaderArtifactClear': {
      clearCustomShaderArtifacts();
      return;
    }
  }
};
