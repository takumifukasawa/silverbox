import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  buildSpotPreviewDoc,
  findActiveSpotsNodeId,
  notePreviewImageFailed,
  notePreviewImagePosted,
  notePreviewRendererFailed,
  openingPreviewRevocationLog,
  releaseOpeningPreviewUrl,
  externalCommandDocKey,
  useAppStore,
} from '../store/appStore';
import { getThumbnail, plainThumbnailUrlFor, thumbnailRevocationLog } from '../engine/thumbnail/thumbnailCache';
import { nodeThumbRevocationLog, updateNodeThumbs } from '../engine/thumbnail/nodeThumbCache';
import { srgbDecode, srgbEncode } from '../engine/color/srgb';
import { SRGB_TO_WORK, WORK_TO_SRGB, WORKING_LUMA, WORKING_SPACE_ID } from '../engine/color/workingSpace';
import { decodeWorkerCallCount, loadImage } from '../engine/decoder/imageLoader';
import type { PreparedImage } from '../engine/decoder/decodeWorker';
import { solveNeutralWb } from '../engine/color/whiteBalance';
import { DECODE_OUTPUT_COLOR, isRawFileName } from '../engine/decoder/librawDecoder';
import { RenderWorkerClient } from '../engine/gpu/renderClient';
import {
  buildPlan,
  computeOutputDims,
  cpuEvalPlan,
  defaultGeometryOrientation,
  defaultGeometryParams,
  defaultGeometryPerspective,
  defaultLensParams,
  DEVELOP_KIND,
  isIdentityGeometry,
  orientedDims,
  outputName,
  planHasCpuReference,
  type ExportOverrides,
  type GeometryParams,
  type GraphDoc,
  type LensParams,
} from '../engine/graph/graphDoc';
import {
  anchorPointBeside,
  anchorRadiusThrough,
  hasPerspective,
  maskShapeOutputToAnchor,
  outputPointerToAnchor,
  outputRadiusToAnchor,
} from '../engine/graph/anchorSpace';
import { useCanvasViewport, type ViewportState } from './useCanvasViewport';
import { useCompareViewStore } from '../store/compareViewStore';
import { useProofViewStore } from '../store/proofViewStore';
import { WipeDivider } from './WipeDivider';
import { HistogramPanel } from './HistogramPanel';
import { CropOverlay } from './CropOverlay';
import { MaskOverlay } from './MaskOverlay';
import { MaskDrawOverlay } from './MaskDrawOverlay';
import {
  clampMaskShape,
  defaultLinearMaskShape,
  defaultMaskParams,
  defaultRadialMaskShape,
  MASK_KIND,
  type MaskParams,
  type MaskShape,
} from '../engine/graph/maskNode';
import {
  clampSpot,
  DEFAULT_SPOT_FEATHER,
  defaultSpotsParams,
  SPOTS_KIND,
  type Spot,
  type SpotsParams,
} from '../engine/graph/spotsNode';
import { dirnameOf, IMAGE_KIND, resolveImagePath } from '../engine/graph/imageNode';
import { imageNodeDecodeCount, syncImageNodeSources } from '../engine/graph/imageNodeSource';
import { EXTERNAL_KIND } from '../engine/graph/externalNode';
import { DENOISE_KIND } from '../engine/graph/denoiseNode';
import { handleExternalRunRequest } from '../engine/graph/externalNodeRunner';
import { handleDenoiseRunRequest } from '../engine/graph/denoiseNodeRunner';
import { LUT_KIND } from '../engine/graph/lutNode';
import { defaultLocalToneParams, LOCALTONE_KIND } from '../engine/graph/localToneNode';
import { lutSourceDecodeCount, lutTableCache, syncLutSources } from '../engine/graph/lutSource';
import { releaseFieldFocus, SpotOverlay } from './SpotOverlay';
import { SpotDrawOverlay } from './SpotDrawOverlay';
import { SpotBrushCursor } from './SpotBrushCursor';
import { cpuRgb2hsl } from '../engine/graph/developOps';
import { isDevelopFamily, isKnownFamilyId, type PresetFamilyId } from '../engine/graph/presetFamilies';
import { parsePresetFile } from '../engine/graph/presetDoc';
import { isTextEntry } from './textEntry';
import { nodeName } from './nodeText';
import { useText } from '../i18n';
import { Button, controlOwnsKey, IconButton, modalBlocksShortcut } from './kit';
import { PixelLoupe, type LoupePoint } from './PixelLoupe';
import { ProofControls } from './ProofControls';
import { localToImagePixel } from './loupeGeometry';
import type { BaseToneId } from '../engine/color/baseTone';
import type { ExportColorSpace, ExportMetadataPolicy, Settings } from '../../../shared/ipc';

declare global {
  interface Window {
    __debug?: {
      imageState(): { status: string; width?: number; height?: number; fullWidth?: number; fullHeight?: number; flip?: number };
      /** Embedded-preview-first opening (Lightroom trick): the overlay's current state, or null once cleared. `flip` is RawDecoder's rotation code space (round-8 fix — see appStore.ts's openingPreview doc comment). */
      openingPreviewState(): { url: string; width: number; height: number; flip: number } | null;
      /** Verify-only: every blob: URL clearOpeningPreview has revoked so far, in order (proves a rapid second open doesn't leak the first's URL). */
      openingPreviewRevocations(): string[];
      /** Folder filmstrip (ROADMAP "nice to have") state: the open folder (if any) + its sorted listing + which path is current. */
      folderState(): {
        dir: string | null;
        entries: {
          name: string;
          path: string;
          hasLook: boolean;
          mtimeMs: number;
          rating: number;
          flag: 'pick' | 'reject' | null;
          missing: boolean;
          /** virtual-copy.md's filmstrip count badge — see FolderImageEntry.outputCount's own doc comment. */
          outputCount: number;
          outputs?: import('../../../shared/ipc').FolderImageOutputMeta[];
        }[];
        currentPath: string | null;
      };
      /**
       * Project storage (stage 1): the active project's identity + playlist
       * size, and the CURRENT photo's resolved look/sidecar path — scripts
       * read/delete/write look files through `currentLookPath` directly.
       */
      projectState(): { dir: string | null; name: string | null; photoCount: number; currentLookPath: string | null };
      /**
       * Project-storage migration, stage 3 ("Missing photos"/relink): rewrite
       * playlist row `playlistIndex`'s path to `newPath` — see appStore.ts's
       * relinkPhoto. `force` bypasses a fingerprint mismatch (mirrors the
       * Toolbar's "Relink anyway" button). Native dialogs aren't drivable
       * from Playwright, so this IS the tested path; Filmstrip's "Relink…"
       * button is a thin wrapper around the exact same store action.
       */
      relinkPhoto(playlistIndex: number, newPath: string, force?: boolean): Promise<'relinked' | 'mismatch' | 'error'>;
      /** Verify-only: the pending relink fingerprint-mismatch notice (see appStore.ts's relinkMismatchNotice), or null. */
      relinkMismatchState(): { playlistIndex: number; newPath: string; message: string } | null;
      /** Verify-only: "Scan folder for candidates" (Filmstrip's second missing-cell button) without a native folder dialog. */
      scanFolderForRelink(playlistIndex: number, dir: string): Promise<'relinked' | 'no-match' | 'error'>;
      /** Verify-only: "Import sidecars from folder…" (project-storage migration stage 3) without a native folder dialog. */
      importSidecarsFromFolder(dir: string): Promise<{ imported: number; skippedExisting: number; skippedUnreadable: number }>;
      /** Verify-only: "Save as project…" (Quick project → real project, MOVE) without native dialogs. */
      saveQuickProjectAs(destDir: string): Promise<{ ok: true } | { ok: false; message: string }>;
      /** NG3 fix pack: re-run projectPhotosStatus + the current-photo-missing check without waiting for a real window-focus event — see appStore.ts's refreshPlaylistStatus. */
      refreshPlaylistStatus(): Promise<void>;
      /** NG3 fix pack: the CURRENTLY OPEN photo's own "file is missing" notice, or null — see appStore.ts's currentPhotoMissingNotice. */
      currentPhotoMissingState(): string | null;
      /** Verify-only: every thumbnail blob: URL revokeAllThumbnails has revoked so far, in order (proves a folder switch doesn't leak the previous folder's URLs). */
      thumbnailRevocations(): string[];
      /** Verify-only (develop-aware-thumbnails-impl.md): how many times the decode worker (libraw-wasm/JPEG, imageLoader.ts's loadImage) has run this session — proves the develop-aware filmstrip pass never triggers an extra RAW decode. */
      decodeWorkerCallCount(): number;
      /** Verify-only: the PLAIN (non-develop-aware) cached preview blob: URL for `path`, or undefined — a default-look cell's <img> src must equal this exactly (thumbnailCache.ts's plainThumbnailUrlFor). */
      plainThumbnailUrl(path: string): string | undefined;
      /** Verify-only: appStore.ts's per-path lookVersions counters, exactly as Filmstrip.tsx's cells subscribe to them. */
      lookVersionsState(): Record<string, number>;
      /** Per-node-preview pack, tier 1: nodeId → blob: URL, exactly what the node editor's thumbnails read. */
      nodeThumbsState(): Record<string, string>;
      /** Verify-only: every node-thumbnail blob: URL updateNodeThumbs has revoked so far, in order. */
      nodeThumbRevocations(): string[];
      /** Round-11 fix pack item 4: nodeId → source-file thumbnail blob: URL, the fallback NodeEditorPanel reads when nodeThumbsState() has nothing for that node (a disconnected image node). */
      imageNodeSourceThumbsState(): Record<string, string>;
      /** Per-node-preview pack, tier 2: the currently-inspected node id, or null. */
      inspectState(): string | null;
      rendererKind(): 'webgpu';
      outputSize(): { width: number; height: number } | null;
      readbackMean(): Promise<{ r: number; g: number; b: number } | null>;
      /** Verify-only (external-tool hook node, task #41): see graphRenderer.ts's readbackLinearMean doc comment. */
      readbackLinearMean(): Promise<{ r: number; g: number; b: number } | null>;
      readbackSharpness(): Promise<{ luma: number; chroma: number } | null>;
      /** Compare pane (compare pack) readback — null before an image/compare pane exists (mirrors readbackMean's own guard). */
      compareReadbackMean(): Promise<{ r: number; g: number; b: number } | null>;
      /** Compare view toggle + Mode B's picked second output id (compare pack). */
      compareState(): { mode: boolean; outputId: string | null };
      /** Verify-only convenience: flips compareMode without driving the toolbar button/'C' shortcut. */
      setCompareMode(active: boolean): void;
      /** Verify-only convenience: sets Mode B's picked second output id without driving the compare strip's dropdown. */
      setCompareOutputId(id: string | null): void;
      cpuReferenceMean(): { r: number; g: number; b: number } | null;
      graphState(): GraphDoc;
      graphDirty(): boolean;
      /**
       * `rating` is the ratings pack's star rating (0..5) — see
       * appStore.ts's sidecarRating. `flag` is the reject-flag pack's
       * pick/reject flag — see appStore.ts's sidecarFlag.
       */
      sidecarState(): { notice: string | null; unreadable: boolean; rating: number; flag: 'pick' | 'reject' | null };
      /**
       * Verify-only convenience: drives the SAME store action App.tsx's p/x/u
       * keys call (reject-flag pack), same argument order — an explicit look
       * path, not "the current photo" (see appStore.ts's setFlag doc
       * comment). For the currently open canvas photo, pass
       * `projectState().currentLookPath`; this is also how a script proves
       * the "any playlist entry" seam multi-select will use later.
       */
      setFlag(lookPath: string, flag: 'pick' | 'reject' | null): Promise<void>;
      /** Verify-only convenience: drives the SAME store action the toolbar stars / 1-5/0 keys do. `lookPath` (multi-select fan-out) defaults to the canvas photo when omitted. */
      setRating(rating: number, lookPath?: string): Promise<void>;
      /** Sidecar hot-reload notice state (AI-editing loop) — see appStore.ts's sidecarHotReloadNotice. */
      hotReloadState(): { kind: 'reloaded' | 'pending' | 'malformed'; message: string } | null;
      /** Shared-look hot-reload/drift notice state (linked-looks-stage-d.md) — see appStore.ts's sharedLookHotReloadNotice. */
      sharedLookHotReloadState():
        | { kind: 'applied' | 'missing'; slug: string; message: string }
        | { kind: 'pending'; slug: string; message: string; label: string }
        | null;
      /** The `'pending'` shared-look notice's reflect button (mirrors the toolbar's own). */
      reflectPendingSharedLook(): Promise<void>;
      /** Per-slug last-seen shared-look text cache (linked-looks-stage-d.md) — slugs only, for verify assertions that don't need the raw text. */
      sharedLookTextsKnown(): string[];
      /** Sidecar visual diff dialog state (git-native completion brief §1) — see appStore.ts's sidecarDiffDialog. */
      sidecarDiffState(): { lines: string[] } | null;
      shaderErrors(): Record<string, string>;
      /** In-page access to the decoded linear pixels for reference math. */
      imageForVerify(): { data: Float32Array; width: number; height: number } | null;
      /**
       * STAGE BASE-3 diagnostic hook: the current image's raw camera color
       * metadata (camMul/camXyz/rgbCam — RawDecoder.ts's `CameraColorInfo`),
       * exactly as threaded into `wbModel`/the DCP pipeline. Lets an external
       * reference-implementation script (scratchpad-only) reconstruct the
       * SAME camera-native pixel the engine's own DCP pipeline sees, without
       * re-deriving the decode. Null when no image or no color metadata
       * (e.g. a JPEG source).
       */
      imageColorForVerify(): { camMul: [number, number, number, number]; camXyz: number[][]; rgbCam: number[][] | null } | null;
      /**
       * Fit-profile tooling (scripts/fit-profile.mjs): the CURRENT graph's
       * DEVELOPED output in working-space linear Rec.2020, at a long edge of
       * ≤ maxDim. Renders through the real GPU export path (renderToPixels →
       * display-encoded sRGB) — so orientation/geometry are applied and the
       * frame comes out upright, matching an LR export — then INVERTS the exit
       * transform (sRGB decode → SRGB_TO_WORK) back to working-linear, exactly
       * the design's "invert our exit transform on our render". Null when no
       * image/renderer. Async (a one-shot render).
       */
      developedForFit(maxDim: number): Promise<{ rgb: number[]; width: number; height: number } | null>;
      /**
       * Verify-only (scripts/verify-readback16.mjs): render the CURRENT graph
       * through the export path — renderToPixels (`bits: 8`, RGBA8) or
       * renderToPixels16 (`bits: 16`, packed RGB u16) — over a fresh decode
       * of the open photo (or of the file at `path`, decoded without
       * opening it) at `longEdge` (default full resolution), or over `image`
       * (linear RGBA float) when given. Rejects with the render's own error.
       */
      exportPixelsForVerify(opts: {
        bits: 8 | 16;
        colorSpace: ExportColorSpace;
        longEdge?: number;
        path?: string;
        image?: { data: Float32Array; width: number; height: number };
        maxBandBytes?: number;
        faultAtBand?: number;
      }): Promise<{ data: Uint8ClampedArray | Uint16Array; width: number; height: number }>;
      /** Capture make/model of the current image (fit-base-curve + base-curve verify); null for a JPEG or non-Sony RAW. */
      captureInfo(): { cameraMake: string | null; cameraModel: string | null } | null;
      /** Working-space identity + the decode's libraw output color (verify:cst). */
      workingSpaceInfo(): { id: string; outputColor: number };
      /** Fraction of decoded pixels whose WORK_TO_SRGB has any channel < −0.001 (out-of-gamut probe). */
      outOfGamutFraction(): number | null;
      updateNodeParam(nodeId: string, key: string, value: number): void;
      /** Verify-only convenience wrapper around the boolean bw.enabled toggle (see appStore.ts's setDevelopBwEnabled — can't ride updateNodeParam's numeric `value`). */
      setDevelopBwEnabled(nodeId: string, enabled: boolean): void;
      applyShaderSource(nodeId: string, src: string): Promise<void>;
      addShaderParam(nodeId: string, def: { name: string; min: number; max: number; default: number }): string | null;
      updateShaderParam(nodeId: string, name: string, value: number): void;
      removeShaderParam(nodeId: string, name: string): void;
      exportImageTo(
        path: string,
        opts?: { quality?: number; maxDim?: number | null; metadata?: ExportMetadataPolicy; colorSpace?: ExportColorSpace }
      ): void;
      /** Verify-only: exercises the export dialog's "output" selector (exportSelectedOutputs) without a native save dialog. */
      exportOutputsTo(
        target: 'active' | 'all' | string,
        path: string,
        opts?: { quality?: number; maxDim?: number | null; metadata?: ExportMetadataPolicy; colorSpace?: ExportColorSpace }
      ): void;
      exportState(): { status: string; error: string | null };
      /** Verify-only: exercises the export dialog's "Export LUT…" action without a native save dialog (mirrors exportOutputsTo's pattern). */
      exportLutTo(basePath: string): void;
      /** Set once an exportLut call completes — file count, their paths, and any color ops it couldn't capture. */
      exportLutState(): { count: number; paths: string[]; skipped: string[] } | null;
      /** Verify-only: deterministic store-level wiring for test setup (the drag-to-wire UI itself is ms13's coverage). */
      connectEdge(source: string, target: string, targetHandle?: 'a' | 'b' | 'mask'): void;
      /** Verify-only: the "+ Radial" toolbar button's own store action (default-centered mask + develop + blend, one undo entry) — lets a script build a graph with real STRUCTURAL (masks) content without driving the canvas draw gesture (multi-select-sync.md's structural-family skip-counting check needs a primary with a real mask node). */
      addLocalAdjustment(): void;
      /**
       * Verify-only: select a node by id (or null to deselect) without
       * clicking its React Flow DOM element — NodeEditorPanel's `fitView`
       * only runs once at mount, so a node added later in a long verify
       * script can sit outside the panel's current pan/zoom, making a real
       * click flaky/hanging (round-7's overlay-auto-clear repro needs to
       * select an ARBITRARY node deterministically).
       */
      selectNode(id: string | null): void;
      /** Node bypass toggle (Resolve calls this "mute") — verify-only convenience, drives the exact same store action as plain `m`/the node body's bypass button. */
      toggleNodeDisabled(nodeId: string): void;
      /** Set once a exportSelectedOutputs batch completes — file count + the paths written. */
      exportBatchState(): { count: number; paths: string[] } | null;
      /** Current `<userData>/settings.json` state (loaded at boot / after any settingsUpdate). */
      settingsState(): Settings;
      /** Merge `partial` into settings via IPC (mirrors the store action). */
      updateSettings(partial: Partial<Settings>): Promise<void>;
      canvasView(): ViewportState & { dpr: number };
      wbState(): { asShot: { temp: number; tint: number }; mccamyCct: number };
      /** Raw camXyz/rgbCam matrices behind the current photo's WbModel (docs/research/lr-base-gap.md's DCP work reads these off refreshDcpProfile/refreshAcrLook already; additive, test-surface only, for reproducing the SAME continuous renderDcpPixel evaluation those use). null when the decoder didn't expose either. */
      wbMatricesState(): { camXyz: number[][]; rgbCam: number[][] | null } | null;
      setToneCurvePoints(nodeId: string, channel: 'rgb' | 'r' | 'g' | 'b', points: [number, number][]): void;
      /** DCP camera-profile mode (docs/brief-bank/dcp-double-tone-fix.md) — drives the SAME store actions the inspector's source select / file picker do. */
      setDevelopProfileSource(nodeId: string, source: 'builtin' | 'dcp'): void;
      /** Verify-only wrapper around appStore's setDevelopBaseTone (a string enum — can't ride updateNodeParam's numeric `value`). */
      setDevelopBaseTone(nodeId: string, baseTone: BaseToneId): void;
      setDevelopProfileDcpPath(nodeId: string, dcpPath: string): void;
      /** DCP bake status + rev (`dcpProfileRev` ticks once each bake lands) — verify waits on this before asserting the tone-curve flatten. */
      dcpProfileState(): { status: string; error: string | null; rev: number };
      /** "Adobe Color (local)" bake status + rev (`acrLookRev` ticks once each refreshAcrLook settles — same shape as dcpProfileState, mirrors its own separate status machine) — additive, test-surface only (stage base-4 diagnostic harness, docs/research/lr-base-gap.md). */
      acrLookProfileState(): { status: string; error: string | null; rev: number; available: boolean };
      histogramState(): import('../engine/gpu/graphRenderer').HistogramData | null;
      historyState(): { past: number; future: number };
      /** Global undo (docs/brief-bank/global-undo.md): the full stack, kind/label/target only — deliberately no GraphDoc payloads (keep this small enough to serialize over page.evaluate). `target` is null only for a batch entry (`sync`, which carries `targets` instead) — every other kind, including `arrange`, carries a single photo-path `target` like `photo-edit`/`rating`/`flag`; `targets` is null for every non-batch kind. */
      undoStackState(): {
        undo: { kind: string; label: string; target: string | null; targets: string[] | null }[];
        redo: { kind: string; label: string; target: string | null; targets: string[] | null }[];
      };
      /** Verify-only convenience: drives the SAME store action ⌘Z/the toolbar button do. */
      undo(): Promise<void>;
      /** Verify-only convenience: drives the SAME store action ⌘⇧Z/the toolbar button do. */
      redo(): Promise<void>;
      /**
       * Multi-select (docs/brief-bank/multi-select-sync.md): the PRIMARY
       * (whichever photo is open — `imagePath`) plus the SECONDARY-selected
       * paths (`filmstripSelection`, never including the primary itself).
       */
      filmstripSelectionState(): { primary: string | null; secondary: string[] };
      /** Verify-only convenience: drives the ⌘/⇧-click selection machinery directly — replaces the SECONDARY selection wholesale (see appStore.ts's setFilmstripSelection doc comment; `imagePath` is filtered out automatically). */
      setFilmstripSelection(paths: string[]): void;
      /** "Apply to selection" (docs/brief-bank/apply-preset-to-selection.md): drives the SAME store action PresetsMenu's "apply to selection" button does — applies preset `slug` to the primary + every secondary-selected look, one batch undo entry. */
      applyPresetToSelection(slug: string): Promise<void>;
      /** "Remove from project" (UX pack round 2, item C) — drives the SAME store action the ⌫/Delete key and a cell's context-menu item do. */
      removeFromProject(paths: string[]): Promise<void>;
      setGeometry(geo: GeometryParams): void;
      geometryState(): GeometryParams;
      setLens(lens: LensParams): void;
      lensState(): LensParams;
      /** Sony embedded lens-profile (task #34): the parsed splines on the current image + the doc's enabled flag. */
      lensProfileState(): {
        hasProfile: boolean;
        enabled: boolean;
        distortion: number[] | null;
        caRed: number[] | null;
        caBlue: number[] | null;
        vignette: number[] | null;
      };
      outputDims(): { width: number; height: number } | null;
      /** WB eyedropper solver unit check: solves + applies gains to `rgb`, using the live per-image wbModel. */
      wbSolveCheck(rgb: [number, number, number]): {
        temp: number;
        tint: number;
        result: [number, number, number];
        resultEncoded: [number, number, number];
      };
      scopeState(): {
        mode: string;
        samples: { cols: number; rows: number; length: number; meanLuma: number } | null;
      };
      setScopeMode(mode: 'histogram' | 'waveform' | 'parade' | 'vectorscope'): void;
      /** Live GPU-resource counters + cache sizes from the GraphRenderer (perf-probe diagnostics; bridged to the render worker). */
      rendererStats(): Promise<import('../engine/gpu/graphRenderer').RendererStats | null>;
      /** Heap + renderer snapshot in one call, for scripts/perf-probe.mjs's per-batch sampling. */
      perfProbe(): Promise<{
        heapUsed: number | null;
        rendererStats: import('../engine/gpu/graphRenderer').RendererStats | null;
      }>;
      /** Verify-only: GPU histogram compute restricted to a crop rect (scripts/verify-ms10-histogram.mjs). */
      statsCrop(
        x0: number,
        y0: number,
        w: number,
        h: number
      ): Promise<import('../engine/gpu/graphRenderer').HistogramData | null>;
      /** Verify-only: raw encoded RGBA bytes of a crop rect, for cross-checking statsCrop() in JS. */
      encodedCropForVerify(x0: number, y0: number, w: number, h: number): Promise<number[] | null>;
      /** Mask node params (masks milestone); `nodeId` defaults to the currently selected node. Null when that node isn't kind 'mask'. */
      maskState(nodeId?: string): MaskParams | null;
      /** Replace shapes[0] of a mask node — one undo entry (verify-only convenience; the UI drag handles use the store action directly). */
      setMaskShape(nodeId: string, shape: MaskShape): void;
      /** Per-output export setting overrides (per-output export settings design note) — one undo entry (verify-only convenience; mirrors setMaskShape's pattern). `{}` clears every override back to "inherit". */
      setExportOverrides(nodeId: string, overrides: ExportOverrides): void;
      /** Spots node params (spot removal, task #50); `nodeId` defaults to the currently selected node. Null when that node isn't kind 'spots'. */
      spotsState(nodeId?: string): SpotsParams | null;
      /** Wholesale-replace a spots node's list — one undo entry (verify-only convenience; mirrors setMaskShape's pattern). */
      setSpots(nodeId: string, spots: Spot[]): void;
      /** Verify-only: commit one spot (anchor-space dst/src centers, anchor radius) via the store's commitSpot — creates the active chain's spots node if absent, exactly like a canvas spot drag. */
      commitSpot(dst: { x: number; y: number }, src: { x: number; y: number }, radius: number): void;
      /** The active chain's spots node id (see appStore.ts's findActiveSpotsNodeId), or null when none exists yet. */
      activeSpotsNodeId(): string | null;
      /** Spot-mode UI state: tool toggle, current brush radius, selected index, and any cap notice. */
      spotState(): { mode: boolean; brushRadius: number; selectedIndex: number | null; capNotice: string | null };
      /** Verify-only convenience: set the brush radius directly (bypasses the slider's UI range so scripts can dial in a "generous" radius). */
      setSpotBrushRadius(radius: number): void;
      /** Image node (composite/mask-by-another-file feature): `nodeId` defaults to the currently selected node. Null when that node isn't kind 'image'. */
      imageNodeState(nodeId?: string): { path: string; missing: boolean } | null;
      /** Verify-only: set an image node's referenced-file path — one undo entry (bypasses the Inspector's native "Choose…" dialog). */
      setImagePath(nodeId: string, path: string): void;
      /** Verify-only render-worker-cache check: how many times imageNodeSource.ts has actually decoded (cache misses only) — see its own doc comment. */
      imageNodeDecodeCount(): number;
      /** LUT import node (docs/brief-bank/lut-import-node.md): `nodeId` defaults to the currently selected node. Null when that node isn't kind 'lut'. */
      lutNodeState(nodeId?: string): { path: string; inputSpace: 'srgb' | 'rec709'; amount: number; missing: boolean } | null;
      /** Verify-only: set a LUT node's referenced-file path — one undo entry (bypasses the Inspector's native "Choose…" dialog). */
      setLutPath(nodeId: string, path: string): void;
      /** Verify-only: set a LUT node's amount — one undo entry. */
      setLutAmount(nodeId: string, amount: number): void;
      /** Verify-only: set a LUT node's input-space selector. */
      setLutInputSpace(nodeId: string, inputSpace: 'srgb' | 'rec709'): void;
      /** Verify-only load-cache check: how many times lutSource.ts has actually attempted a parse (cache misses only) — see its own doc comment. */
      lutSourceDecodeCount(): number;
      /** Local-adaptive tone node (docs/research/local-adaptive-tone.md, stage 1): `nodeId` defaults to the currently selected node. Null when that node isn't kind 'localtone'. */
      localToneNodeState(nodeId?: string): { shadows: number; highlights: number; clarity: number; sigmaR: number; amount: number } | null;
      /** Verify-only: merge a partial params patch into a localtone node — one undo entry (bypasses the Inspector's sliders). */
      setLocalToneParams(nodeId: string, patch: Partial<{ shadows: number; highlights: number; clarity: number; sigmaR: number; amount: number }>): void;
      /** External-tool hook node (task #41): `nodeId` defaults to the currently selected node. Null when that node isn't kind 'external'. */
      externalNodeState(
        nodeId?: string
      ): { command: string; encoded: boolean; needsConfirm: string | null; error: string | null } | null;
      /** Verify-only: set an external node's command template — one undo entry (bypasses the Inspector's text input). */
      setExternalCommand(nodeId: string, command: string): void;
      /** Verify-only: toggle an external node's encoded/linear color-boundary mode. */
      setExternalEncoded(nodeId: string, encoded: boolean): void;
      /** Verify-only: click-equivalent of the Inspector's "Run external tool" confirm button. */
      confirmExternalNode(nodeId: string): void;
      /** Verify-only: real subprocess spawn count this session (main process — see externalTool.ts). */
      externalToolSpawnCount(): Promise<number>;
      /** In-engine ML denoise (denoise v2, stage 1): `nodeId` defaults to the currently selected node. Null when that node isn't kind 'denoise'. */
      denoiseNodeState(
        nodeId?: string
      ): { strength: number; needsConsent: boolean; error: string | null; running: boolean } | null;
      /** Verify-only: set a denoise node's strength — one undo entry (bypasses the Inspector's slider). */
      setDenoiseStrength(nodeId: string, strength: number): void;
      /** Verify-only: click-equivalent of the Inspector's "Download denoise model" consent button. */
      consentDenoiseModel(nodeId: string): Promise<void>;
      /** Verify-only: real ORT inference run count this session (main process — see denoise.ts). */
      denoiseRunCount(): Promise<number>;
      /** Verify-only: cumulative count of render() calls posted to the render worker — used to prove a node drag doesn't re-post per mouse-move (#pointer-drag-lag). */
      renderPostCount(): number;
      /** Verify-only: the flicker-fix reveal gate's state (presented/target gens, whether a switch is currently pending, + suppressed-reveal count) — see CanvasView.tsx's revealGenRef doc comment. */
      flickerGateState(): { presented: number; reveal: number; pendingSwitch: boolean; suppressedRevealCount: number };
      /** Develop presets (task #37): `<userData>/presets/*.json` summaries currently in the store. */
      presetsState(): import('../../../shared/ipc').PresetSummary[];
      /** Save the current graph as a preset named `name` (mirrors PresetsMenu's "Save"); `families` scopes it (FamilyScopeDialog's checked ids) — omitted = the historical whole-look shape. */
      savePreset(name: string, families?: PresetFamilyId[]): Promise<void>;
      /** Apply a saved preset by slug (mirrors PresetsMenu's "Apply") — one undo entry. */
      applyPreset(slug: string): Promise<void>;
      /** Delete a saved preset by slug (mirrors PresetsMenu's "Delete"). */
      deletePreset(slug: string): Promise<void>;
      /** Selected output node id (virtual-copy.md) — appStore.ts's activeOutputId; null = the doc's first output (activeOutputNode's own fallback rule). */
      activeOutputIdState(): string | null;
      /** Linked looks (docs/brief-bank/linked-looks-stage-b.md): `<projectDir>/shared-looks/*.json` summaries currently in the store. */
      sharedLooksState(): import('../../../shared/ipc').PresetSummary[];
      /** Create a shared look from the current photo's checked develop families, then link the photo to it (mirrors the "Create shared look" button). */
      createSharedLook(name: string, families: PresetFamilyId[]): Promise<void>;
      /** Link `targets` (photo paths) to shared look `slug` (mirrors "共通ルックを使う"). */
      linkPhotosToLook(targets: string[], slug: string): Promise<void>;
      /** Revert one develop family on `nodeId` to the shared look it's linked to (mirrors "共通ルックに合わせる"). */
      revertFamilyToLook(nodeId: string, family: PresetFamilyId): Promise<void>;
      /** Revert every offered family on `nodeId` to the shared look (mirrors "共通ルックにリセット"). */
      resetAllFamiliesToLook(nodeId: string): Promise<void>;
      /** Strip link metadata from `nodeId`, values untouched (mirrors "共通ルックから外す"). */
      unlinkLook(nodeId: string): Promise<void>;
      /** Delete a shared look's file; strips `link` from every follower across the project (mirrors the shared-look list's Delete button). */
      deleteSharedLook(slug: string): Promise<void>;
      /** The open photo's linked Develop node, scoped to the active chain (linked-looks-stage-c.md) — null when not ready or the active chain has no linked Develop. */
      activeLinkedDevelopNode(): import('../engine/graph/graphDoc').GraphNode | null;
      /** Publish checked develop families from the open photo's linked Develop node into the shared look, then re-materialize every follower (mirrors "この写真の調整を共通ルックに反映"). */
      publishToSharedLook(families: PresetFamilyId[]): Promise<void>;
      /**
       * Linked-look badge state for `nodeId` (defaults to the current
       * selection) — null when it isn't a Develop node or carries no `link`.
       * `forked` lists the OFFERED families (the look's own `includes`,
       * develop-only) currently NOT in `follows` — the badge state
       * verify-linkedlooks.mjs queries directly, per the brief's "badge
       * state queryable via __debug".
       */
      developLinkState(nodeId?: string): Promise<{
        look: string;
        follows: string[];
        forked: string[];
        materializedFrom: string;
      } | null>;
      /** Repair sheets (linked-looks-stage-f.md): `<projectDir>/repair-sheets/*.json` summaries in the store. */
      repairSheetsState(): import('../../../shared/ipc').PresetSummary[];
      /** The current project-level notice banner (success/error + message), or null — used to assert repair-sheet per-target skip/refusal lines. */
      projectNoticeState(): { kind: 'success' | 'error'; message: string } | null;
      /** The open photo's decode readout window + orientation — `readoutOrigin` is null for JPEG / a RAW with no camera crop. Null when no image is ready. */
      imageReadoutState(): { fullWidth: number; fullHeight: number; flip: number; readoutOrigin: { x: number; y: number } | null } | null;
      /** Save the open photo's current spots as a sheet named `name` (mirrors "ゴミ取りセットを保存") — sensor-px, RAW-only. */
      saveRepairSheet(name: string): Promise<void>;
      /** Apply a repair sheet by slug to the filmstrip selection (mirrors "ゴミ取りセットを適用") — one batch undo entry. */
      applyRepairSheet(slug: string): Promise<void>;
      /** Delete a repair sheet's file by slug (mirrors the sheet list's Delete button) — no undo. */
      deleteRepairSheet(slug: string): Promise<void>;
    };
  }
}

/**
 * The exit color transform, mirroring the ENCODE_SHADER matrix exactly (same
 * row order, so GPU f32 and CPU f64 agree well within the 1/255 parity bound):
 * linear Rec.2020 working color → linear sRGB. srgbEncode then clamps to
 * [0,1] — the gamut clip lives at the exit.
 */
/**
 * Referentially-stable projection of a GraphDoc onto the fields buildPlan (and
 * the GPU pass) actually consume. Node `position` is layout-only (graphDoc.ts
 * — buildPlan never reads it) and used only by NodeEditorPanel/serialization,
 * so a position-only edit (dragging a node, or the one commit at drag end —
 * see NodeEditorPanel.tsx's local drag state) must not change the object this
 * hook returns. That keeps it safe to key the render effect below on this
 * value instead of the raw store `graph`: a drag no longer re-posts the same
 * plan to the render worker on every move, or even once at drop.
 */
function usePlanDoc(doc: GraphDoc): GraphDoc {
  const stableRef = useRef(doc);
  const keyRef = useRef<string>('');
  const key = JSON.stringify(doc.nodes.map(({ position: _position, ...rest }) => rest)) + '|' + JSON.stringify(doc.edges);
  if (key !== keyRef.current) {
    keyRef.current = key;
    stableRef.current = doc;
  }
  return stableRef.current;
}

/**
 * Compare view (compare pack): backing-store resolution of the compare pane
 * relative to outputDims. 1 = full-res double render (same cost as the main
 * pane); 0.5 halves the compare pane's pixel count when a full-res double
 * render measurably lags slider drags (see this file's compare-render effect
 * and the report's perf finding — CSS size still matches outputDims exactly,
 * so the browser just upsamples a softer image; the fit/pan/zoom MATH is
 * untouched either way).
 */
const COMPARE_PANE_SCALE = 1;

/** Height (px) of the two-row crop bar, until CropOverlay reports the measured one. */
const CROP_BAR_HEIGHT = 57;

/**
 * What crop mode keeps free besides that height: the bar's 10px bottom offset
 * plus 56px for the corner rotate zones. A zone reaches 62px below the rect
 * (canvas.css: centre 41px out + half of 42px) but is drawn at the view's
 * scale, so 56px covers it up to a fit scale of 0.9.
 */
const CROP_BAR_CLEARANCE = 66;

/** Long-edge target (px) for every node-graph thumbnail (per-node-preview pack, tier 1) — a UE-material-editor-style ~64px preview, cheap at this size (see graphRenderer.ts's THUMBNAIL_SHADER). */
const NODE_THUMBNAIL_LONG_EDGE = 64;
/** Debounce (ms) after the LAST render before thumbnails refresh — never per-slider-tick (see this file's thumbnail-timer effect below). */
const NODE_THUMBNAIL_DEBOUNCE_MS = 300;

function workToSrgb(rgb: readonly [number, number, number]): [number, number, number] {
  const [r, g, b] = rgb;
  return [
    WORK_TO_SRGB[0][0] * r + WORK_TO_SRGB[0][1] * g + WORK_TO_SRGB[0][2] * b,
    WORK_TO_SRGB[1][0] * r + WORK_TO_SRGB[1][1] * g + WORK_TO_SRGB[1][2] * b,
    WORK_TO_SRGB[2][0] * r + WORK_TO_SRGB[2][1] * g + WORK_TO_SRGB[2][2] * b,
  ];
}

/**
 * Preview area. Milestone 4: the GraphDoc op chain runs as WebGPU passes over
 * the linear preview, ending in the exit encode (Rec.2020→sRGB + sRGB curve).
 * The verify harness compares the GPU readback against cpuReferenceMean(),
 * which executes the same chain on the CPU via the op registry's reference
 * implementations and the same exit transform.
 */
export function CanvasView() {
  const t = useText('canvas');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const clientRef = useRef<RenderWorkerClient | null>(null);
  // Compare view (compare pack): the SECOND pane's canvas — see renderWorker.ts
  // for why it's a second GraphRenderer in the SAME worker, not a second
  // Worker. Its container is deliberately NOT wired to useCanvasViewport: the
  // brief's "events bind once" — pan/zoom listeners stay on `containerRef`
  // only, and `view` (below) is applied to BOTH canvases' transforms.
  const compareCanvasRef = useRef<HTMLCanvasElement>(null);
  const lastImageRef = useRef<unknown>(null);
  /** The main surface has presented a frame since its client was created (see the error handler below). */
  const framePresentedRef = useRef(false);
  // --- Flicker fix (NG investigation, 2026-07-17: "A flashes back mid-switch") ---
  //
  // Repro (confirmed with timestamped instrumentation before this fix):
  // openImageByPath's final `set()` flips imageStatus to 'ready' with the NEW
  // image the INSTANT its own async work (readFile/loadImage/sidecar) resolves
  // — a synchronous store commit. overlayVisible below used to be driven by
  // imageStatus alone, so the very next paint un-hides `.canvas-viewport`,
  // exposing the transferred <canvas> element's CURRENT backing store — which
  // still shows whatever the render WORKER last actually drew (the OLD
  // image), because the worker's own round trip for the new image (postMessage
  // hop + setImage's texture upload + setGraph + render()'s device.queue.submit)
  // hasn't completed yet. The result: the embedded preview (B) shows first
  // during 'loading', then A's stale frame reappears for a beat the moment
  // 'ready' lands, then B's real render finally overwrites it — exactly the
  // "B briefly → A flashes back → B settles" hand-test report.
  //
  // Fix, v1 (INSUFFICIENT — caught by the pool-contention run of
  // verify-view.mjs, kept here as a note so nobody reintroduces it): gating
  // the reveal on `presentedGen < revealGenRef.current`, where BOTH were only
  // ever updated inside the image-switch EFFECT, still had a one-commit hole.
  // React runs effects strictly AFTER the render that triggers them commits
  // and paints; the render that flips `imageStatus` to 'ready' (image now B)
  // computes `overlayVisible` using whatever `revealGenRef.current` a PRIOR,
  // already-satisfied switch left behind — the CURRENT switch's own effect
  // hasn't run yet to arm a new, not-yet-satisfied threshold. On an idle
  // machine that render→commit→effect sequence completes faster than
  // anything can observe it; under real contention (three pooled Electron
  // instances) it doesn't, and the container got revealed on that first
  // 'ready' commit against a stale, already-satisfied threshold — B's own
  // frame still hadn't presented.
  //
  // Fix, v2 (this one): arm the gate SYNCHRONOUSLY DURING RENDER, not in an
  // effect, so the very commit that flips `imageStatus` to 'ready' already
  // sees it active — the documented React pattern for "adjust state when a
  // prop changes, before this render commits" (comparing against a ref in the
  // render body, calling setState immediately if it differs — see
  // `pendingSwitch` below, armed near `overlayVisible`). `revealGenRef` (armed
  // to Number.MAX_SAFE_INTEGER the instant a switch is detected, so a stale
  // in-flight 'framePresented' from the OLD image can never satisfy it before
  // the real target is known) is then given its REAL value by the ordinary
  // image-switch effect once it actually posts the new image's render() call.
  // `pendingSwitch` itself is only ever cleared by the 'framePresented'
  // handler once `gen >= revealGenRef.current` — never derived at render
  // time — so there is no window where a re-render could reveal the
  // container against a threshold that hasn't been reached yet.
  //
  // `suppressedRevealCountRef` is verify-only bookkeeping (see
  // __debug.flickerGateState below) — it never gates anything itself.
  const revealGenRef = useRef(0);
  // Render-owned "have we already reacted to this `image` reference" check —
  // separate from `lastImageRef` (effect-owned, decides whether to call
  // client.setImage/render) precisely because the two must fire at DIFFERENT
  // times: this one arms `pendingSwitch` synchronously during render (see
  // the arm site near `overlayVisible`); `lastImageRef` still gates the
  // effect's own imperative work below.
  const revealCheckImageRef = useRef<unknown>(null);
  const [pendingSwitch, setPendingSwitch] = useState(false);
  // Mirrors `pendingSwitch` for the __debug getter below (same reasoning as
  // presentedGenRef just below: that getter lives inside a mount-only
  // effect and would otherwise close over whatever `pendingSwitch` was AT
  // MOUNT TIME — always false — forever).
  const pendingSwitchRef = useRef(false);
  // The highest gen the worker has confirmed presented — a REF, not state:
  // nothing needs a re-render just because this changed (pendingSwitch's own
  // setState already triggers the one re-render that matters, right when it
  // clears). A state variable here would force a re-render on every single
  // rendered frame, including ordinary slider edits that have nothing to do
  // with a switch — exactly the per-drag-frame re-render cost
  // renderPostCount's own doc comment (#pointer-drag-lag) already flags as a
  // fragile spot elsewhere in this file. Read by the __debug getter below.
  const presentedGenRef = useRef(0);
  const suppressedRevealCountRef = useRef(0);
  // Async GPU failures (device loss etc.) live in the store (see task
  // #45/worker-error-surfacing) so the render worker's out-of-band 'error'
  // message reaches the UI the same way a pre-worker GraphRenderer rejection
  // used to — this component just reads it, same as any other store field.
  const gpuError = useAppStore((s) => s.gpuError);
  const setGpuError = useAppStore((s) => s.setGpuError);
  const imageStatus = useAppStore((s) => s.imageStatus);
  // Round-12 fix pack item 3: reloadImageForSettings' own re-decode feedback
  // — see appStore.ts's settingsReloading doc comment for why this can't
  // just reuse imageStatus==='loading' (that would hide the canvas via
  // overlayVisible, which a settings re-decode must not do).
  const settingsReloading = useAppStore((s) => s.settingsReloading);
  const image = useAppStore((s) => s.image);
  const openingPreview = useAppStore((s) => s.openingPreview);
  // Decode-completion flash fix (UX pack round 2, item F — "photo blanks for
  // an instant then reappears"): the embedded-preview overlay used to be
  // gated on `imageStatus==='loading'` alone, but openImageByPath's SUCCESS
  // commit clears `openingPreview` in the SAME synchronous set() that flips
  // `imageStatus` to 'ready' — one or more render/present round trips BEFORE
  // `pendingSwitch` itself actually clears (see the flicker-fix block below).
  // Result: for that whole gap, `overlayVisible` correctly keeps
  // `.canvas-viewport` hidden (no stale OLD frame), but the preview overlay
  // ALSO isn't rendered any more (imageStatus is already 'ready') — nothing
  // paints at all, the reported blank/background flash. Freeze the last
  // non-null `openingPreview` here and keep showing it through the SAME
  // `pendingSwitch` gate the canvas itself waits on (see the render-time
  // logic near `overlayVisible` below), resetting only when a genuinely NEW
  // photo starts opening (tracked by `imagePath`, which changes at the very
  // TOP of a switch — well before `image`/`openingPreview` do, so this can't
  // reuse `revealCheckImageRef`'s own image-based check without wiping the
  // value it exists to preserve).
  const frozenOpeningPreviewRef = useRef<typeof openingPreview>(null);
  const lastPreviewPathRef = useRef<string | null>(null);
  /** A frozen preview's URL the render body just decided is no longer needed — released by the effect below (never revoked inline during render, which must stay pure). */
  const urlToReleaseRef = useRef<string | null>(null);
  const imageError = useAppStore((s) => s.imageError);
  const graph = useAppStore((s) => s.graph);
  const fileName = useAppStore((s) => s.fileName);
  // Inspect mode (per-node-preview pack, tier 2) — see appStore.ts's
  // inspectNodeId doc comment for the compareMode exclusivity rule.
  const inspectNodeId = useAppStore((s) => s.inspectNodeId);
  const setInspectNode = useAppStore((s) => s.setInspectNode);
  // LR-style preset hover preview (round-7 UX pack G §4): a transient look
  // that overrides the RENDER only — everything else in this component
  // (selection, mask/spot overlays, the node editor's own reads of `graph`)
  // stays bound to the real `graph` below; only graphForBuild substitutes
  // this in, and only at the top of its derivation (before cropMode's own
  // override) — see graphForBuild's assignment.
  const previewLook = useAppStore((s) => s.previewLook);
  const shaderRev = useAppStore((s) => s.shaderRev);
  // Image node (composite/mask-by-another-file feature): imagePath is the
  // main image's own path, used only to derive the SIDECAR directory a
  // relative image-node path resolves against (see imageNode.ts's
  // resolveImagePath) — imageNodeRev is the shaderRev-style "an async
  // decode settled, re-render" bump (see appStore.ts's doc comment).
  const imagePath = useAppStore((s) => s.imagePath);
  const imageNodeRev = useAppStore((s) => s.imageNodeRev);
  const bumpImageNodeRev = useAppStore((s) => s.bumpImageNodeRev);
  // External-tool hook node (task #41): bumped when a round trip settles or a
  // cached result becomes ready with no run needed — same "re-run this
  // effect so client.render() reposts and the fresh texture shows up" role
  // as imageNodeRev above.
  const externalNodeRev = useAppStore((s) => s.externalNodeRev);
  // In-engine ML denoise (denoise v2, stage 1): same "re-run this effect so
  // client.render() reposts and the fresh texture shows up" role as
  // externalNodeRev/imageNodeRev above.
  const denoiseNodeRev = useAppStore((s) => s.denoiseNodeRev);
  // DCP camera-profile mode (docs/brief-bank/dcp-profile.md): the baked DCP
  // lattice is mirrored into the render worker OUTSIDE this effect (appStore's
  // refreshDcpProfile — baking needs file IO, this effect must stay
  // synchronous) — dcpProfileRev is what makes this effect re-run and repost
  // 'render' once a bake actually lands, same role as the three revs above.
  const dcpProfileRev = useAppStore((s) => s.dcpProfileRev);
  // LUT import node (docs/brief-bank/lut-import-node.md): same "an async
  // load settled, re-render" role as imageNodeRev/externalNodeRev/
  // denoiseNodeRev above — lutSource.ts's load is fire-and-forget from this
  // effect's own point of view.
  const lutNodeRev = useAppStore((s) => s.lutNodeRev);
  const bumpLutNodeRev = useAppStore((s) => s.bumpLutNodeRev);
  const setLutNodeMissing = useAppStore((s) => s.setLutNodeMissing);
  const setImageNodeMissing = useAppStore((s) => s.setImageNodeMissing);
  const wbModel = useAppStore((s) => s.wbModel);
  const showBefore = useAppStore((s) => s.showBefore);
  const grayscaleView = useAppStore((s) => s.grayscaleView);
  const toggleBefore = useAppStore((s) => s.toggleBefore);
  const toggleGrayscaleView = useAppStore((s) => s.toggleGrayscaleView);
  const compareMode = useAppStore((s) => s.compareMode);
  const compareOutputId = useAppStore((s) => s.compareOutputId);
  const compareLayout = useCompareViewStore((s) => s.layout);
  const wipePosition = useCompareViewStore((s) => s.wipePosition);
  const proof = useProofViewStore((s) => s.proof);
  // Sidecar visual diff's "Compare visually" (git-native completion brief
  // §1): a transient whole-graph override for pane B — see appStore.ts's
  // compareDocOverride doc comment. Takes priority over the ordinary
  // compareOutputId-based Mode B selection below whenever set.
  const compareDocOverride = useAppStore((s) => s.compareDocOverride);
  const cropMode = useAppStore((s) => s.cropMode);
  const wbPicking = useAppStore((s) => s.wbPicking);
  const setWbPicking = useAppStore((s) => s.setWbPicking);
  const colorKeyPicking = useAppStore((s) => s.colorKeyPicking);
  const setColorKeyPicking = useAppStore((s) => s.setColorKeyPicking);
  const maskDrawMode = useAppStore((s) => s.maskDrawMode);
  const setMaskDrawMode = useAppStore((s) => s.setMaskDrawMode);
  const spotMode = useAppStore((s) => s.spotMode);
  const setSpotMode = useAppStore((s) => s.setSpotMode);
  const spotBrushRadius = useAppStore((s) => s.spotBrushRadius);
  const commitSpot = useAppStore((s) => s.commitSpot);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const activeOutputId = useAppStore((s) => s.activeOutputId);
  const maskOverlay = useAppStore((s) => s.maskOverlay);
  const selectedNode = graph.nodes.find((n) => n.id === selectedNodeId);
  const selectedMaskNode = selectedNode?.kind === MASK_KIND ? selectedNode : undefined;
  // Inspect mode (per-node-preview pack, tier 2) badge label — nodeName is
  // the SAME helper NodeEditorPanel's node bodies use, so the two never say
  // different things about the same node.
  const inspectedNode = inspectNodeId ? graph.nodes.find((n) => n.id === inspectNodeId) : undefined;
  // The active chain's spots node (appStore.ts's findActiveSpotsNodeId) —
  // NOT simply selectedNode: spot mode edits/shows that chain's spots
  // regardless of whatever else happens to be selected in the node editor.
  const activeSpotsNodeId = spotMode ? findActiveSpotsNodeId(graph, activeOutputId) : null;
  const activeSpotsNode = graph.nodes.find((n) => n.id === activeSpotsNodeId);
  // Mask/spot coords live in ANCHOR space (anchorSpace.ts): the committed
  // (real) input-node geometry + the decoded image's ORIENTED dims are what
  // the overlays and canvas gestures convert against. Overlays/gestures only
  // ever run OUTSIDE crop mode (the modal tools are mutually exclusive), so
  // this uses the true geometry — not cropMode's crop-suppressed graphForBuild.
  const inputGeometry = graph.nodes.find((n) => n.kind === 'input')?.geometry ?? defaultGeometryParams();
  const anchorDims = image
    ? orientedDims(image.width, image.height, inputGeometry.orientation ?? defaultGeometryOrientation())
    : null;
  // Preset hover preview (UX pack G §4) substitutes in at the TOP of this
  // derivation — before cropMode's own override below — so a preview during
  // crop mode (edge case; the two tools aren't normally used together) still
  // gets the crop-suppressed full-frame treatment same as the real graph
  // would. previewLook already carries the CURRENT geometry (setPreviewLook
  // merges it in — see appStore.ts), so this substitution alone never changes
  // outputDims.
  const previewBase = previewLook ?? graph;
  // Crop mode previews the FULL (uncropped) straightened frame — the overlay
  // lets you re-adjust the crop rect against the whole image — so force crop
  // back to identity for RENDERING only; the true crop committed in the graph
  // is untouched and takes over once cropMode exits (Done). Angle,
  // orientation AND perspective stay live so straighten/rotate/flip/keystone
  // are visible while cropping.
  const graphForBuild =
    cropMode && image
      ? {
          ...previewBase,
          nodes: previewBase.nodes.map((n) =>
            n.kind === 'input'
              ? {
                  ...n,
                  geometry: {
                    crop: { x: 0, y: 0, w: 1, h: 1 },
                    angle: n.geometry?.angle ?? 0,
                    orientation: n.geometry?.orientation ?? defaultGeometryOrientation(),
                    perspective: n.geometry?.perspective ?? defaultGeometryPerspective(),
                  },
                }
              : n
          ),
        }
      : previewBase;
  // Output dims (post-crop) computed SYNCHRONOUSLY from store state — the
  // canvas/viewport must not wait on the GPU renderer's async setGraph()
  // round-trip to know its own size, or fit-to-view would race it (see ms9).
  // A ref-memoized value keeps the object referentially stable across
  // unrelated re-renders, so fit-to-view only re-runs when the size actually
  // changes.
  const outputDimsRef = useRef<{ width: number; height: number } | null>(null);
  const rawOutputDims = image ? computeOutputDims(image.width, image.height, graphForBuild) : null;
  if (!rawOutputDims) {
    outputDimsRef.current = null;
  } else if (
    !outputDimsRef.current ||
    outputDimsRef.current.width !== rawOutputDims.width ||
    outputDimsRef.current.height !== rawOutputDims.height
  ) {
    outputDimsRef.current = rawOutputDims;
  }
  const outputDims = outputDimsRef.current;
  // Position-only edits (node drags) must never cause a re-render-and-post to
  // the worker — buildPlan ignores position entirely, so reposting the exact
  // same plan is wasted GPU work (and was the root cause of the drag-lag bug:
  // see NodeEditorPanel.tsx). planDoc keeps the SAME reference across such
  // edits; it — not graphForBuild directly — drives the render effect below.
  const planDoc = usePlanDoc(graphForBuild);
  const [cropBarHeight, setCropBarHeight] = useState(CROP_BAR_HEIGHT);
  const { view, fit, fitAnimated, oneToOne, setViewFree } = useCanvasViewport(
    containerRef,
    outputDims,
    wbPicking || colorKeyPicking || maskDrawMode !== null || spotMode,
    spotMode, // spot mode repurposes the wheel to adjust brush radius (see the dedicated wheel listener below)
    // Crop mode reserves the floating .crop-controls bar's footprint PLUS
    // the rotate-zone overhang — a bottom-edge crop's S handles AND its
    // SE/SW rotate zones must both clear the bar's higher-z hit area
    // (verify-crop caught each in turn: first the SE ratio-lock handle at
    // 56px of inset, then the SE rotate zone once the smaller image put it
    // inside the bar's horizontal span). The bar's height is measured, since
    // its rows wrap on a narrow canvas.
    cropMode ? cropBarHeight + CROP_BAR_CLEARANCE : 0
  );
  const viewRef = useRef(view);
  viewRef.current = view;
  const statsTimerRef = useRef<number | undefined>(undefined);
  /** Per-node-preview pack (tier 1): the 300ms post-render debounce timer — see the thumbnail-refresh block in the render effect below. */
  const thumbTimerRef = useRef<number | undefined>(undefined);
  const scopeMode = useAppStore((s) => s.scopeMode);

  // Space's animated fit (UX pack G §2): register this mount's fitAnimated
  // with the store so App.tsx's window-level Space handler can reach it —
  // same "component-local imperative thing, store-reachable" pattern as
  // setRenderer below. Cleared on unmount so a stale closure never lingers
  // after the canvas goes away.
  useEffect(() => {
    useAppStore.getState().setViewportFitAnimated(fitAnimated);
    return () => useAppStore.getState().setViewportFitAnimated(null);
  }, [fitAnimated]);

  // Spot mode (task #50; round-10 fix pack item 7 adds the `[`/`]` alias +
  // the transient readout below): the plain wheel gesture adjusts the brush
  // radius instead of zooming (useCanvasViewport's own onWheel opts out via
  // suppressWheelZoom above — both listeners sit on the SAME container
  // element, so no propagation trickery is needed, just checking spotMode
  // fresh from the store on every event so this effect never needs to
  // re-register when the mode flips).
  //
  // Round-13 fix pack item 1 (reverses round-5): wheel and `[`/`]` ALWAYS
  // adjust the next-spot BRUSH radius, regardless of selection — LR's own
  // split. Resizing an already-placed spot is a SpotOverlay-only affordance
  // (the rim-handle drag and the "Spot radius" slider), which stays
  // selection-aware; these transient gestures never touch `spots[i].radius`,
  // so there's no per-spot undo entry to coalesce here (brushRadius is UI
  // state, not part of the graph).
  // Last pointer position seen over the canvas WHILE in spot mode (client
  // coords) — purely so the `[`/`]` keys (no coordinates of their own, unlike
  // a WheelEvent) can still show the transient readout near the cursor.
  // Ref, not state: updated on every pointermove, and a re-render on every
  // mouse move in spot mode would be wasteful.
  const spotCursorRef = useRef<{ x: number; y: number } | null>(null);
  // Transient "radius changed" readout (round-10 item 7): shown near the
  // cursor for ~900ms after a wheel/bracket change, then auto-hidden — same
  // idle-timeout shape as the undo-session coalescing above, just for the UI
  // instead of history. Reuses SpotOverlay's own `(radius*100).toFixed(1)%`
  // formatting (the existing readout pattern next to the brush-radius
  // slider) rather than inventing a new unit.
  const [spotRadiusReadout, setSpotRadiusReadout] = useState<{ x: number; y: number; text: string } | null>(null);
  const spotRadiusReadoutTimerRef = useRef<number | undefined>(undefined);
  // useCallback([]) — not just an inline closure — because BOTH consumers
  // below (the wheel effect and the `[`/`]` keydown effect) register with
  // empty deps arrays themselves (so they never re-subscribe as spot state
  // changes, matching the pre-existing wheel effect's own convention); a
  // stable identity here means there's no stale-closure surprise even though
  // it's never actually re-invoked with a different closure in practice
  // (everything inside reads fresh via useAppStore.getState() or a ref).
  const showSpotRadiusReadout = useCallback((x: number, y: number, outputRadius: number) => {
    setSpotRadiusReadout({ x, y, text: `${(outputRadius * 100).toFixed(1)}%` });
    clearTimeout(spotRadiusReadoutTimerRef.current);
    spotRadiusReadoutTimerRef.current = window.setTimeout(() => setSpotRadiusReadout(null), 900);
  }, []);

  const adjustSpotRadius = useCallback(
    (factor: number, clientX: number, clientY: number) => {
      const s = useAppStore.getState();
      const next = Math.min(0.5, Math.max(0.002, s.spotBrushRadius * factor));
      s.setSpotBrushRadius(next);
      showSpotRadiusReadout(clientX, clientY, next);
    },
    [showSpotRadiusReadout]
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (ev: WheelEvent) => {
      const s = useAppStore.getState();
      if (!s.spotMode) return;
      // Trackpad pinch (ctrlKey wheel, round-6): let it fall through to
      // useCanvasViewport's own listener on the SAME container instead —
      // don't preventDefault here (that listener already does), and don't
      // touch the brush radius, or pinch would stop zooming the moment spot
      // mode repurposes the plain wheel.
      if (ev.ctrlKey) return;
      ev.preventDefault();
      adjustSpotRadius(Math.exp(-ev.deltaY * 0.0015), ev.clientX, ev.clientY);
    };
    // Cheap continuous tracker (no state, no re-render) purely so the `[`/`]`
    // keydown handler below has a recent cursor position to anchor its own
    // readout on.
    const onPointerMove = (ev: PointerEvent) => {
      if (!useAppStore.getState().spotMode) return;
      spotCursorRef.current = { x: ev.clientX, y: ev.clientY };
    };
    container.addEventListener('wheel', onWheel, { passive: false });
    container.addEventListener('pointermove', onPointerMove);
    return () => {
      clearTimeout(spotRadiusReadoutTimerRef.current);
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('pointermove', onPointerMove);
    };
  }, [adjustSpotRadius]);

  // `[`/`]` brush-radius aliases (round-10 fix pack item 7, LR convention) —
  // window-scoped (not the container) so they fire regardless of which
  // element inside the canvas currently has focus, same reach as App.tsx's
  // own shortcut chain; lives here rather than in App.tsx because it needs
  // spotCursorRef/containerRef above to anchor the transient readout near
  // the cursor. isTextEntry-guarded like every other plain-key shortcut.
  // Round-13 fix pack item 1: always the brush radius now (see
  // adjustSpotRadius above) — no selected-spot branch to mirror any more.
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== '[' && ev.key !== ']') return;
      if (!useAppStore.getState().spotMode) return;
      if (isTextEntry(ev.target) || controlOwnsKey(ev) || modalBlocksShortcut(ev)) return;
      ev.preventDefault();
      const factor = ev.key === ']' ? 1.1 : 1 / 1.1;
      const cursor = spotCursorRef.current;
      const container = containerRef.current;
      const fallback = container?.getBoundingClientRect();
      const x = cursor?.x ?? (fallback ? fallback.left + fallback.width / 2 : 0);
      const y = cursor?.y ?? (fallback ? fallback.top + fallback.height / 2 : 0);
      adjustSpotRadius(factor, x, y);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [adjustSpotRadius]);

  // Keep the canvas element's own LAYOUT size in sync with outputDims
  // SYNCHRONOUSLY (before paint) — decoupled from the GPU renderer's async
  // render pipeline, which only needs to catch up on PIXEL CONTENT.
  //
  // This sets CSS pixel size, not the width/height IDL attributes: once the
  // canvas's control has been transferred to the render worker's
  // OffscreenCanvas (RenderWorkerClient's constructor — see the effect
  // below), setting those attributes on the placeholder THROWS ("Cannot
  // resize canvas after call to transferControlToOffscreen()"). The
  // OffscreenCanvas's own backing-store size is instead kept in sync by an
  // explicit 'resize' message (client.resize() in the effect below) — CSS
  // size here and backing-store size there are set from the same
  // `outputDims` value, so the 1:1 pixel-grid invariant handleWbPick relies
  // on still holds.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !outputDims) return;
    canvas.style.width = `${outputDims.width}px`;
    canvas.style.height = `${outputDims.height}px`;
  }, [outputDims]);

  // Compare pane's CSS size ALWAYS matches the main canvas's exactly (same
  // outputDims) regardless of COMPARE_PANE_SCALE — the backing-store
  // resolution (set via client.compareResize below) is the only thing that
  // may differ, so the shared `view` transform's fit/pan/zoom math applies
  // identically to both canvases (the browser just up/downsamples the
  // compare pane's pixel content to fill the same CSS box).
  useLayoutEffect(() => {
    const canvas = compareCanvasRef.current;
    if (!canvas || !outputDims) return;
    canvas.style.width = `${outputDims.width}px`;
    canvas.style.height = `${outputDims.height}px`;
  }, [outputDims]);

  // switching into a non-histogram mode fetches fresh samples immediately:
  // edits made while the histogram was showing don't update scopeSamples, so
  // an existing value may be stale — always refetch, never just reuse it
  useEffect(() => {
    if (scopeMode === 'histogram') return;
    const client = useAppStore.getState().renderer;
    if (!client || !client.hasImage) return;
    void client.scopeSamples().then((samples) => {
      useAppStore.getState().setScopeSamples(samples);
    });
  }, [scopeMode]);

  // Round-14: live heal preview while DRAGGING to place a spot (requested
  // twice). spotDraft is OUTPUT-frame normalized {dst, src} — same convention
  // as SpotDrawOverlay's markers and handleSpotPointerDown's commit path
  // further down (which still owns setting it on pointerdown/move/up).
  // Declared HERE, ahead of the render effect below, rather than down next
  // to its handlers (its original spot — see the "Spot removal" section
  // comment further down) purely so the effect's dependency array can see it;
  // JS temporal-dead-zone rules mean a `const` declared later in the
  // component body can't be referenced by code above it.
  const [spotDraft, setSpotDraft] = useState<{ dst: { x: number; y: number }; src: { x: number; y: number } } | null>(
    null
  );
  // Real drag only: a sub-threshold draft (src≈dst, e.g. mid-click before
  // the pointerup clickOnly branch decides the final src) heals nothing
  // meaningful and would just flicker on a plain click — same >2px-of-output-
  // pixels threshold handleSpotPointerDown's own pointerup handler uses to
  // pick its clickOnly branch, so "is this a real drag" agrees everywhere.
  const spotDraftDraggedPx =
    spotDraft && outputDims
      ? Math.hypot(
          (spotDraft.src.x - spotDraft.dst.x) * outputDims.width,
          (spotDraft.src.y - spotDraft.dst.y) * outputDims.height
        )
      : 0;
  const spotDraftActive = spotMode && spotDraft !== null && anchorDims !== null && spotDraftDraggedPx >= 2;
  // The doc actually handed to the MAIN client.render call below — planDoc,
  // unless a real drag is in progress, in which case it's a CLONE with the
  // draft spot appended via buildSpotPreviewDoc (appStore.ts): the exact same
  // target-resolution commitSpot itself uses (existing active spots node, or
  // auto-insert a fresh one right after input), so the live preview lands on
  // the same node/position the eventual pointerup commit will. No store
  // mutation, no history entry — this is purely a locally-derived doc for
  // this render pass. Deliberately NOT substituted into planDoc itself: the
  // compare pane (further down in the render effect) renders planDoc
  // directly for its non-override case, and must keep showing the real,
  // committed state throughout the drag, not the in-progress heal.
  let spotPreviewDoc = planDoc;
  if (spotDraftActive && spotDraft && anchorDims) {
    const dstA = outputPointerToAnchor(spotDraft.dst.x, spotDraft.dst.y, inputGeometry, anchorDims.width, anchorDims.height);
    const srcA = outputPointerToAnchor(spotDraft.src.x, spotDraft.src.y, inputGeometry, anchorDims.width, anchorDims.height);
    const radiusA = outputRadiusToAnchor(spotBrushRadius, inputGeometry, anchorDims.width, anchorDims.height);
    const draftSpot = clampSpot({
      dx: dstA.x,
      dy: dstA.y,
      sx: srcA.x,
      sy: srcA.y,
      radius: radiusA,
      feather: DEFAULT_SPOT_FEATHER,
    });
    const preview = buildSpotPreviewDoc(planDoc, activeOutputId, draftSpot);
    if (preview) spotPreviewDoc = preview;
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    try {
      // transferControlToOffscreen() may only run once per canvas element —
      // this ref persists across re-renders the same way the old GraphRenderer
      // promise did. Creation itself is synchronous (the GPUDevice/pipelines
      // come up async INSIDE the worker); GPU-init failure surfaces later via
      // handleInitError → setGpuError, mirroring GraphRenderer.create()
      // rejecting on the old single-thread path.
      if (!clientRef.current) {
        const client = new RenderWorkerClient(canvas);
        client.setErrorHandler((message, kind) => {
          setGpuError(message);
          // An init failure before the main surface ever presented a frame
          // is taken as the main renderer not starting: no render request
          // will ever be answered, so a one-shot render waiting on one must
          // end — see appStore.ts's notePreviewRendererFailed. (The compare
          // surface inits in the same pass and reports through the same
          // path; a frame presented afterwards clears the report.) A runtime
          // failure leaves the renderer running; renderToPixels uploads its
          // own source and reports its own failure.
          if (kind === 'init' && !framePresentedRef.current) notePreviewRendererFailed(message);
        });
        // External-tool hook node (task #41): the worker only knows WHAT to
        // run (readback + hash + debounce — see GraphRenderer.checkExternalNodes);
        // externalNodeRunner.ts owns the confirm gate + the actual IPC call.
        // The document's key (appStore.ts's externalCommandDocKey)
        // is read FRESH from the store at request time, not closed over here,
        // since this handler is registered once per canvas mount.
        client.setExternalRunRequestHandler((req) => {
          const s = useAppStore.getState();
          void handleExternalRunRequest(
            req,
            externalCommandDocKey(s),
            client,
            (nodeId, command) => useAppStore.getState().setExternalNodeNeedsConfirm(nodeId, command),
            (nodeId, ok, error) => {
              useAppStore.getState().setExternalNodeRunning(nodeId, false);
              useAppStore.getState().setExternalNodeError(nodeId, ok ? null : (error ?? 'unknown error'));
              useAppStore.getState().bumpExternalNodeRev();
            },
            (nodeId) => {
              // A fresh spawn starting is a fresh attempt — clear any stale
              // error badge from a prior failure so the spinner (running)
              // badge isn't shadowed by a leftover ⚠ (see NodeEditorPanel's
              // badge priority ordering).
              useAppStore.getState().setExternalNodeError(nodeId, null);
              useAppStore.getState().setExternalNodeRunning(nodeId, true);
            }
          );
        });
        client.setExternalNodeReadyHandler(() => useAppStore.getState().bumpExternalNodeRev());
        // In-engine ML denoise (denoise v2, stage 1): same split as the
        // external-tool node just above — the worker only knows WHAT to run
        // (GraphRenderer.checkDenoiseNodes), denoiseNodeRunner.ts owns the
        // actual IPC call. No per-doc confirm gate here (see that file's
        // SECURITY note) — `onNeedsConsent` just flips a badge state; the
        // Inspector's consent button (appStore.ts's consentDenoiseModel)
        // is what actually grants it.
        client.setDenoiseRunRequestHandler((req) => {
          void handleDenoiseRunRequest(
            req,
            client,
            (nodeId) => useAppStore.getState().setDenoiseNodeNeedsConsent(nodeId, true),
            (nodeId, ok, error) => {
              useAppStore.getState().setDenoiseNodeRunning(nodeId, false);
              useAppStore.getState().setDenoiseNodeError(nodeId, ok ? null : (error ?? 'unknown error'));
              useAppStore.getState().bumpDenoiseNodeRev();
            },
            (nodeId) => {
              useAppStore.getState().setDenoiseNodeNeedsConsent(nodeId, false);
              useAppStore.getState().setDenoiseNodeError(nodeId, null);
              useAppStore.getState().setDenoiseNodeRunning(nodeId, true);
            }
          );
        });
        client.setDenoiseNodeReadyHandler(() => useAppStore.getState().bumpDenoiseNodeRev());
        // Flicker fix: the only signal that the MAIN surface's canvas
        // backing store now reflects `gen`, not whatever it drew before —
        // see this component's revealGenRef doc comment and
        // renderProtocol.ts's 'framePresented'.
        client.setFramePresentedHandler((gen) => {
          presentedGenRef.current = gen;
          // The ONLY place pendingSwitch is cleared — see this component's
          // revealGenRef doc comment for why deriving it at render time
          // instead (`presentedGen < revealGenRef.current`) had a hole. This
          // handler is registered ONCE (client construction, above), so it
          // must never close over the `pendingSwitch` VALUE (permanently
          // stale at whatever it was at mount) — `revealGenRef` is a ref
          // (always read live) and `setPendingSwitch(false)` is React's
          // stable setter, so both are safe to close over here; calling
          // setPendingSwitch(false) when it's ALREADY false (every ordinary,
          // non-switch frame — ONLY the `gen >= revealGenRef.current` test
          // gates this call, always true once any switch has settled) is a
          // no-op React bails out of without a re-render, so this costs
          // nothing on the hot per-edit path.
          if (!framePresentedRef.current) {
            framePresentedRef.current = true;
            notePreviewRendererFailed(null);
          }
          if (gen >= revealGenRef.current) {
            pendingSwitchRef.current = false;
            setPendingSwitch(false);
          }
        });
        clientRef.current = client;
        useAppStore.getState().setRenderer(client);
      }
      const client = clientRef.current;
      // Flicker fix: captured BEFORE lastImageRef is updated below — this is
      // "did the image actually change this pass", the same test the reveal
      // gate needs (see the client.render() call further down, which stamps
      // revealGenRef to the gen of the render() THIS switch produces).
      const isImageSwitch = lastImageRef.current !== image;
      if (isImageSwitch) {
        client.setImage(image);
        lastImageRef.current = image;
        // A one-shot render (batch export, CLI) waits for this before it
        // hands the worker this photo's LUT/image-node files — see
        // appStore.ts's previewImageDelivered.
        notePreviewImagePosted(image);
      }
      // Image node (composite/mask-by-another-file feature): decode any
      // referenced file THIS doc needs, lazily, cached per path — see
      // imageNodeSource.ts. Fire-and-forget from this effect's own point of
      // view: `image` (captured now) is the staleness guard (dropped if the
      // main image has switched by the time a decode resolves), and
      // bumpImageNodeRev (imageNodeRev is a dependency below) is what makes
      // THIS SAME effect re-run and post a fresh render once a referenced
      // file's texture actually lands worker-side.
      syncImageNodeSources(
        planDoc,
        imagePath ? dirnameOf(imagePath) : null,
        client,
        () => useAppStore.getState().image !== image,
        setImageNodeMissing,
        bumpImageNodeRev
      );
      // LUT import node: load (parse) any referenced .cube THIS doc needs,
      // lazily, cached per path — see lutSource.ts. Same fire-and-forget/
      // staleness-guard/rev-bump shape as syncImageNodeSources above.
      syncLutSources(
        planDoc,
        imagePath ? dirnameOf(imagePath) : null,
        client,
        () => useAppStore.getState().image !== image,
        setLutNodeMissing,
        bumpLutNodeRev
      );
      const renderScale = Math.max(image.width, image.height) / Math.max(image.fullWidth, image.fullHeight);
      // a broken input→output path renders as pass-through with a banner in
      // the node editor instead of killing the preview. buildPlan is pure and
      // side-effect-free (graphDoc.ts), so re-running it here — main-side,
      // redundant to the worker's own copy over the SAME doc — costs nothing
      // and needs no round trip just to learn whether it throws. This is
      // ALSO the FULL, never-inspect-truncated plan the thumbnail refresh
      // below reuses (its nodeSteps) — inspect mode must never change what
      // thumbnails show, only what the main canvas shows (see client.render's
      // own inspectNodeId, further down).
      let nodeSteps: Record<string, number> = {};
      try {
        const localPlan = buildPlan(planDoc, {
          wb: wbModel,
          renderScale,
          outputId: activeOutputId ?? undefined,
          srcWidth: image.width,
          srcHeight: image.height,
          // LUT import node: without this, a lut node with a REAL table
          // loaded would resolve as identity in THIS (main-thread) plan
          // while the render worker's own copy correctly emits a step for
          // it — nodeSteps (below) is what the per-node thumbnail request
          // keys off, so the two must agree on which nodes got their own
          // step.
          lutTables: lutTableCache(),
        });
        nodeSteps = localPlan.nodeSteps;
        useAppStore.getState().setGraphBroken(false);
      } catch {
        useAppStore.getState().setGraphBroken(true);
      }
      // the canvas element's pixel dims are kept in sync with outputDims by
      // the useLayoutEffect above (synchronous, no GPU round-trip needed);
      // the OFFSCREEN canvas the worker actually renders into needs its own
      // explicit resize message (setting the placeholder's width/height does
      // not reach across the transfer).
      if (outputDims) client.resize(outputDims.width, outputDims.height);
      client.viewMode = grayscaleView ? 'grayscale' : 'color';
      client.proof = proof;
      // Before/After: show the unedited decode (readbacks follow, so the
      // histogram describes what is on screen — LR behavior); the worker
      // applies this same override after building its own plan. outputId
      // selects among named outputs (spec §6, undefined = the doc's first);
      // overlayMaskNodeId (masks milestone) shows the selected mask node's
      // value as a canvas-only red overlay (present-time only — see
      // graphRenderer.ts's render()), gated on BOTH the 'O' toggle and the
      // selection actually being a mask node.
      client.render({
        doc: spotPreviewDoc,
        renderScale,
        showBefore,
        outputId: activeOutputId ?? undefined,
        overlayMaskNodeId: maskOverlay && selectedMaskNode ? selectedMaskNode.id : null,
        inspectNodeId,
      });
      // Flicker fix: THIS render() call is the one that will draw the new
      // image for the first time — give the gate (already armed at render
      // time, see `pendingSwitch`'s arm site near `overlayVisible`) its REAL
      // target gen, replacing the Number.MAX_SAFE_INTEGER placeholder so the
      // 'framePresented' handler can actually clear it once this gen lands.
      // Ordinary (non-switch) render passes leave revealGenRef alone — no
      // pending switch to arm a target for, and pendingSwitch is already
      // false, so gating every edit's render behind a fresh ack would just
      // add latency for no reason (the canvas already shows the right image).
      if (isImageSwitch) revealGenRef.current = client.currentGen();
      setGpuError(null);
      // Compare view (compare pack): mirrors the render() call above onto the
      // SECOND canvas/GraphRenderer (renderWorker.ts's initCompare/compareRender)
      // — Mode A (no valid compareOutputId) shows the before state, exactly
      // like the A/B toggle's showBefore above; Mode B shows a second output
      // picked from the compare strip's dropdown (Toolbar.tsx's CompareStrip).
      // initCompare/compareResize run every effect pass regardless of
      // compareMode — both are cheap/idempotent — so the pane is already
      // sized and has a renderer waiting the INSTANT compare mode toggles on,
      // with no first-toggle GPU-setup lag; only the render() call itself is
      // gated on compareMode, so no GPU work happens while the pane is
      // hidden.
      const compareCanvas = compareCanvasRef.current;
      if (compareCanvas) {
        client.initCompare(compareCanvas);
        if (outputDims) {
          client.compareResize(
            Math.max(1, Math.round(outputDims.width * COMPARE_PANE_SCALE)),
            Math.max(1, Math.round(outputDims.height * COMPARE_PANE_SCALE))
          );
        }
        if (compareMode) {
          if (compareDocOverride) {
            // Sidecar visual diff's "Compare visually": pane B renders a
            // WHOLE FOREIGN DOC (the parsed disk sidecar), its own first
            // output — same "hand compareRender a different doc" trick Mode
            // B's own second-output selection below already relies on
            // (compareRender independently builds its own plan from `doc`,
            // see renderWorker.ts's 'compareRender' handler).
            client.compareRender({ doc: compareDocOverride, renderScale, showBefore: false, outputId: undefined });
          } else {
            const outputs = planDoc.nodes.filter((n) => n.kind === 'output');
            const resolvedActiveId =
              (activeOutputId && outputs.some((n) => n.id === activeOutputId) && activeOutputId) || outputs[0]?.id;
            // Mode B only while the picked id still names a DIFFERENT, existing
            // output — an output deleted out from under the selection (or a
            // stale pick equal to the now-active output) falls back to Mode A.
            const modeBOutputId =
              compareOutputId && compareOutputId !== resolvedActiveId && outputs.some((n) => n.id === compareOutputId)
                ? compareOutputId
                : null;
            client.compareRender({
              doc: planDoc,
              renderScale,
              showBefore: modeBOutputId === null,
              outputId: modeBOutputId ?? undefined,
            });
          }
        }
      }
      // refresh the histogram once edits settle (slider drags fire rapidly);
      // `gen` pins this debounce cycle so a slow response that resolves after
      // a NEWER edit's response never clobbers the store with stale data.
      clearTimeout(statsTimerRef.current);
      const gen = client.currentGen();
      statsTimerRef.current = window.setTimeout(() => {
        void client.stats().then((stats) => {
          if (stats && client.currentGen() === gen) useAppStore.getState().setHistogram(stats);
        });
        // scope samples are an extra readback — skip them in the default
        // histogram mode, where nothing consumes them
        if (useAppStore.getState().scopeMode !== 'histogram') {
          void client.scopeSamples().then((samples) => {
            if (client.currentGen() === gen) useAppStore.getState().setScopeSamples(samples);
          });
        }
      }, 120);

      // Node thumbnails (per-node-preview pack, tier 1): refreshed on a
      // SEPARATE, longer (300ms) post-render debounce — never per-slider-tick
      // — and skipped ENTIRELY while a modal canvas gesture (crop/spot/
      // mask-draw) is active, so a thumbnail readback never contends with a
      // drag's own frame budget (this file's fragile-spot guard). Clearing
      // the pending timer without rescheduling one is enough: the NEXT time
      // this effect runs with the gesture flag back off (the tool's own
      // deactivation flips cropMode/spotMode/maskDrawMode, which is itself a
      // dependency below) a fresh 300ms timer starts, so thumbnails still
      // settle shortly after the session ends.
      clearTimeout(thumbTimerRef.current);
      const gestureActive = cropMode || spotMode || maskDrawMode !== null;
      if (!gestureActive && Object.keys(nodeSteps).length > 0) {
        const thumbGen = client.currentGen();
        thumbTimerRef.current = window.setTimeout(() => {
          void client.thumbnails(nodeSteps, NODE_THUMBNAIL_LONG_EDGE).then(async (batch) => {
            // Stale-response guard, same reasoning as the stats/scope debounce
            // above: a newer edit (or image switch) may have moved on while
            // the GPU readback + PNG encode were in flight.
            if (!batch || client.currentGen() !== thumbGen) return;
            const merged = await updateNodeThumbs(useAppStore.getState().nodeThumbs, batch);
            useAppStore.getState().setNodeThumbs(merged);
          });
        }, NODE_THUMBNAIL_DEBOUNCE_MS);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setGpuError(message);
      // This pass threw before it posted its image (the client could not be
      // created, or setImage threw): a one-shot render waiting for that post
      // must end with this message — see appStore.ts's previewImageDelivered.
      if (lastImageRef.current !== image) notePreviewImageFailed(image, message);
    }
  }, [
    image,
    planDoc,
    spotPreviewDoc,
    shaderRev,
    wbModel,
    showBefore,
    grayscaleView,
    proof,
    cropMode,
    spotMode,
    maskDrawMode,
    activeOutputId,
    maskOverlay,
    selectedMaskNode?.id,
    compareMode,
    compareOutputId,
    compareDocOverride,
    inspectNodeId,
    imagePath,
    imageNodeRev,
    externalNodeRev,
    denoiseNodeRev,
    dcpProfileRev,
    lutNodeRev,
  ]);

  // Round-11 fix pack item 4 ("PNG chosen on an Image node showed no node
  // thumbnail"): an image node not wired into the resolved output plan never
  // gets a nodeSteps entry, so the render-worker thumbnail batch above never
  // covers it — "unconnected nodes get no plan-derived thumb" is exactly the
  // gap the brief flags. Independent, cheap fallback: decode each image
  // node's OWN referenced file through the folder filmstrip's existing
  // thumbnail machinery (thumbnailCache.ts — Sony RAW embedded previews,
  // JPEG, and PNG all already work there) and stash it in
  // imageNodeSourceThumbs, which NodeEditorPanel only reads when the sharper
  // plan-derived nodeThumbs has nothing for that node id. Runs for EVERY
  // image node with a path, connected or not — a connected node's fetch is a
  // harmless cache hit whose result buildNodes ends up ignoring in favor of
  // the plan-derived thumbnail. This effect re-runs on every graph change
  // (not just image-node edits): each iteration is a path-keyed cache lookup
  // (thumbnailCache.ts) plus a no-op store write when the URL hasn't changed
  // (setImageNodeSourceThumb), so the extra churn is cheap rather than
  // correctness-critical to avoid.
  useEffect(() => {
    let cancelled = false;
    const dir = imagePath ? dirnameOf(imagePath) : null;
    for (const n of graph.nodes) {
      if (n.kind !== IMAGE_KIND) continue;
      const path = n.image?.path ?? '';
      if (!path) {
        // No file chosen (or just cleared) — drop any stale entry rather
        // than let a previous file's thumbnail linger.
        useAppStore.getState().clearImageNodeSourceThumb(n.id);
        continue;
      }
      const resolved = resolveImagePath(path, dir);
      void getThumbnail(resolved).then((url) => {
        if (cancelled || !url) return;
        useAppStore.getState().setImageNodeSourceThumb(n.id, url);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [graph, imagePath]);

  useEffect(() => {
    window.__debug = {
      imageState() {
        const s = useAppStore.getState();
        return {
          status: s.imageStatus,
          width: s.image?.width,
          height: s.image?.height,
          fullWidth: s.image?.fullWidth,
          fullHeight: s.image?.fullHeight,
          flip: s.image?.flip,
        };
      },
      openingPreviewState() {
        return useAppStore.getState().openingPreview;
      },
      openingPreviewRevocations() {
        return [...openingPreviewRevocationLog()];
      },
      folderState() {
        const s = useAppStore.getState();
        return {
          dir: s.folderDir,
          entries: s.folderEntries.map((e) => ({
            name: e.name,
            path: e.path,
            hasLook: e.hasLook,
            mtimeMs: e.mtimeMs,
            rating: e.rating,
            flag: e.flag,
            missing: e.missing,
            // virtual-copy.md's filmstrip count badge — see FolderImageEntry's own doc comment.
            outputCount: e.outputCount,
            outputs: e.outputs,
          })),
          currentPath: s.imagePath,
        };
      },
      projectState() {
        const s = useAppStore.getState();
        return {
          dir: s.project?.dir ?? null,
          name: s.project?.name ?? null,
          photoCount: s.project?.photos.length ?? 0,
          currentLookPath: s.currentLookPath,
        };
      },
      relinkPhoto(playlistIndex, newPath, force) {
        return useAppStore.getState().relinkPhoto(playlistIndex, newPath, force);
      },
      relinkMismatchState() {
        return useAppStore.getState().relinkMismatchNotice;
      },
      scanFolderForRelink(playlistIndex, dir) {
        return useAppStore.getState().scanFolderForRelink(playlistIndex, dir);
      },
      importSidecarsFromFolder(dir) {
        return useAppStore.getState().importSidecarsFromFolder(dir);
      },
      saveQuickProjectAs(destDir) {
        return useAppStore.getState().saveQuickProjectAs(destDir);
      },
      refreshPlaylistStatus() {
        return useAppStore.getState().refreshPlaylistStatus();
      },
      currentPhotoMissingState() {
        return useAppStore.getState().currentPhotoMissingNotice;
      },
      thumbnailRevocations() {
        return [...thumbnailRevocationLog()];
      },
      decodeWorkerCallCount() {
        return decodeWorkerCallCount();
      },
      plainThumbnailUrl(path) {
        return plainThumbnailUrlFor(path);
      },
      lookVersionsState() {
        return useAppStore.getState().lookVersions;
      },
      /** Per-node-preview pack, tier 1: nodeId → blob: URL, exactly what the node editor's thumbnails read. */
      nodeThumbsState() {
        return useAppStore.getState().nodeThumbs;
      },
      /** Verify-only: every node-thumbnail blob: URL updateNodeThumbs has revoked so far, in order (revocation audit, mirrors thumbnailRevocations()). */
      nodeThumbRevocations() {
        return [...nodeThumbRevocationLog()];
      },
      imageNodeSourceThumbsState() {
        return useAppStore.getState().imageNodeSourceThumbs;
      },
      /** Per-node-preview pack, tier 2: the currently-inspected node id, or null — see appStore.ts's inspectNodeId. */
      inspectState() {
        return useAppStore.getState().inspectNodeId;
      },
      rendererKind() {
        return 'webgpu';
      },
      outputSize() {
        // outputDimsRef is the single synchronous source of truth for the
        // canvas's pixel dims (see its computation above) — the DOM canvas
        // element's own width/height ATTRIBUTES are frozen at whatever they
        // were before transferControlToOffscreen() (setting them afterward
        // throws); its backing store is resized via an explicit message to
        // the render worker instead (RenderWorkerClient.resize()).
        return outputDimsRef.current;
      },
      async readbackMean() {
        const client = clientRef.current;
        if (!client || !client.hasImage) return null;
        return client.readbackMean();
      },
      async readbackLinearMean() {
        const client = clientRef.current;
        if (!client || !client.hasImage) return null;
        return client.readbackLinearMean();
      },
      /** Compare pane (compare pack) readback — see compareReadbackMean's client-side doc comment. */
      async compareReadbackMean() {
        const client = clientRef.current;
        if (!client || !client.hasImage) return null;
        return client.compareReadbackMean();
      },
      /** Compare view toggle + Mode B's picked second output id — see appStore.ts's compareMode/compareOutputId. */
      compareState() {
        const s = useAppStore.getState();
        return { mode: s.compareMode, outputId: s.compareOutputId };
      },
      setCompareMode(active) {
        useAppStore.getState().setCompareMode(active);
      },
      setCompareOutputId(id) {
        useAppStore.getState().setCompareOutputId(id);
      },
      async readbackSharpness() {
        const client = clientRef.current;
        if (!client || !client.hasImage) return null;
        return client.readbackSharpness();
      },
      cpuReferenceMean() {
        const s = useAppStore.getState();
        if (!s.image) return null;
        const { data, width, height } = s.image;
        const plan = buildPlan(s.graph, {
          wb: s.wbModel,
          renderScale: Math.max(width, height) / Math.max(s.image.fullWidth, s.image.fullHeight),
          srcWidth: width,
          srcHeight: height,
          cameraModel: s.image.capture?.cameraModel ?? null,
          // LUT import node: this buildPlan call runs on the MAIN thread
          // (unlike the render worker's own copy — see renderWorker.ts),
          // so it needs the main-thread table cache, not the worker's
          // isolated one (see lutSource.ts's lutTableCache doc comment).
          lutTables: lutTableCache(),
        });
        // custom WGSL (and not-yet-mirrored Develop sections) have no CPU reference
        if (!planHasCpuReference(plan)) return null;
        const n = width * height;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let i = 0; i < n; i++) {
          const x = i % width;
          const y = Math.floor(i / width);
          const px = cpuEvalPlan(plan, [data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!], x, y, width, height);
          const s = workToSrgb(px);
          r += srgbEncode(s[0]);
          g += srgbEncode(s[1]);
          b += srgbEncode(s[2]);
        }
        return { r: r / n, g: g / n, b: b / n };
      },
      graphState() {
        return useAppStore.getState().graph;
      },
      graphDirty() {
        return useAppStore.getState().graphDirty;
      },
      sidecarState() {
        const s = useAppStore.getState();
        return { notice: s.sidecarNotice, unreadable: s.sidecarUnreadable, rating: s.sidecarRating, flag: s.sidecarFlag };
      },
      setFlag(lookPath, flag) {
        return useAppStore.getState().setFlag(lookPath, flag);
      },
      /** Verify-only convenience: drives the SAME store action the toolbar stars / 1-5/0 keys do — used by verify-undo.mjs's bounded-depth check to push many distinct entries fast. */
      setRating(rating, lookPath) {
        return useAppStore.getState().setRating(rating, lookPath);
      },
      /** Sidecar hot-reload notice state (AI-editing loop) — see appStore.ts's sidecarHotReloadNotice. */
      hotReloadState() {
        return useAppStore.getState().sidecarHotReloadNotice;
      },
      /** Shared-look hot-reload/drift notice state (linked-looks-stage-d.md) — see appStore.ts's sharedLookHotReloadNotice. */
      sharedLookHotReloadState() {
        return useAppStore.getState().sharedLookHotReloadNotice;
      },
      reflectPendingSharedLook() {
        return useAppStore.getState().reflectPendingSharedLook();
      },
      sharedLookTextsKnown() {
        return Object.keys(useAppStore.getState().sharedLookTexts);
      },
      /** Sidecar visual diff dialog state (git-native completion brief §1) — structured line list, robust for verify against DOM text scraping. */
      sidecarDiffState() {
        const dialog = useAppStore.getState().sidecarDiffDialog;
        return dialog ? { lines: dialog.lines } : null;
      },
      shaderErrors() {
        return useAppStore.getState().shaderErrors;
      },
      imageForVerify() {
        const image = useAppStore.getState().image;
        return image ? { data: image.data, width: image.width, height: image.height } : null;
      },
      imageColorForVerify() {
        const color = useAppStore.getState().image?.color;
        return color ? { camMul: color.camMul, camXyz: color.camXyz, rgbCam: color.rgbCam ?? null } : null;
      },
      async developedForFit(maxDim) {
        const s = useAppStore.getState();
        if (!s.imagePath || !s.fileName || !s.renderer) return null;
        const bytes = await window.silverbox.readFile(s.imagePath);
        const kind = isRawFileName(s.fileName) ? 'raw' : 'jpg';
        const full = await loadImage(bytes, kind, Math.max(1, maxDim), s.settings.baselineExposureEV);
        const { data, width, height } = await s.renderer.renderToPixels(full, s.graph, 1, 'srgb', undefined, false);
        // invert the exit transform: sRGB decode → SRGB_TO_WORK → working-linear
        const M = SRGB_TO_WORK;
        const n = width * height;
        const out = new Array(n * 3);
        for (let i = 0; i < n; i++) {
          const sr = srgbDecode(data[i * 4]! / 255);
          const sg = srgbDecode(data[i * 4 + 1]! / 255);
          const sb = srgbDecode(data[i * 4 + 2]! / 255);
          const o = i * 3;
          out[o] = M[0][0] * sr + M[0][1] * sg + M[0][2] * sb;
          out[o + 1] = M[1][0] * sr + M[1][1] * sg + M[1][2] * sb;
          out[o + 2] = M[2][0] * sr + M[2][1] * sg + M[2][2] * sb;
        }
        return { rgb: out, width, height };
      },
      async exportPixelsForVerify(opts) {
        const s = useAppStore.getState();
        if (!s.renderer) throw new Error('no renderer');
        let full: PreparedImage;
        if (opts.image) {
          const { data, width, height } = opts.image;
          full = { data, width, height, fullWidth: width, fullHeight: height, flip: 0, decodeMs: 0 };
        } else {
          const path = opts.path ?? s.imagePath;
          if (!path) throw new Error('no image open');
          const bytes = await window.silverbox.readFile(path);
          const kind = isRawFileName(path) ? 'raw' : 'jpg';
          full = await loadImage(bytes, kind, opts.longEdge ?? Number.MAX_SAFE_INTEGER, s.settings.baselineExposureEV);
        }
        return opts.bits === 16
          ? s.renderer.renderToPixels16(full, s.graph, 1, opts.colorSpace, undefined, true, {
              maxBandBytes: opts.maxBandBytes,
              faultAtBand: opts.faultAtBand,
            })
          : s.renderer.renderToPixels(full, s.graph, 1, opts.colorSpace, undefined, true);
      },
      captureInfo() {
        const image = useAppStore.getState().image;
        if (!image) return null;
        return { cameraMake: image.capture?.cameraMake ?? null, cameraModel: image.capture?.cameraModel ?? null };
      },
      workingSpaceInfo() {
        return { id: WORKING_SPACE_ID, outputColor: DECODE_OUTPUT_COLOR };
      },
      outOfGamutFraction() {
        const image = useAppStore.getState().image;
        if (!image) return null;
        const { data } = image;
        const n = data.length / 4;
        let oog = 0;
        for (let i = 0; i < n; i++) {
          const s = workToSrgb([data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!]);
          if (s[0] < -0.001 || s[1] < -0.001 || s[2] < -0.001) oog++;
        }
        return n > 0 ? oog / n : 0;
      },
      updateNodeParam(nodeId, key, value) {
        useAppStore.getState().updateNodeParam(nodeId, key, value);
      },
      setDevelopBwEnabled(nodeId, enabled) {
        useAppStore.getState().setDevelopBwEnabled(nodeId, enabled);
      },
      applyShaderSource(nodeId, src) {
        return useAppStore.getState().applyShaderSource(nodeId, src);
      },
      addShaderParam(nodeId, def) {
        return useAppStore.getState().addShaderParam(nodeId, def);
      },
      updateShaderParam(nodeId, name, value) {
        useAppStore.getState().updateShaderParam(nodeId, name, value);
      },
      removeShaderParam(nodeId, name) {
        useAppStore.getState().removeShaderParam(nodeId, name);
      },
      exportImageTo(path, opts) {
        void useAppStore.getState().exportImage(path, opts);
      },
      exportOutputsTo(target, path, opts) {
        void useAppStore.getState().exportSelectedOutputs(target, path, opts);
      },
      connectEdge(source, target, targetHandle) {
        useAppStore.getState().connectEdge(source, target, targetHandle);
      },
      addLocalAdjustment() {
        useAppStore.getState().addLocalAdjustment();
      },
      selectNode(id) {
        useAppStore.getState().selectNode(id);
      },
      toggleNodeDisabled(nodeId) {
        useAppStore.getState().toggleNodeDisabled(nodeId);
      },
      exportState() {
        const s = useAppStore.getState();
        return { status: s.exportStatus, error: s.exportError };
      },
      exportLutTo(basePath) {
        void useAppStore.getState().exportLut(basePath);
      },
      exportLutState() {
        return useAppStore.getState().exportLutInfo;
      },
      exportBatchState() {
        return useAppStore.getState().exportBatchInfo;
      },
      settingsState() {
        return useAppStore.getState().settings;
      },
      updateSettings(partial) {
        return useAppStore.getState().updateSettings(partial);
      },
      canvasView() {
        return { ...viewRef.current, dpr: devicePixelRatio };
      },
      wbMatricesState() {
        const { wbModel: model } = useAppStore.getState();
        return model.camXyz ? { camXyz: model.camXyz, rgbCam: model.rgbCam } : null;
      },
      wbState() {
        const { wbModel: model } = useAppStore.getState();
        return { asShot: model.asShot, mccamyCct: model.mccamyCct };
      },
      setToneCurvePoints(nodeId, channel, points) {
        useAppStore.getState().setToneCurvePoints(nodeId, channel, points, Date.now());
      },
      setDevelopProfileSource(nodeId, source) {
        useAppStore.getState().setDevelopProfileSource(nodeId, source);
      },
      setDevelopBaseTone(nodeId, baseTone) {
        useAppStore.getState().setDevelopBaseTone(nodeId, baseTone);
      },
      setDevelopProfileDcpPath(nodeId, dcpPath) {
        useAppStore.getState().setDevelopProfileDcpPath(nodeId, dcpPath);
      },
      dcpProfileState() {
        const s = useAppStore.getState();
        return { status: s.dcpProfileStatus, error: s.dcpProfileError, rev: s.dcpProfileRev };
      },
      acrLookProfileState() {
        const s = useAppStore.getState();
        return { status: s.acrLookStatus, error: s.acrLookError, rev: s.acrLookRev, available: s.acrLookAvailable };
      },
      histogramState() {
        return useAppStore.getState().histogram;
      },
      historyState() {
        // Global-undo (docs/brief-bank/global-undo.md): `history` is gone —
        // `undoStack` is the ONE shared timeline for every photo/kind now.
        // Kept as `{past, future}` COUNTS for back-compat with existing
        // verify scripts (verify-editing.mjs, verify-exportsettings.mjs,
        // verify-flags.mjs, verify-ratings.mjs) — see undoStackState() below
        // for the full per-entry detail (kind/label/target) verify-undo.mjs needs.
        const stack = useAppStore.getState().undoStack;
        return { past: stack.undo.length, future: stack.redo.length };
      },
      undoStackState() {
        const stack = useAppStore.getState().undoStack;
        const summarize = (e: (typeof stack.undo)[number]) => ({
          kind: e.kind,
          label: e.label,
          target: 'target' in e ? e.target : null,
          targets: 'targets' in e ? e.targets : null,
          // "Remove from project" (item C) — no single photo/target list, a
          // whole-playlist batch keyed by project dir + the removed rows.
          projectDir: 'projectDir' in e ? e.projectDir : null,
          removedCount: 'removed' in e ? e.removed.length : null,
        });
        return { undo: stack.undo.map(summarize), redo: stack.redo.map(summarize) };
      },
      undo() {
        return useAppStore.getState().undo();
      },
      redo() {
        return useAppStore.getState().redo();
      },
      filmstripSelectionState() {
        const s = useAppStore.getState();
        return { primary: s.imagePath, secondary: s.filmstripSelection };
      },
      setFilmstripSelection(paths) {
        useAppStore.getState().setFilmstripSelection(paths);
      },
      applyPresetToSelection(slug) {
        return useAppStore.getState().applyPresetToSelection(slug);
      },
      /** "Remove from project" (UX pack round 2, item C) — same action the ⌫/Delete key and a cell's context-menu item drive. */
      removeFromProject(paths) {
        return useAppStore.getState().removeFromProject(paths);
      },
      scopeState() {
        const s = useAppStore.getState();
        const samples = s.scopeSamples;
        let meanLuma = 0;
        if (samples) {
          const n = samples.cols * samples.rows;
          let sum = 0;
          for (let i = 0; i < n; i++) {
            const r = samples.data[i * 3]!;
            const g = samples.data[i * 3 + 1]!;
            const b = samples.data[i * 3 + 2]!;
            sum += (WORKING_LUMA[0] * r + WORKING_LUMA[1] * g + WORKING_LUMA[2] * b) / 255;
          }
          meanLuma = n > 0 ? sum / n : 0;
        }
        return {
          mode: s.scopeMode,
          samples: samples ? { cols: samples.cols, rows: samples.rows, length: samples.data.length, meanLuma } : null,
        };
      },
      setScopeMode(mode) {
        useAppStore.getState().setScopeMode(mode);
      },
      async rendererStats() {
        const client = useAppStore.getState().renderer;
        return client ? await client.rendererStats() : null;
      },
      async perfProbe() {
        const client = useAppStore.getState().renderer;
        return {
          heapUsed: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
          rendererStats: client ? await client.rendererStats() : null,
        };
      },
      async statsCrop(x0, y0, w, h) {
        const client = clientRef.current;
        if (!client || !client.hasImage) return null;
        return client.statsCrop(x0, y0, w, h);
      },
      async encodedCropForVerify(x0, y0, w, h) {
        const client = clientRef.current;
        if (!client || !client.hasImage) return null;
        const px = await client.encodedCropForVerify(x0, y0, w, h);
        return px ? Array.from(px) : null;
      },
      setGeometry(geo) {
        useAppStore.getState().setGeometry(geo, null);
      },
      geometryState() {
        const s = useAppStore.getState();
        const inputNode = s.graph.nodes.find((n) => n.kind === 'input');
        return inputNode?.geometry ?? defaultGeometryParams();
      },
      setLens(lens) {
        useAppStore.getState().setLens(lens, null);
      },
      lensState() {
        const s = useAppStore.getState();
        const inputNode = s.graph.nodes.find((n) => n.kind === 'input');
        return inputNode?.lens ?? defaultLensParams();
      },
      lensProfileState() {
        const s = useAppStore.getState();
        const profile = s.image?.profile ?? null;
        const inputNode = s.graph.nodes.find((n) => n.kind === 'input');
        return {
          hasProfile: !!profile,
          enabled: inputNode?.lens?.profile?.enabled ?? false,
          distortion: profile?.distortion ?? null,
          caRed: profile?.caRed ?? null,
          caBlue: profile?.caBlue ?? null,
          vignette: profile?.vignette ?? null,
        };
      },
      outputDims() {
        return outputDimsRef.current;
      },
      wbSolveCheck(rgb) {
        const { wbModel: model } = useAppStore.getState();
        const { temp, tint } = solveNeutralWb(rgb, model);
        const g = model.gains(temp, tint);
        const result: [number, number, number] = [rgb[0] * g[0], rgb[1] * g[1], rgb[2] * g[2]];
        const resultEncoded: [number, number, number] = [
          srgbEncode(result[0]),
          srgbEncode(result[1]),
          srgbEncode(result[2]),
        ];
        return { temp, tint, result, resultEncoded };
      },
      maskState(nodeId) {
        const s = useAppStore.getState();
        const id = nodeId ?? s.selectedNodeId;
        const node = s.graph.nodes.find((n) => n.id === id);
        return node?.kind === MASK_KIND ? (node.mask ?? defaultMaskParams()) : null;
      },
      setMaskShape(nodeId, shape) {
        useAppStore.getState().setMaskShape(nodeId, shape, null);
      },
      setExportOverrides(nodeId, overrides) {
        useAppStore.getState().setExportOverrides(nodeId, overrides, null);
      },
      spotsState(nodeId) {
        const s = useAppStore.getState();
        const id = nodeId ?? s.selectedNodeId;
        const node = s.graph.nodes.find((n) => n.id === id);
        return node?.kind === SPOTS_KIND ? (node.spots ?? defaultSpotsParams()) : null;
      },
      setSpots(nodeId, spots) {
        useAppStore.getState().setSpots(nodeId, spots, null);
      },
      commitSpot(dst, src, radius) {
        useAppStore.getState().commitSpot(dst, src, radius);
      },
      activeSpotsNodeId() {
        const s = useAppStore.getState();
        return findActiveSpotsNodeId(s.graph, s.activeOutputId);
      },
      spotState() {
        const s = useAppStore.getState();
        return {
          mode: s.spotMode,
          brushRadius: s.spotBrushRadius,
          selectedIndex: s.selectedSpotIndex,
          capNotice: s.spotsCapNotice,
        };
      },
      setSpotBrushRadius(radius) {
        useAppStore.getState().setSpotBrushRadius(radius);
      },
      /** Image node (composite/mask-by-another-file feature): path + missing-badge state for `nodeId` (defaults to the current selection); null when it isn't an image node. */
      imageNodeState(nodeId) {
        const s = useAppStore.getState();
        const id = nodeId ?? s.selectedNodeId;
        const node = s.graph.nodes.find((n) => n.id === id);
        if (node?.kind !== IMAGE_KIND) return null;
        return { path: node.image?.path ?? '', missing: s.imageNodeMissing[node.id] === true };
      },
      /** Verify-only: set an image node's referenced-file path without driving the Inspector's "Choose…" native dialog. */
      setImagePath(nodeId, path) {
        useAppStore.getState().setImagePath(nodeId, path, null);
      },
      /** Verify-only render-worker-cache check: bumped once per REAL decode (cache miss) — see imageNodeSource.ts. */
      imageNodeDecodeCount() {
        return imageNodeDecodeCount();
      },
      /** LUT import node: path/input-space/amount + missing-badge state for `nodeId` (defaults to the current selection); null when it isn't a lut node. */
      lutNodeState(nodeId) {
        const s = useAppStore.getState();
        const id = nodeId ?? s.selectedNodeId;
        const node = s.graph.nodes.find((n) => n.id === id);
        if (node?.kind !== LUT_KIND) return null;
        const lut = node.lut ?? { path: '', inputSpace: 'srgb' as const, amount: 1 };
        return { path: lut.path, inputSpace: lut.inputSpace, amount: lut.amount, missing: s.lutNodeMissing[node.id] === true };
      },
      /** Verify-only: set a LUT node's referenced-file path without driving the Inspector's "Choose…" native dialog. */
      setLutPath(nodeId, path) {
        useAppStore.getState().setLutPath(nodeId, path, null);
      },
      /** Verify-only: set a LUT node's amount without driving the Inspector's slider. */
      setLutAmount(nodeId, amount) {
        useAppStore.getState().setLutAmount(nodeId, amount, null);
      },
      /** Verify-only: set a LUT node's input-space selector. */
      setLutInputSpace(nodeId, inputSpace) {
        useAppStore.getState().setLutInputSpace(nodeId, inputSpace);
      },
      /** Verify-only load-cache check: bumped once per REAL parse attempt (cache miss) — see lutSource.ts. */
      lutSourceDecodeCount() {
        return lutSourceDecodeCount();
      },
      /** Local-adaptive tone node (docs/research/local-adaptive-tone.md, stage 1): full params for `nodeId` (defaults to the current selection); null when it isn't a localtone node. */
      localToneNodeState(nodeId) {
        const s = useAppStore.getState();
        const id = nodeId ?? s.selectedNodeId;
        const node = s.graph.nodes.find((n) => n.id === id);
        if (node?.kind !== LOCALTONE_KIND) return null;
        return node.localtone ?? defaultLocalToneParams();
      },
      /** Verify-only: merge a partial params patch into a localtone node without driving the Inspector's sliders. */
      setLocalToneParams(nodeId, patch) {
        useAppStore.getState().setLocalToneParams(nodeId, patch, null);
      },
      /** External-tool hook node (task #41): command/encoded + needs-confirm/error/running badge state for `nodeId` (defaults to the current selection); null when it isn't an external node. */
      externalNodeState(nodeId) {
        const s = useAppStore.getState();
        const id = nodeId ?? s.selectedNodeId;
        const node = s.graph.nodes.find((n) => n.id === id);
        if (node?.kind !== EXTERNAL_KIND) return null;
        return {
          command: node.external?.command ?? '',
          encoded: node.external?.encoded ?? true,
          needsConfirm: s.externalNodeNeedsConfirm[id!] ?? null,
          error: s.externalNodeErrors[id!] ?? null,
          running: s.externalNodeRunning[id!] ?? false,
        };
      },
      setExternalCommand(nodeId, command) {
        useAppStore.getState().setExternalCommand(nodeId, command, null);
      },
      setExternalEncoded(nodeId, encoded) {
        useAppStore.getState().setExternalEncoded(nodeId, encoded);
      },
      confirmExternalNode(nodeId) {
        useAppStore.getState().confirmExternalNode(nodeId);
      },
      externalToolSpawnCount() {
        return window.silverbox.externalToolSpawnCount();
      },
      /** In-engine ML denoise (denoise v2, stage 1): strength + needsConsent/error/running badge state for `nodeId` (defaults to the current selection); null when it isn't a denoise node. */
      denoiseNodeState(nodeId) {
        const s = useAppStore.getState();
        const id = nodeId ?? s.selectedNodeId;
        const node = s.graph.nodes.find((n) => n.id === id);
        if (node?.kind !== DENOISE_KIND) return null;
        return {
          strength: node.denoise?.strength ?? 0,
          needsConsent: s.denoiseNodeNeedsConsent[id!] ?? false,
          error: s.denoiseNodeErrors[id!] ?? null,
          running: s.denoiseNodeRunning[id!] ?? false,
        };
      },
      setDenoiseStrength(nodeId, strength) {
        useAppStore.getState().setDenoiseStrength(nodeId, strength, null);
      },
      consentDenoiseModel(nodeId) {
        return useAppStore.getState().consentDenoiseModel(nodeId);
      },
      denoiseRunCount() {
        return window.silverbox.denoiseRunCount();
      },
      renderPostCount() {
        return clientRef.current?.renderPostCount ?? 0;
      },
      /**
       * Flicker fix (verify-only): the reveal gate's own state — `presented`
       * is the highest gen the worker has confirmed actually landed in the
       * canvas's backing store ('framePresented'); `reveal` is the gen the
       * CURRENT (or most recently settled) switch is/was waiting on —
       * Number.MAX_SAFE_INTEGER while a switch is pending but the real
       * target isn't known yet; `pendingSwitch` is the actual gate
       * (authoritative — see this component's revealGenRef doc comment for
       * why it's set at render time, not derived from `presented`/`reveal`);
       * `suppressedRevealCount` counts commits where imageStatus was already
       * 'ready' but `pendingSwitch` alone was still keeping the canvas
       * hidden. Used by verify-view.mjs to assert the mechanism actually
       * engages across an A→B switch, since polling readbackMean can't see
       * this gap (it always re-renders fresh from whatever's currently
       * loaded — see graphRenderer.ts's readbackMean doc comment — rather
       * than sampling what the canvas is presently showing).
       */
      flickerGateState() {
        return {
          presented: presentedGenRef.current,
          reveal: revealGenRef.current,
          pendingSwitch: pendingSwitchRef.current,
          suppressedRevealCount: suppressedRevealCountRef.current,
        };
      },
      presetsState() {
        return useAppStore.getState().presets;
      },
      savePreset(name, families) {
        return useAppStore.getState().savePreset(name, families);
      },
      applyPreset(slug) {
        return useAppStore.getState().applyPreset(slug);
      },
      deletePreset(slug) {
        return useAppStore.getState().deletePreset(slug);
      },
      activeOutputIdState() {
        return useAppStore.getState().activeOutputId;
      },
      sharedLooksState() {
        return useAppStore.getState().sharedLooks;
      },
      createSharedLook(name, families) {
        return useAppStore.getState().createSharedLook(name, families);
      },
      linkPhotosToLook(targets, slug) {
        return useAppStore.getState().linkPhotosToLook(targets, slug);
      },
      revertFamilyToLook(nodeId, family) {
        return useAppStore.getState().revertFamilyToLook(nodeId, family);
      },
      resetAllFamiliesToLook(nodeId) {
        return useAppStore.getState().resetAllFamiliesToLook(nodeId);
      },
      unlinkLook(nodeId) {
        return useAppStore.getState().unlinkLook(nodeId);
      },
      deleteSharedLook(slug) {
        return useAppStore.getState().deleteSharedLook(slug);
      },
      activeLinkedDevelopNode() {
        return useAppStore.getState().activeLinkedDevelopNode();
      },
      publishToSharedLook(families) {
        return useAppStore.getState().publishToSharedLook(families);
      },
      async developLinkState(nodeId) {
        const s = useAppStore.getState();
        const id = nodeId ?? s.selectedNodeId;
        const node = s.graph.nodes.find((n) => n.id === id);
        if (!node || node.kind !== DEVELOP_KIND || !node.link) return null;
        const { look, follows, materializedFrom } = node.link;
        let forked: string[] = [];
        if (s.project) {
          const text = await window.silverbox.sharedLookRead(s.project.dir, look);
          if (text) {
            try {
              const parsed = parsePresetFile(text);
              const offered = (parsed.includes ?? []).filter(isKnownFamilyId).filter(isDevelopFamily);
              forked = offered.filter((f) => !follows.includes(f));
            } catch {
              // unreadable look file — nothing to report as forked (developLinkState's own doc comment)
            }
          }
        }
        return { look, follows, forked, materializedFrom };
      },
      repairSheetsState() {
        return useAppStore.getState().repairSheets;
      },
      projectNoticeState() {
        return useAppStore.getState().projectNotice;
      },
      imageReadoutState() {
        const img = useAppStore.getState().image;
        if (!img) return null;
        return {
          fullWidth: img.fullWidth,
          fullHeight: img.fullHeight,
          flip: img.flip,
          readoutOrigin: img.readoutOrigin ?? null,
        };
      },
      saveRepairSheet(name) {
        return useAppStore.getState().saveRepairSheet(name);
      },
      applyRepairSheet(slug) {
        return useAppStore.getState().applyRepairSheet(slug);
      },
      deleteRepairSheet(slug) {
        return useAppStore.getState().deleteRepairSheet(slug);
      },
    };
    return () => {
      delete window.__debug;
    };
  }, []);

  /**
   * WB eyedropper: samples the DECODED image pixel (store's `image.data`,
   * linear working space) at the clicked point, then solves (temp, tint) so
   * that pixel becomes neutral under the per-image WB model.
   *
   * Coordinate mapping: the canvas's own untransformed pixel grid equals
   * `image` 1:1 (only the CSS `transform: translate(tx,ty) scale(scale)` pans
   * /zooms it — see useCanvasViewport's contract), so a screen point maps to
   * an image pixel via `(client - containerOrigin - (tx,ty)) / scale`.
   *
   * Geometry (crop/straighten/orientation/lens) resamples the image through a
   * GPU-only inverse map with no CPU mirror (same as crop/lens elsewhere in
   * this file — see planHasCpuReference). Reimplementing that inverse here
   * just to support picking through it isn't worth the duplication, so the
   * simplest-correct choice (spec-approved): picking is a no-op while the
   * input node's geometry is non-identity. Straighten/rotate first if you
   * need to WB-pick a cropped/rotated image.
   */
  const handleWbPick = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const container = containerRef.current;
    if (!container || !image) return;
    const inputNode = graph.nodes.find((n) => n.kind === 'input');
    const geometry = inputNode?.geometry ?? defaultGeometryParams();
    if (!isIdentityGeometry(geometry)) return;
    const rect = container.getBoundingClientRect();
    const ix = Math.floor((ev.clientX - rect.left - view.tx) / view.scale);
    const iy = Math.floor((ev.clientY - rect.top - view.ty) / view.scale);
    if (ix < 0 || iy < 0 || ix >= image.width || iy >= image.height) return;
    const idx = (iy * image.width + ix) * 4;
    const rgb: [number, number, number] = [image.data[idx]!, image.data[idx + 1]!, image.data[idx + 2]!];
    const devNode = graph.nodes.find((n) => n.kind === DEVELOP_KIND);
    if (!devNode) return;
    const { temp, tint } = solveNeutralWb(rgb, wbModel);
    useAppStore
      .getState()
      .updateNodeParamsBatch(
        devNode.id,
        [
          ['basic.temp', temp],
          ['basic.tint', tint],
        ],
        `wbpick:${Date.now()}`
      );
    setWbPicking(false);
  };

  /**
   * ColorKey mask eyedropper: same coordinate mapping and geometry caveat as
   * handleWbPick (samples the DECODED image pixel, main-side, at the clicked
   * point), but seeds the SELECTED mask node's shapes[0] hue/sat/lum instead
   * of solving white balance. The pixel is converted through the exact same
   * encoded-working-space HSL helpers the colorKey mask math itself uses
   * (cpuRgb2hsl — see maskNode.ts's doc comment), so the picked point becomes
   * the shape's new key center. Ranges/softness/invert are left untouched;
   * one undo entry (coalesceKey null, same as setMaskShape's discrete edits).
   */
  const handleColorKeyPick = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const container = containerRef.current;
    if (!container || !image) return;
    const inputNode = graph.nodes.find((n) => n.kind === 'input');
    const geometry = inputNode?.geometry ?? defaultGeometryParams();
    if (!isIdentityGeometry(geometry)) return;
    const rect = container.getBoundingClientRect();
    const ix = Math.floor((ev.clientX - rect.left - view.tx) / view.scale);
    const iy = Math.floor((ev.clientY - rect.top - view.ty) / view.scale);
    setColorKeyPicking(false);
    if (ix < 0 || iy < 0 || ix >= image.width || iy >= image.height) return;
    const idx = (iy * image.width + ix) * 4;
    const rgb: [number, number, number] = [image.data[idx]!, image.data[idx + 1]!, image.data[idx + 2]!];
    const maskNode = graph.nodes.find((n) => n.id === selectedNodeId && n.kind === MASK_KIND);
    const shape = maskNode?.mask?.shapes[0];
    if (!maskNode || !shape || shape.type !== 'colorKey') return;
    const enc: [number, number, number] = [
      srgbEncode(Math.min(Math.max(rgb[0], 0), 1)),
      srgbEncode(Math.min(Math.max(rgb[1], 0), 1)),
      srgbEncode(Math.min(Math.max(rgb[2], 0), 1)),
    ];
    const [hue, sat, lum] = cpuRgb2hsl(enc);
    useAppStore.getState().setMaskShape(maskNode.id, { ...shape, hue, sat, lum }, null);
  };

  // --- Draw-to-create masks (UX pack B §1) -------------------------------
  //
  // Mousedown sets the shape's anchor (radial center / linear p0), dragging
  // shows a live outline (MaskDrawOverlay), mouseup commits ONE
  // addLocalAdjustmentWithShape call (one undo entry, same as the
  // no-argument addLocalAdjustment). Coordinate mapping mirrors
  // handleWbPick's container-rect + view.tx/scale math (the same absolute
  // client→image-px conversion), normalized to 0..1 against outputDims to
  // match maskNode.ts's shape convention. Clicking without dragging (< 2px
  // moved) still creates something sane: a default-radius radial at the
  // click point, or the default linear gradient, per the brief.
  const [drawGesture, setDrawGesture] = useState<{
    mode: 'radial' | 'linear';
    start: { x: number; y: number };
    current: { x: number; y: number };
  } | null>(null);
  const drawCleanupRef = useRef<(() => void) | null>(null);

  // Escape (App.tsx) flips maskDrawMode to null directly — tear down any
  // in-flight drag's window listeners and drop the preview WITHOUT
  // committing, so cancel is always clean regardless of when it happens.
  useEffect(() => {
    if (maskDrawMode === null) {
      drawCleanupRef.current?.();
      drawCleanupRef.current = null;
      setDrawGesture(null);
    }
  }, [maskDrawMode]);

  const imagePointFromClient = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const container = containerRef.current;
    if (!container || !outputDims) return null;
    const rect = container.getBoundingClientRect();
    return {
      x: (clientX - rect.left - view.tx) / view.scale / outputDims.width,
      y: (clientY - rect.top - view.ty) / view.scale / outputDims.height,
    };
  };

  /**
   * The mask a draw gesture from `start` to `end` creates, in ANCHOR space.
   * Gesture coords are in the OUTPUT frame (imagePointFromClient), so they are
   * converted (no-op when geometry is identity — see anchorSpace.ts).
   */
  const drawnMaskShape = (mode: 'radial' | 'linear', start: { x: number; y: number }, end: { x: number; y: number }): MaskShape => {
    const { width, height } = outputDims!;
    const draggedPx = Math.hypot((end.x - start.x) * width, (end.y - start.y) * height);
    const dragged = (p0: { x: number; y: number }, p1: { x: number; y: number }, radius: number): MaskShape =>
      mode === 'radial'
        ? { type: 'radial', mode: 'add', cx: p0.x, cy: p0.y, radius, feather: 0.5, invert: false }
        : { type: 'linear', mode: 'add', x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y, feather: 0.3, invert: false };

    let shape: MaskShape;
    if (draggedPx >= 2) {
      if (anchorDims && hasPerspective(inputGeometry)) {
        // the shape on the PHOTO that the two pointer positions pick out: a
        // circle whose outline passes under the pointer, an axis from end to end
        const a = outputPointerToAnchor(start.x, start.y, inputGeometry, anchorDims.width, anchorDims.height);
        const b = outputPointerToAnchor(end.x, end.y, inputGeometry, anchorDims.width, anchorDims.height);
        return clampMaskShape(dragged(a, b, anchorRadiusThrough(a, b, anchorDims.width, anchorDims.height)));
      }
      shape = dragged(start, end, draggedPx / Math.max(width, height));
    } else {
      // no meaningful drag — a plain click
      shape = mode === 'radial' ? { ...defaultRadialMaskShape(), cx: start.x, cy: start.y } : defaultLinearMaskShape();
    }
    shape = clampMaskShape(shape);
    return anchorDims
      ? clampMaskShape(maskShapeOutputToAnchor(shape, inputGeometry, anchorDims.width, anchorDims.height))
      : shape;
  };

  const handleMaskDrawPointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (maskDrawMode === null || !outputDims) return;
    ev.preventDefault();
    const start = imagePointFromClient(ev.clientX, ev.clientY);
    if (!start) return;
    const mode = maskDrawMode;
    setDrawGesture({ mode, start, current: start });

    const onMove = (e: PointerEvent) => {
      const pt = imagePointFromClient(e.clientX, e.clientY);
      if (pt) setDrawGesture({ mode, start, current: pt });
    };
    const onUp = (e: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      drawCleanupRef.current = null;
      setDrawGesture(null);

      const end = imagePointFromClient(e.clientX, e.clientY) ?? start;
      useAppStore.getState().addLocalAdjustmentWithShape(drawnMaskShape(mode, start, end));
      setMaskDrawMode(null);
    };
    drawCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // --- Spot removal (task #50): create-by-drag on the canvas -------------
  //
  // Mousedown on empty canvas fixes the dst (blemish) center; dragging moves
  // a live src (source) preview (SpotDrawOverlay) — unlike mask draw, the
  // RADIUS never comes from the drag distance, it's always the current brush
  // radius (slider / wheel — see spotBrushRadius). Mouseup commits ONE
  // commitSpot call (one undo entry, possibly combined with the spots node's
  // auto-insert — see appStore.ts). A click with no meaningful drag (<2px)
  // still commits something sane: src = dst nudged sideways by ~1.5x the
  // brush radius (close enough that the clone is barely perceptible until
  // the user deliberately drags the src elsewhere — the brief's "visibly
  // does nothing" fallback), rather than reusing dst exactly (which some
  // future feature might special-case as "no spot").
  //
  // spotDraft itself is declared further up (before the render effect, round-
  // 14) so that effect can react to it live — see the doc comment there.
  const spotDraftCleanupRef = useRef<(() => void) | null>(null);
  // Round-12 fix pack item 5: LR-style brush-radius cursor (SpotBrushCursor)
  // — the pointer's CURRENT output-frame position while hovering the canvas
  // in spot mode with no drag in progress. Plain React state (not a ref like
  // spotCursorRef above, which deliberately avoids re-renders for the
  // wheel/bracket readout's positioning) because this one must actually
  // re-render on every move to follow the cursor.
  const [spotHoverPos, setSpotHoverPos] = useState<{ x: number; y: number } | null>(null);

  // Escape (App.tsx) flips spotMode to false directly — tear down any
  // in-flight drag the same way the mask-draw gesture does above. Also drops
  // the round-10 brush-radius readout (item 7) — it has its own 900ms
  // auto-hide timer, but leaving spot mode should clear it immediately
  // rather than let it linger over whatever tool comes next.
  useEffect(() => {
    if (!spotMode) {
      spotDraftCleanupRef.current?.();
      spotDraftCleanupRef.current = null;
      setSpotDraft(null);
      clearTimeout(spotRadiusReadoutTimerRef.current);
      setSpotRadiusReadout(null);
      setSpotHoverPos(null);
    }
  }, [spotMode]);

  // Plain inline handlers (not an effect-owned listener like the wheel
  // tracker above) so they always close over the CURRENT render's `view` /
  // `outputDims` / imagePointFromClient — no stale-closure risk from a
  // dependency array that would otherwise need to include the viewport
  // state, which changes on every pan/zoom.
  const handleSpotPointerMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (!spotMode || spotDraft) {
      if (spotHoverPos !== null) setSpotHoverPos(null);
      return;
    }
    setSpotHoverPos(imagePointFromClient(ev.clientX, ev.clientY));
  };
  const handleSpotPointerLeave = () => {
    if (spotHoverPos !== null) setSpotHoverPos(null);
  };

  // Eyedropper loupe (PixelLoupe): follows the pointer while the WB or
  // ColorKey eyedropper is armed. Same container-local mapping as the pick
  // handlers, so the outlined cell is exactly the pixel a click samples.
  const eyedropperArmed = wbPicking || colorKeyPicking;
  const [loupe, setLoupe] = useState<{ point: LoupePoint; bounds: { w: number; h: number } } | null>(null);
  useEffect(() => {
    if (!eyedropperArmed) setLoupe(null);
  }, [eyedropperArmed]);
  const handleLoupePointerMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const container = containerRef.current;
    if (!eyedropperArmed || !container) return;
    const rect = container.getBoundingClientRect();
    const localX = ev.clientX - rect.left;
    const localY = ev.clientY - rect.top;
    const { x, y } = localToImagePixel(localX, localY, view);
    setLoupe({ point: { ix: x, iy: y, localX, localY }, bounds: { w: rect.width, h: rect.height } });
  };
  const handleLoupePointerLeave = () => setLoupe(null);

  const handleSpotPointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (!spotMode || !outputDims) return;
    ev.preventDefault();
    releaseFieldFocus();
    const dst = imagePointFromClient(ev.clientX, ev.clientY);
    if (!dst) return;
    setSpotDraft({ dst, src: dst });

    const onMove = (e: PointerEvent) => {
      const pt = imagePointFromClient(e.clientX, e.clientY);
      if (pt) setSpotDraft({ dst, src: pt });
    };
    const onUp = (e: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      spotDraftCleanupRef.current = null;
      setSpotDraft(null);

      const end = imagePointFromClient(e.clientX, e.clientY) ?? dst;
      const dxPx = (end.x - dst.x) * outputDims.width;
      const dyPx = (end.y - dst.y) * outputDims.height;
      const draggedPx = Math.hypot(dxPx, dyPx);
      const clickOnly = draggedPx < 2;
      const radius = useAppStore.getState().spotBrushRadius;

      const offsetPx = Math.max(8, radius * Math.max(outputDims.width, outputDims.height) * 1.5);
      const src = clickOnly ? { x: dst.x + offsetPx / outputDims.width, y: dst.y } : end;
      // dst/src/radius are OUTPUT-frame (imagePointFromClient + brush radius);
      // the store holds ANCHOR-space coords, so convert before committing
      // (no-op when geometry is identity — see anchorSpace.ts).
      if (anchorDims) {
        const dstA = outputPointerToAnchor(dst.x, dst.y, inputGeometry, anchorDims.width, anchorDims.height);
        // With perspective a click's source stays the same number of RADII beside
        // the spot; the plain canvas offset would overlap it where the frame is enlarged.
        const offsetA = outputRadiusToAnchor(offsetPx / Math.max(outputDims.width, outputDims.height), inputGeometry, anchorDims.width, anchorDims.height);
        const srcA =
          (clickOnly && anchorPointBeside(dstA.x, dstA.y, offsetA, inputGeometry, anchorDims.width, anchorDims.height)) ||
          outputPointerToAnchor(src.x, src.y, inputGeometry, anchorDims.width, anchorDims.height);
        const radiusA = outputRadiusToAnchor(radius, inputGeometry, anchorDims.width, anchorDims.height);
        commitSpot(dstA, srcA, radiusA);
      } else {
        commitSpot(dst, src, radius);
      }
    };
    spotDraftCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Flicker fix: arm `pendingSwitch` SYNCHRONOUSLY DURING RENDER, not in an
  // effect — see revealGenRef's doc comment near this component's other refs
  // for why an effect-only arm left a one-commit hole under contention. This
  // is the documented React pattern for reacting to a changed value BEFORE
  // this render commits: compare against a ref, and if it differs, update
  // the ref and call the state setter right here (React discards this
  // render's output and immediately re-runs the component with the new state
  // — nothing from this pass ever paints — see
  // https://react.dev/reference/react/useState#storing-information-from-previous-renders).
  if (revealCheckImageRef.current !== image) {
    revealCheckImageRef.current = image;
    // Unknown real target yet — the image-switch effect below hasn't run to
    // post the new render() call. MAX_SAFE_INTEGER (not 0) so a stale
    // in-flight 'framePresented' from the OLD image can never satisfy this
    // switch's gate before its real target is known (see the effect's own
    // `revealGenRef.current = client.currentGen()` assignment).
    revealGenRef.current = Number.MAX_SAFE_INTEGER;
    pendingSwitchRef.current = true;
    if (!pendingSwitch) setPendingSwitch(true);
  }
  const overlayVisible = imageStatus !== 'ready' || gpuError !== null || pendingSwitch;
  // Item F (cont.): reset the frozen preview the instant a NEW photo starts
  // opening (imagePath changes at the very top of openImageByPath, long
  // before `openingPreview`/`image` do) — done BEFORE the freeze/keep check
  // below so a stale preview from 2 photos ago can never bleed into this
  // switch's own gap. Deliberately does NOT fire on the 'ready' commit itself
  // (imagePath is unchanged from the 'loading' phase at that point), which is
  // exactly what lets the freeze below survive across it. Whenever a frozen
  // URL is being dropped here, it's stashed in `urlToReleaseRef` instead of
  // just discarded — revoking is a side effect (impure), done by the
  // dedicated effect below, never inline during render.
  //
  // BUG CAUGHT BY verify-preview.mjs's own check 6 (a real, reproduced hole,
  // not theoretical): this block reads `pendingSwitchRef.current`, NOT the
  // `pendingSwitch` STATE variable, for the exact reason revealGenRef's own
  // doc comment already documents for `overlayVisible` history — the arm
  // block above calls `setPendingSwitch(true)` DURING render, which makes
  // React abandon this pass and re-run the whole component with the fresh
  // state; reading a plain VALUE (like `overlayVisible`) is harmless because
  // an abandoned pass's output never paints, but MUTATING A REF here is a
  // side effect that survives the abandon-and-rerun. Using `pendingSwitch`
  // (state) meant pass 1 still saw the STALE `false` (this pass's own
  // `setPendingSwitch(true)` hasn't taken effect for ITS OWN local binding),
  // so the `else if` below incorrectly cleared `frozenOpeningPreviewRef` one
  // commit early — the overlay dropped a beat before the canvas actually
  // became visible, reopening the exact blank-flash gap this fix targets.
  // `pendingSwitchRef.current` is written unconditionally in the arm block
  // above (not gated by React's state-setter dance), so it already reads
  // `true` even in pass 1.
  if (imagePath !== lastPreviewPathRef.current) {
    lastPreviewPathRef.current = imagePath;
    if (frozenOpeningPreviewRef.current) urlToReleaseRef.current = frozenOpeningPreviewRef.current.url;
    frozenOpeningPreviewRef.current = null;
  }
  if (openingPreview) {
    frozenOpeningPreviewRef.current = openingPreview;
  } else if (!pendingSwitchRef.current && frozenOpeningPreviewRef.current) {
    // The real frame already presented (or nothing is pending at all) —
    // nothing left worth freezing; release the URL it was holding.
    urlToReleaseRef.current = frozenOpeningPreviewRef.current.url;
    frozenOpeningPreviewRef.current = null;
  }
  // Bridges ONLY the "ready but the real frame hasn't presented yet" gap —
  // NOT a blanket `pendingSwitch` (which the 'error' commit's own image→null
  // transition can also re-arm, per revealCheckImageRef's own mechanism
  // above; a stale preview has no business surviving onto an error screen,
  // same as the ORIGINAL "gated on imageStatus alone" rule this replaces).
  const showOpeningPreview =
    gpuError === null &&
    (imageStatus === 'loading' || (imageStatus === 'ready' && pendingSwitch)) &&
    frozenOpeningPreviewRef.current !== null;
  // Verify-only bookkeeping (__debug.suppressedRevealCount): counts actual
  // commits where the gate was the ONLY thing keeping the canvas hidden
  // (imageStatus already 'ready', no GPU error) — an effect, not inline in
  // the render body, so React StrictMode's dev-only double-render never
  // double-counts it.
  const readyButPending = imageStatus === 'ready' && gpuError === null && pendingSwitch;
  useEffect(() => {
    if (readyButPending) suppressedRevealCountRef.current++;
  }, [readyButPending]);
  // Backstop release (open-filmstrip-jank fix's fallout — verify-preview.mjs
  // check 4, "rapid consecutive opens": a real, reproduced leak, not
  // theoretical): the inline release above reads `pendingSwitchRef.current`
  // (the REF, not the `pendingSwitch` STATE — see that block's own doc
  // comment for why) and only takes effect the NEXT time this component
  // happens to re-render for some OTHER reason. Ordinarily some other render
  // arrives quickly enough (an edit, a status change, …) that this is
  // unobservable. But when the SAME image path is opened twice in rapid
  // succession and the FIRST attempt dies before ever installing a preview
  // (superseded at its very first `await`, before touching `image`), the
  // WINNING open's own preview can end up as the only thing left to react
  // to — and once its real frame presents, nothing forces another render:
  // `pendingSwitchRef.current` flips to `false` inside the imperative
  // `setFramePresentedHandler` callback, but the inline check above only
  // reruns opportunistically, so the frozen URL can sit un-revoked until
  // whatever the NEXT unrelated open happens to be (reproduced: the leak
  // resolved itself the moment check 6 below fired its own open). This
  // effect is keyed on `pendingSwitch` (the STATE, which React GUARANTEES a
  // fresh effect pass for on every real transition, unlike the ref) as a
  // deterministic fallback — by the time this effect body runs, the commit
  // it's reacting to has already painted with `pendingSwitch` false, so
  // there is no "one commit early" risk (see the inline block's own doc
  // comment on that hazard): `showOpeningPreview` in that SAME commit was
  // already gated false by the state read, this only catches up the ref.
  useEffect(() => {
    if (!pendingSwitch && !openingPreview && frozenOpeningPreviewRef.current) {
      urlToReleaseRef.current = frozenOpeningPreviewRef.current.url;
      frozenOpeningPreviewRef.current = null;
    }
  }, [pendingSwitch, openingPreview]);
  // Item F: the ACTUAL revocation, as a side effect (never inline during
  // render, which must stay pure) — runs after every commit, but the common
  // case is a cheap ref-check + early return (nothing queued). No deps array
  // on purpose: `urlToReleaseRef` is a ref, so a dep list can't observe it
  // changing anyway — the effect body itself is the guard.
  useEffect(() => {
    const url = urlToReleaseRef.current;
    if (!url) return;
    urlToReleaseRef.current = null;
    releaseOpeningPreviewUrl(url);
  });
  // Unmount-only: a frozen preview still pending when this component itself
  // goes away (e.g. the whole app tearing down mid-switch) must not leak.
  useEffect(() => {
    return () => {
      const url = frozenOpeningPreviewRef.current?.url ?? urlToReleaseRef.current;
      if (url) releaseOpeningPreviewUrl(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Compare view (compare pack): resolve which mode the compare pane is
  // showing, for the badge label only (the render effect above computes the
  // SAME thing to drive the actual compareRender call — kept as two small
  // derivations rather than lifting one to a ref, since this one is cheap and
  // only feeds text).
  const compareOutputs = graph.nodes.filter((n) => n.kind === 'output');
  const compareResolvedActiveId =
    (activeOutputId && compareOutputs.some((n) => n.id === activeOutputId) && activeOutputId) ||
    compareOutputs[0]?.id;
  const compareModeBNode =
    compareOutputId && compareOutputId !== compareResolvedActiveId
      ? compareOutputs.find((n) => n.id === compareOutputId)
      : undefined;

  // Embedded-preview-first opening: rotate the overlay to match the bare
  // JPEG's own EXIF orientation (round-8 fix — see appStore.ts's
  // openingPreview.flip / sonyLensProfile.ts's EmbeddedPreview.flip doc
  // comments for why the bytes need this at all). Same code space as
  // RawDecoder's flip: 0=none, 3=180°, 5=90°CCW, 6=90°CW. Reads the FROZEN
  // value (item F) so the rotation stays correct through the pendingSwitch
  // gap too, not just while imageStatus is still 'loading'.
  const frozenPreview = frozenOpeningPreviewRef.current;
  const previewRotateDeg =
    frozenPreview?.flip === 6 ? 90 : frozenPreview?.flip === 5 ? -90 : frozenPreview?.flip === 3 ? 180 : 0;
  const previewSwap = previewRotateDeg === 90 || previewRotateDeg === -90;
  // Only a ±90° rotation needs the FRAME's own pixel box (object-fit: contain
  // math changes when content and container swap which axis is limiting —
  // see the doc comment on previewImgStyle below); 0°/180° reuse the
  // existing inset:0 sizing unchanged, so this stays null (and unobserved)
  // for the overwhelmingly common unrotated case.
  const [openingPreviewFrame, setOpeningPreviewFrame] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!(showOpeningPreview && previewSwap)) {
      setOpeningPreviewFrame(null);
      return;
    }
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const r = container.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setOpeningPreviewFrame({ width: r.width, height: r.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
  }, [showOpeningPreview, previewSwap]);
  // The overlay <img>'s inline style override: for 0°, none (unchanged
  // pre-round-8 behavior — className alone gives inset:0/100%/100%/contain).
  // For 180°, just add the rotation in place (aspect is unchanged by a
  // half-turn, so the existing inset:0 sizing/object-fit math still holds).
  // For ±90°, object-fit: contain alone isn't enough: the <img>'s own box
  // (not just its painted content) needs to be the TRANSPOSE of the frame,
  // sized explicitly from the frame's real pixel box + the source aspect, so
  // that after the rotate transform the element's rendered bounding box
  // (what getBoundingClientRect reports, and what verify-preview's portrait
  // check reads) is the correctly-oriented, tightly-fit rectangle rather
  // than the frame's own (still-landscape-panel-shaped) box.
  let previewImgStyle: React.CSSProperties | undefined;
  if (previewRotateDeg === 180) {
    previewImgStyle = { transform: 'rotate(180deg)' };
  } else if (previewSwap && openingPreviewFrame && frozenPreview) {
    const correctedW = frozenPreview.height;
    const correctedH = frozenPreview.width;
    const scale = Math.min(openingPreviewFrame.width / correctedW, openingPreviewFrame.height / correctedH);
    const renderW = correctedW * scale;
    const renderH = correctedH * scale;
    previewImgStyle = {
      position: 'absolute',
      top: '50%',
      left: '50%',
      width: `${renderH}px`,
      height: `${renderW}px`,
      transform: `translate(-50%, -50%) rotate(${previewRotateDeg}deg)`,
    };
  } else if (previewSwap) {
    // Frame not measured yet (first paint before the layout effect above
    // runs) — fall back to the unrotated sizing rather than distort; the
    // layout effect resolves this before the browser actually paints.
    previewImgStyle = undefined;
  }
  // Wipe layout: the compare pane covers the main one and is clipped to the
  // left of the divider, so both canvases share one box and one transform.
  const wipe = compareMode && compareLayout === 'wipe';
  const split = compareMode && !wipe;
  return (
    <div className="canvas-view">
      <div className="canvas-panes">
        <div
          ref={containerRef}
          className={`canvas-viewport${split ? ' canvas-viewport--compare-swap' : ''}`}
          style={{ visibility: overlayVisible ? 'hidden' : 'visible' }}
        >
          <canvas
            ref={canvasRef}
            className={`canvas-view-canvas${wbPicking || colorKeyPicking || maskDrawMode !== null || spotMode ? ' canvas-view-canvas--picking' : ''}`}
            style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}
            onClick={wbPicking ? handleWbPick : colorKeyPicking ? handleColorKeyPick : undefined}
            onPointerDown={maskDrawMode !== null ? handleMaskDrawPointerDown : spotMode ? handleSpotPointerDown : undefined}
            onPointerMove={spotMode ? handleSpotPointerMove : eyedropperArmed ? handleLoupePointerMove : undefined}
            onPointerLeave={spotMode ? handleSpotPointerLeave : eyedropperArmed ? handleLoupePointerLeave : undefined}
            data-testid="canvas-view-canvas"
          />
          {!overlayVisible && drawGesture && outputDims && anchorDims && (
            <MaskDrawOverlay
              mode={drawGesture.mode}
              start={drawGesture.start}
              current={drawGesture.current}
              view={view}
              canvasWidth={outputDims.width}
              canvasHeight={outputDims.height}
              geometry={inputGeometry}
              orientedWidth={anchorDims.width}
              orientedHeight={anchorDims.height}
              anchorShape={drawnMaskShape(drawGesture.mode, drawGesture.start, drawGesture.current)}
            />
          )}
          {!overlayVisible && !cropMode && selectedMaskNode && outputDims && anchorDims && (
            <MaskOverlay
              key={selectedMaskNode.id}
              node={selectedMaskNode}
              view={view}
              canvasWidth={outputDims.width}
              canvasHeight={outputDims.height}
              geometry={inputGeometry}
              orientedWidth={anchorDims.width}
              orientedHeight={anchorDims.height}
            />
          )}
          {!overlayVisible && !cropMode && spotMode && outputDims && anchorDims && (
            <SpotOverlay
              key={activeSpotsNode?.id ?? 'none'}
              node={activeSpotsNode}
              view={view}
              canvasWidth={outputDims.width}
              canvasHeight={outputDims.height}
              geometry={inputGeometry}
              orientedWidth={anchorDims.width}
              orientedHeight={anchorDims.height}
            />
          )}
          {!overlayVisible && spotDraft && outputDims && anchorDims && (
            <SpotDrawOverlay
              dst={spotDraft.dst}
              src={spotDraft.src}
              radius={spotBrushRadius}
              view={view}
              canvasWidth={outputDims.width}
              canvasHeight={outputDims.height}
              geometry={inputGeometry}
              orientedWidth={anchorDims.width}
              orientedHeight={anchorDims.height}
            />
          )}
          {/* Round-12 fix pack item 5: pre-placement brush-radius cursor —
              only while spot mode is active, the pointer is actually over the
              canvas (spotHoverPos), and no drag is in progress (spotDraft is
              null; SpotDrawOverlay above takes over once one starts). */}
          {!overlayVisible && spotMode && !spotDraft && spotHoverPos && outputDims && anchorDims && (
            <SpotBrushCursor
              pos={spotHoverPos}
              radius={spotBrushRadius}
              view={view}
              canvasWidth={outputDims.width}
              canvasHeight={outputDims.height}
              geometry={inputGeometry}
              orientedWidth={anchorDims.width}
              orientedHeight={anchorDims.height}
            />
          )}
          {!overlayVisible && eyedropperArmed && loupe && (
            <PixelLoupe source={canvasRef.current} point={loupe.point} bounds={loupe.bounds} />
          )}
          {!overlayVisible && compareMode && (
            <div
              className="compare-pane-badge"
              // Wipe: it rides just right of the divider (the top-right corner is the histogram's).
              style={wipe ? { left: `calc(${wipePosition * 100}% + 10px)` } : undefined}
              data-testid="compare-pane-badge-main"
            >
              {t.current}
            </div>
          )}
        </div>
        {/* Compare view (compare pack): a SECOND pane, ALWAYS mounted once an
            image exists — never conditionally on compareMode — so its canvas
            is transferred to the render worker exactly ONCE per image session
            (transferControlToOffscreen itself is not idempotent, unlike
            client.initCompare's own guard — see renderClient.ts); toggling
            compare on/off only flips CSS visibility below, it never remounts
            the canvas element. It does NOT bind its own pan/zoom listeners —
            useCanvasViewport only ever attaches to `containerRef` above — this
            pane's canvas just gets the exact same `view` transform applied to
            it, "shared viewport, events bind once" per the brief.
            Round-9 fix pack item 2 (LR convention: Before left, Current
            right): DOM order here is UNCHANGED for exactly the reason
            above — only flex `order` (canvas-viewport--compare-swap /
            canvas-compare-pane--compare-swap, styles.css) flips which pane
            renders on which side while compareMode is active. Each badge is
            a child of its own pane, so it moves with it for free. */}
        {image && (
          <div
            className={`canvas-compare-pane${
              wipe ? ' canvas-compare-pane--wipe' : split ? ' canvas-compare-pane--compare-swap' : ' canvas-compare-pane--hidden'
            }`}
            style={wipe ? { clipPath: `inset(0 ${(1 - wipePosition) * 100}% 0 0)` } : undefined}
            data-testid="compare-pane"
          >
            <canvas
              ref={compareCanvasRef}
              className="compare-canvas-el"
              style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}
              data-testid="compare-canvas"
            />
            {!overlayVisible && compareMode && (
              <div className="compare-pane-badge" data-testid="compare-pane-badge">
                {compareDocOverride ? t.diskDiff : compareModeBNode ? outputName(compareModeBNode) : t.before}
              </div>
            )}
          </div>
        )}
        {!overlayVisible && wipe && <WipeDivider />}
      </div>
      {/* CropOverlay renders OUTSIDE .canvas-panes (which clips overflow to
          the zoomed/panned canvas via each pane's own .canvas-viewport)
          rather than inside it: the LR-style rotate zones (UX pack B §2) sit
          ~34px past each corner, and whenever the fitted image touches the
          viewport edge along an axis (routine in 'fit' mode — a landscape
          photo in a similarly-shaped viewport has ~0 vertical margin) that
          would clip the rotate zone right where it's needed. Position/
          transform math is unaffected: .canvas-panes is itself
          `position:absolute; inset:0` inside this same `.canvas-view`
          (position:relative), so both siblings share the identical (0,0)
          origin — only the clipping differs. Crop mode is itself a modal
          tool mutually exclusive with compare (deactivateOtherTools,
          appStore.ts), so there is never a second pane to worry about here. */}
      {!overlayVisible && cropMode && outputDims && (
        <CropOverlay
          view={view}
          canvasWidth={outputDims.width}
          canvasHeight={outputDims.height}
          setViewFree={setViewFree}
          onBarHeight={setCropBarHeight}
        />
      )}
      {/* Spot-mode brush-radius transient readout (round-10 fix pack item 7):
          `position: fixed` at the last known cursor's CLIENT coords (set by
          the wheel/`[`/`]` handlers above) — deliberately NOT inside the
          pan/zoom-transformed .canvas-viewport, since this is a screen-space
          tooltip, not an image-space overlay like CropOverlay/MaskOverlay. */}
      {spotRadiusReadout && (
        <div
          className="spot-radius-readout"
          data-testid="spot-radius-readout"
          style={{ left: spotRadiusReadout.x, top: spotRadiusReadout.y }}
        >
          {spotRadiusReadout.text}
        </div>
      )}
      {!overlayVisible && <HistogramPanel />}
      {!overlayVisible && showBefore && (
        <div className="before-badge" data-testid="before-badge">
          {t.before}
        </div>
      )}
      {/* Inspect mode (per-node-preview pack, tier 2): App.tsx's Escape chain
          and an image switch (appStore.ts's openImageByPath) both clear
          inspectNodeId the same way this ✕ button does — one single source
          of truth (setInspectNode(null)), three ways to reach it. */}
      {!overlayVisible && inspectedNode && (
        <div className="canvas-inspect-badge" data-testid="inspect-badge">
          <span>{t.inspecting(nodeName(inspectedNode, fileName))}</span>
          <IconButton
            variant="ghost"
            label={t.stopInspecting}
            data-testid="inspect-exit"
            onClick={() => setInspectNode(null)}
          >
            <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" aria-hidden="true">
              <path d="M2 2l6 6M8 2l-6 6" />
            </svg>
          </IconButton>
        </div>
      )}
      {!overlayVisible && (
        <div className="canvas-controls">
          <Button
            onClick={toggleBefore}
            data-testid="view-before"
            aria-pressed={showBefore}
            tip={t.beforeTip}
          >
            {t.beforeButton}
          </Button>
          <Button
            onClick={toggleGrayscaleView}
            data-testid="view-grayscale"
            aria-pressed={grayscaleView}
            tip={t.grayscaleTip}
          >
            {t.grayscale}
          </Button>
          <ProofControls />
          <Button onClick={fit} data-testid="view-fit">
            {t.fit}
          </Button>
          <Button onClick={() => oneToOne()} data-testid="view-100">
            100%
          </Button>
          <span className="canvas-zoom-readout" data-testid="zoom-readout">
            {Math.round(view.scale * devicePixelRatio * 100)}%
          </span>
        </div>
      )}
      {/* Embedded-preview-first opening (the Lightroom trick): the ARW's own
          embedded camera JPEG, shown the instant extraction (no decode)
          succeeds. Item F (decode-completion flash fix): stays up through the
          SAME `pendingSwitch` gate the canvas itself waits on — not just
          while `imageStatus==='loading'` — so it never drops out before the
          real first frame has actually presented (see `showOpeningPreview`'s
          own doc comment above and `frozenOpeningPreviewRef`). Dead simple by
          design otherwise: no pan/zoom wiring, no crossfade (v1 — see
          ROADMAP), and it renders BEFORE (so, beneath) the "Decoding…"
          indicator below so that text stays readable over it. `gpuError`
          drops it immediately even so — a stale preview has no business
          surviving a GPU error on some OTHER already-ready image. */}
      {showOpeningPreview && frozenPreview && (
        <img
          src={frozenPreview.url}
          alt={t.cameraPreview}
          className="opening-preview-overlay"
          data-testid="opening-preview-overlay"
          style={previewImgStyle}
        />
      )}
      {showOpeningPreview && frozenPreview && (
        <div className="preview-badge" data-testid="preview-badge">
          {t.preview}
        </div>
      )}
      {overlayVisible && (
        <div className="canvas-overlay">
          {gpuError !== null ? (
            <span className="canvas-error">{t.renderFailed(gpuError)}</span>
          ) : (
            <>
              {imageStatus === 'idle' && <span>{t.openHint}</span>}
              {imageStatus === 'loading' && (
                // Round-10 fix pack item 4 ("decode… is easy to miss"): a
                // pill with a spinner, not a bare word lost in the empty
                // canvas. The ~150ms fade-in (CSS animation-delay below,
                // styles.css) means a fast JPEG open that never spends 150ms
                // in 'loading' never shows this at all — no flicker, no
                // layout shift (this chip sits inside the already-absolute
                // .canvas-overlay, so its opacity animating in reserves no
                // space of its own).
                <div className="canvas-loading-chip" data-testid="canvas-loading-chip">
                  <span className="canvas-loading-spinner" aria-hidden="true" />
                  {fileName && isRawFileName(fileName) ? t.decodingRaw : t.loading}
                </div>
              )}
              {imageStatus === 'error' && <span className="canvas-error">{t.decodeFailed(imageError ?? '')}</span>}
            </>
          )}
        </div>
      )}
      {/* Round-12 fix pack item 3: same chip as above, but OUTSIDE the
          overlayVisible block — a settings re-decode keeps imageStatus at
          'ready' the whole time (reloadImageForSettings is a pixel refresh,
          not a re-open; overlayVisible must stay false so the canvas itself
          stays visible/interactive), so this needs its own render path
          rather than extending the 'loading' branch above. Same class names
          (same 150ms CSS fade-in, same visual pill) — just a generic label,
          per the brief, rather than the RAW/JPEG-specific text above. */}
      {!overlayVisible && settingsReloading && (
        <div className="canvas-overlay">
          <div className="canvas-loading-chip" data-testid="canvas-loading-chip">
            <span className="canvas-loading-spinner" aria-hidden="true" />
            {t.decodingRaw}
          </div>
        </div>
      )}
    </div>
  );
}
