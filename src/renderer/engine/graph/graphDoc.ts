/**
 * GraphDoc: the JSON-serializable node-graph document. This is the app's
 * source of truth — the node editor renders it, the GPU pass chain executes
 * it, and (in a later milestone) it is what gets saved to disk and versioned
 * in git. Node positions live here for that reason.
 */
import { BLEND_KIND, BLEND_PARAM_DEFS, CUSTOM_KIND, OPS, isOpKind, packBlendUniform, type OpKind } from './ops';
import { blendModeRgb } from './blendModes';
import {
  clampParametricCurve,
  compileDevelop,
  defaultDevelopParams,
  defaultParametricCurve,
  PARAMETRIC_REGIONS,
  PARAMETRIC_SPLITS,
  profileDomain,
  profileSource,
  type DevelopParams,
  type ParametricCurveParams,
  type PassSpec,
} from './developNode';
import { profileForModel, PROFILE_LATTICE_N } from '../color/profileFit';
import { sanitizeBaseTone } from '../color/baseTone';
import { bakeWbCorrectedLattice } from '../color/wbCorrectedProfile';
import {
  createDefaultCustomShaderParams,
  getCustomShaderArtifact,
  packCustomShaderUniforms,
  DEFAULT_CUSTOM_SHADER_SRC,
  WGSL_IDENT_RE,
  type CustomShaderParam,
  type CustomShaderParams,
} from './customShaderNode';
import { DEFAULT_WB_MODEL, type WbModel } from '../color/whiteBalance';
import { DEHAZE_NEUTRAL_ADAPTATION, openPhotoDehazeAdaptation } from '../color/dehazeAdaptation';
import { sanitizeCurvePoints } from '../color/toneCurve';
import {
  cpuMaskShape,
  defaultMaskParams,
  MASK_KIND,
  MASK_PERSP_WGSL,
  MASK_WGSL,
  packMaskPerspUniform,
  packMaskUniform,
  sanitizeMaskParams,
  type MaskParams,
  type MaskShape,
} from './maskNode';
import {
  defaultSpotsParams,
  packSpotsPerspUniform,
  packSpotsUniform,
  sanitizeSpotsParams,
  SPOTS_KIND,
  SPOTS_PERSP_WGSL,
  SPOTS_WGSL,
  type SpotsParams,
  type Spot,
} from './spotsNode';
import { defaultImageParams, IMAGE_KIND, imageBaseName, sanitizeImageParams, type ImageParams } from './imageNode';
import { defaultExternalParams, EXTERNAL_KIND, isIdentityExternal, sanitizeExternalParams, type ExternalParams } from './externalNode';
import { defaultDenoiseParams, DENOISE_KIND, isIdentityDenoise, sanitizeDenoiseParams, type DenoiseParams } from './denoiseNode';
import {
  buildLut1DWgsl,
  defaultLutParams,
  isIdentityLut,
  LUT_KIND,
  packLut1DStorage,
  sanitizeLutParams,
  type LutParams,
} from './lutNode';
import { applyCubeLutCpu, type CubeLut } from '../color/lutCube';
import {
  defaultLocalToneParams,
  isIdentityLocalTone,
  LOCALTONE_KIND,
  sanitizeLocalToneParams,
  type LocalToneParams,
} from './localToneNode';
import { REROUTE_KIND } from './rerouteNode';
import { anchorPerspectiveMap, maskShapeAnchorToOutput, maskShapeOutputToAnchor, spotAnchorToOutput, spotOutputToAnchor } from './anchorSpace';
import { isExportColorSpace, isExportSharpen, type ExportColorSpace, type ExportMetadataPolicy, type ExportSharpen, type PhotoFlag } from '../../../../shared/ipc';
// Type-only — presetFamilies.ts imports runtime symbols (DEVELOP_KIND etc.)
// FROM this module, so a value-level import back here would be circular;
// `import type` is erased at compile time and carries no runtime edge.
import type { PresetFamilyId } from './presetFamilies';
import type { PerspectiveValues } from './perspective';

export const DEVELOP_KIND = 'Develop';

export type GraphNodeKind =
  | 'input'
  | 'output'
  | OpKind
  | typeof CUSTOM_KIND
  | typeof BLEND_KIND
  | typeof DEVELOP_KIND
  | typeof MASK_KIND
  | typeof SPOTS_KIND
  | typeof IMAGE_KIND
  | typeof EXTERNAL_KIND
  | typeof DENOISE_KIND
  | typeof LUT_KIND
  | typeof LOCALTONE_KIND
  | typeof REROUTE_KIND;

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  position: { x: number; y: number };
  /** Op parameters, keyed by OpParamDef.key. Absent for input/output. */
  params?: Record<string, number>;
  /** Sectioned Develop parameters; only for kind 'Develop'. */
  develop?: DevelopParams;
  /** customShader payload (code + GUI params); only for kind 'custom'. */
  shader?: CustomShaderParams;
  /** Non-destructive crop + straighten; only for kind 'input'. */
  geometry?: GeometryParams;
  /** Manual lens corrections (distortion/CA/vignette); only for kind 'input'. */
  lens?: LensParams;
  /** Analytic mask shapes; only for kind 'mask' (masks milestone). */
  mask?: MaskParams;
  /** Non-destructive clone-circle list (spot removal, task #50); only for kind 'spots'. */
  spots?: SpotsParams;
  /** Referenced-file path (composite/mask-by-another-file feature); only for kind 'image'. */
  image?: ImageParams;
  /** External-tool hook node (denoise v1, task #41): command template + color-boundary toggle; only for kind 'external'. */
  external?: ExternalParams;
  /** In-engine ML denoise (denoise v2, stage 1): output-blend strength; only for kind 'denoise'. */
  denoise?: DenoiseParams;
  /** LUT import node (docs/brief-bank/lut-import-node.md): referenced .cube file + input-space selector + amount; only for kind 'lut'. */
  lut?: LutParams;
  /**
   * Local-adaptive tone node (docs/research/local-adaptive-tone.md; STAGE
   * 1d — global-reference + small-radius base/detail split): shadows/
   * highlights params, EXPERIMENTAL and opt-in — only for kind 'localtone'.
   * Spatial class, no CPU mirror (see localToneNode.ts's module doc comment).
   */
  localtone?: LocalToneParams;
  /**
   * Bypass toggle (node bypass feature, Resolve's Ctrl+D): absent/false =
   * active (default). Legal on every 1-in/1-out chain kind (ops, custom,
   * Develop, mask, spots, external) plus blend — see isBypassableNodeKind and
   * buildPlan's resolve() for what "bypassed" means per kind (chain kinds and
   * blend resolve to their input(s) exactly like an identity-valued node;
   * a disabled MASK node additionally makes any blend consuming it via the
   * 'mask' edge treat that edge as absent, not just resolve the mask node to
   * its own upstream color). NOT legal on 'input'/'output'/'image' (a source
   * has nothing sensible to bypass TO) — the UI never offers the toggle
   * there and appStore's toggleNodeDisabled no-ops if asked anyway. Additive
   * to schemaVersion 4 (no version bump): serialized only when true; a doc
   * with disabled nodes opened by an OLDER build that doesn't know this key
   * round-trips it verbatim (DESIGN §9 unknown-field passthrough) but RENDERS
   * every node ACTIVE, since old buildPlan code never reads it — acceptable
   * forward-compat behavior (worth noting for anyone debugging "why does
   * this look different in an older build"), not a data-loss risk.
   */
  disabled?: boolean;
  /**
   * Blend mode (docs/spec/features-next-2.md §E); only rendered on kind
   * 'blend'. Absent = 'normal' — 'normal' and '' are never written. Typed
   * `unknown` on purpose: whatever a file holds here — a mode this build
   * does not know, a non-string, the key on a non-blend node — renders as
   * normal but round-trips verbatim on save. Read it for rendering through
   * nodeBlendMode(). Additive to schemaVersion 4 (no bump).
   */
  blendMode?: unknown;
  /** Display name; only meaningful for kind 'output' (default 'main' — see outputName()). */
  name?: string;
  /**
   * Per-output export setting overrides (per-output export settings design
   * note); only meaningful for kind 'output'. All fields optional — an
   * ABSENT field inherits the export dialog's/CLI's value at export time
   * (see resolveExportSettings, the one place effective settings are
   * computed). Never present with zero keys on a parsed doc — parseGraphDoc
   * normalizes an all-absent payload back to `undefined`, same as `name`.
   */
  export?: ExportOverrides;
  /**
   * Linked-look state (docs/brief-bank/linked-looks.md §4, stage B): ONE
   * additive optional field, only ever meaningful on a Develop node (the
   * link is a property of the Develop node, per the parent spec's §4.3 —
   * the graph around it stays entirely free). `look` is the shared-look
   * slug (a file at `<projectDir>/shared-looks/<slug>.json`, the SAME
   * name+includes+graph shape presetDoc.ts already parses/serializes —
   * one format for presets and shared looks). `follows` lists the develop
   * families currently FOLLOWING that look (fork-on-touch removes a family
   * the moment any of its params are edited — see appStore.ts's
   * forkLinkedFamilies); `materializedFrom` is the sha256 of the shared
   * look file's own serialized bytes at the last time this node's values
   * were written from it (stage D's future drift detection reads it; this
   * stage only writes/maintains it).
   *
   * The photo's own values are ALWAYS fully materialized regardless of
   * `link` (parent spec §4.1) — an old reader/the CLI renders correctly
   * with this field entirely ignored, and deleting the shared look just
   * strips this field (render never moves). Sanitized by
   * sanitizeDevelopLink (never throws — a malformed/absent link degrades
   * quietly to "not linked", since a photo's rendering must never depend
   * on this metadata being well-formed).
   */
  link?: DevelopLink;
}

/**
 * See GraphNode.link's doc comment. `follows` intentionally keeps any
 * string a NEWER build wrote (not narrowed to known ids at the sanitizer
 * level) — same forward-compat posture as ParsedPreset.includes; callers
 * that need to act on it semantically filter with presetFamilies.ts's
 * isKnownFamilyId/isDevelopFamily first.
 */
export interface DevelopLink {
  look: string;
  follows: PresetFamilyId[];
  materializedFrom: string;
}

/**
 * Normalize an untrusted `link` payload; NEVER throws (unlike sanitizeLens)
 * — link metadata is purely additive sync state, and materialization
 * (GraphNode.link's doc comment) means a photo's rendering is always
 * correct with it dropped entirely, so a malformed value degrades quietly
 * to "not linked" rather than taking the whole document down (same lenient
 * posture as sanitizeRating/sanitizeFlag). Absent (every prior schema
 * version, and any node this stage doesn't touch) sanitizes to `undefined`.
 */
export function sanitizeDevelopLink(raw: unknown): DevelopLink | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const src = raw as { look?: unknown; follows?: unknown; materializedFrom?: unknown };
  if (typeof src.look !== 'string' || src.look.trim() === '') return undefined;
  const follows = Array.isArray(src.follows) ? src.follows.filter((f): f is string => typeof f === 'string') : [];
  const materializedFrom = typeof src.materializedFrom === 'string' ? src.materializedFrom : '';
  return { look: src.look, follows: follows as PresetFamilyId[], materializedFrom };
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  /**
   * Which input port of a multi-input node this edge feeds: 'a'/'b' for
   * blend's base/overlay, 'mask' for blend's optional mask input; absent =
   * the target node's primary (only) input. Serialized as `port` in schema
   * v3 (see serializeGraphDoc/parseGraphDoc); this internal field name is
   * unchanged from before v3 to minimize churn at every call site already
   * keyed on `targetHandle`.
   */
  targetHandle?: 'a' | 'b' | 'mask';
}

export interface GraphDoc {
  version: 1;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export type AddableKind =
  | OpKind
  | typeof CUSTOM_KIND
  | typeof BLEND_KIND
  | typeof MASK_KIND
  | typeof SPOTS_KIND
  | typeof IMAGE_KIND
  | typeof EXTERNAL_KIND
  | typeof DENOISE_KIND
  | typeof LUT_KIND
  | typeof LOCALTONE_KIND
  | 'output';

/**
 * The blend mode a node renders with: its `blendMode` when that is a string
 * on a blend node, else undefined (= normal). An unknown string passes
 * through here and blendModeCode maps it to normal.
 */
export function nodeBlendMode(node: GraphNode): string | undefined {
  return node.kind === BLEND_KIND && typeof node.blendMode === 'string' ? node.blendMode : undefined;
}

/** Output node's display name, defaulting the unset/blank case to 'main' (spec §6). */
export function outputName(node: GraphNode): string {
  return node.name?.trim() || 'main';
}

/**
 * Human-readable label for a graph node — the single source of truth for
 * NodeEditorPanel's node bodies AND CanvasView's inspect-mode badge (per-
 * node-preview pack), so the two never drift apart. `fileName` is only used
 * by the input node's own label.
 */
export function nodeLabel(node: GraphNode, fileName: string | null): string {
  if (node.kind === 'input') return fileName ? `input — ${fileName}` : 'input';
  if (node.kind === 'output') return `output (sRGB) — ${outputName(node)}`;
  if (node.kind === DEVELOP_KIND) return 'Develop';
  if (node.kind === CUSTOM_KIND) return 'custom (wgsl)';
  if (node.kind === BLEND_KIND) return 'blend';
  if (node.kind === MASK_KIND) return 'mask';
  if (node.kind === SPOTS_KIND) return 'spots';
  if (node.kind === IMAGE_KIND) {
    const path = node.image?.path ?? '';
    return path ? `image — ${imageBaseName(path)}` : 'image';
  }
  if (node.kind === EXTERNAL_KIND) return 'external';
  if (node.kind === DENOISE_KIND) return 'denoise';
  if (node.kind === LUT_KIND) {
    const path = node.lut?.path ?? '';
    return path ? `lut — ${imageBaseName(path)}` : 'lut';
  }
  if (node.kind === LOCALTONE_KIND) return 'local tone';
  if (node.kind === REROUTE_KIND) return 'reroute';
  if (isOpKind(node.kind)) return OPS[node.kind].label.toLowerCase();
  return node.kind;
}

/**
 * True for every node kind the bypass toggle (plain `m` / the node body's
 * bypass button) may target — every 1-in/1-out chain kind plus blend. 'input',
 * 'output', and 'image' are excluded: a source node has nothing upstream to
 * bypass TO (see GraphNode.disabled's doc comment); so is 'reroute', which
 * already passes its input through unchanged (rerouteNode.ts). Shared by
 * appStore's toggleNodeDisabled (the single writer of `disabled`) and the
 * UI (App.tsx's `m` handler, NodeEditorPanel's bypass button) so both agree
 * on exactly the same set without duplicating the exclusion list.
 */
export function isBypassableNodeKind(kind: GraphNodeKind): boolean {
  return kind !== 'input' && kind !== 'output' && kind !== IMAGE_KIND && kind !== REROUTE_KIND;
}

// --- Export overrides: per-output export settings ---------------------------
//
// A "main" full-res output and a "web" 2048px/q80 output are often the SAME
// doc — this lets each output node carry its own export quality/maxDim/
// metadata/colorSpace/sharpen, with the export dialog's/CLI's own controls as the
// fallback for whatever a given output doesn't override. Node-resident (not
// a dialog-side map keyed by output id) because the sidecar IS the document:
// "this output is the 2048px web export" is intent that should travel with
// the doc through git, presets, and the CLI.

/**
 * All fields optional; an ABSENT key means "inherit the dialog's/CLI's
 * value". `maxDim`'s own explicit `null` (force full resolution) IS a real
 * override and must be distinguished from the key being absent — see
 * resolveExportSettings, which checks presence rather than using `??`
 * (which would treat both as nullish and silently discard the override).
 */
export interface ExportOverrides {
  quality?: number;
  maxDim?: number | null;
  metadata?: ExportMetadataPolicy;
  /** 'adobergb' is stored under another key on disk (serializeExportOverrides). */
  colorSpace?: ExportColorSpace;
  /** Output sharpening (docs/spec/features-next-2.md F). */
  sharpen?: ExportSharpen;
}

/** True when `node` sets `key` itself; a present `maxDim: null` (full resolution) counts. */
export function hasExportOverride(node: GraphNode | undefined, key: keyof ExportOverrides): boolean {
  return !!node?.export && Object.prototype.hasOwnProperty.call(node.export, key);
}

/** The node's overrides minus `key`; every other key stays, the ones this build does not know included. */
export function withoutExportOverride(node: GraphNode, key: keyof ExportOverrides): ExportOverrides {
  const next: ExportOverrides = { ...node.export };
  delete next[key];
  return next;
}

/**
 * Effective export settings for one output node: each field of `node.export`
 * wins when PRESENT (independently — quality can be overridden while maxDim/
 * metadata/colorSpace still inherit); otherwise `fallbacks` (the export
 * dialog's controls, or the CLI's --quality/--max-dim/--metadata/--colorspace/
 * --sharpen) applies. Only these known fields are returned — an unknown key
 * sanitizeExportOverrides kept on the node never reaches the encoder. This is the ONE place effective settings are computed — appStore's
 * exportOnePath calls it, which every export path (UI's exportImage/
 * exportSelectedOutputs, and the headless CLI's runCliRender) funnels through.
 */
export function resolveExportSettings(node: GraphNode | undefined, fallbacks: ExportOverrides): ExportOverrides {
  const ov = node?.export;
  const has = (key: keyof ExportOverrides) => hasExportOverride(node, key);
  return {
    quality: has('quality') ? ov!.quality : fallbacks.quality,
    maxDim: has('maxDim') ? ov!.maxDim : fallbacks.maxDim,
    metadata: has('metadata') ? ov!.metadata : fallbacks.metadata,
    colorSpace: has('colorSpace') ? ov!.colorSpace : fallbacks.colorSpace,
    sharpen: has('sharpen') ? ov!.sharpen : fallbacks.sharpen,
  };
}

/**
 * Core of describeExportOverrides, decoupled from GraphNode (virtual-copy.md,
 * filmstrip count-badge popover): main's projectPhotosStatus handler reads a
 * CLOSED look's raw `export` fields straight off JSON (it can't import this
 * module — see extractWrapperMeta's own doc comment in src/main/index.ts) and
 * ships them to the renderer as shared/ipc.ts's FolderImageOutputMeta, which
 * mirrors ExportOverrides' field shape exactly so it can be formatted here,
 * reusing the SAME badge text every export-dialog row already shows.
 */
export function describeExportOverridesRaw(e: ExportOverrides | null | undefined): string | null {
  if (!e) return null;
  const parts: string[] = [];
  if (e.quality !== undefined) parts.push(`q${e.quality}`);
  if ('maxDim' in e) parts.push(e.maxDim === null ? 'full-res' : `${e.maxDim}px`);
  if (e.metadata !== undefined) parts.push(`exif:${e.metadata}`);
  if (e.colorSpace !== undefined) parts.push(e.colorSpace);
  if (e.sharpen !== undefined) parts.push(`sharpen:${e.sharpen}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * Compact badge text for the export dialog's output-selector rows (e.g.
 * "q80 · 2048px"); null when the node carries no overrides at all. Only the
 * fields actually overridden appear, in a fixed order.
 */
export function describeExportOverrides(node: GraphNode | undefined): string | null {
  return describeExportOverridesRaw(node?.export);
}

const KNOWN_EXPORT_OVERRIDE_KEYS: ReadonlySet<string> = new Set(['quality', 'maxDim', 'metadata', 'colorSpace', 'sharpen']);

/**
 * Normalize an untrusted export-overrides payload; absent/empty → `{}` (the
 * caller — parseGraphDoc — normalizes an all-empty result back to `undefined`
 * on the node, same as `name`). Throws on structural garbage, sanitizeLens
 * style. `maxDim` alone distinguishes "absent" (`in`) from `null` (explicit
 * full-res override) — see ExportOverrides's doc comment.
 *
 * Keys this build does not know ride through unchanged (spec F4), so a newer
 * build's override survives this build's load→save; the known keys are
 * validated as before. Builds before output sharpening dropped every unknown
 * key here, `sharpen` included (docs/sidecar-spec.md).
 */
export function sanitizeExportOverrides(raw: unknown, nodeId: string): ExportOverrides {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null) throw new Error(`${nodeId}.export must be an object`);
  const src = raw as Record<string, unknown>;
  const out: ExportOverrides & Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (!KNOWN_EXPORT_OVERRIDE_KEYS.has(k) && k !== '__proto__' && v !== undefined) out[k] = v;
  }
  if (src.quality !== undefined) {
    const q = src.quality;
    if (typeof q !== 'number' || !Number.isFinite(q)) throw new Error(`${nodeId}.export.quality must be a finite number`);
    out.quality = Math.min(100, Math.max(1, Math.round(q)));
  }
  if ('maxDim' in src && src.maxDim !== undefined) {
    const m = src.maxDim;
    if (m !== null && (typeof m !== 'number' || !Number.isFinite(m) || m <= 0)) {
      throw new Error(`${nodeId}.export.maxDim must be null or a positive finite number`);
    }
    out.maxDim = m as number | null;
  }
  if (src.metadata !== undefined) {
    if (src.metadata !== 'all' && src.metadata !== 'minimal' && src.metadata !== 'none') {
      throw new Error(`${nodeId}.export.metadata must be all|minimal|none`);
    }
    out.metadata = src.metadata;
  }
  if (src.colorSpace !== undefined) {
    if (!isExportColorSpace(src.colorSpace)) throw new Error(`${nodeId}.export.colorSpace must be srgb|p3|adobergb`);
    out.colorSpace = src.colorSpace;
  }
  // The on-disk form of 'adobergb' (serializeExportOverrides). A colorSpace
  // next to it was set later by a build that does not know the key, so it wins.
  if (out.colorSpaceExt === 'adobergb') {
    out.colorSpace ??= 'adobergb';
    delete out.colorSpaceExt;
  }
  if (src.sharpen !== undefined) {
    if (!isExportSharpen(src.sharpen)) throw new Error(`${nodeId}.export.sharpen must be none|low|standard|high`);
    out.sharpen = src.sharpen;
  }
  return out;
}

/**
 * An output's on-disk `export`: 'adobergb' goes under `colorSpaceExt`. Builds
 * before it reject a look whose `colorSpace` is not srgb|p3, but keep and
 * ignore a key they do not know, so there the output just inherits its color
 * space. Any other overrides ⇒ the same bytes as before 'adobergb' existed.
 */
function serializeExportOverrides(overrides: ExportOverrides): Record<string, unknown> {
  if (overrides.colorSpace !== 'adobergb') return { ...overrides };
  const { colorSpace, ...rest } = overrides;
  return { ...rest, colorSpaceExt: colorSpace };
}

export function defaultParams(
  kind: Exclude<
    AddableKind,
    | typeof CUSTOM_KIND
    | typeof MASK_KIND
    | typeof SPOTS_KIND
    | typeof IMAGE_KIND
    | typeof EXTERNAL_KIND
    | typeof DENOISE_KIND
    | typeof LUT_KIND
    | typeof LOCALTONE_KIND
    | 'output'
  >
): Record<string, number> {
  const defs = kind === BLEND_KIND ? BLEND_PARAM_DEFS : OPS[kind].params;
  return Object.fromEntries(defs.map((p) => [p.key, p.default]));
}

/** The default document (spec §3): input → Develop → output, all neutral. */
export function defaultGraphDoc(): GraphDoc {
  return {
    version: 1,
    nodes: [
      { id: 'in', kind: 'input', position: { x: 20, y: 60 }, geometry: defaultGeometryParams(), lens: defaultLensParams() },
      { id: 'dev', kind: DEVELOP_KIND, position: { x: 220, y: 60 }, develop: defaultDevelopParams() },
      { id: 'out', kind: 'output', position: { x: 420, y: 60 } },
    ],
    edges: [
      { id: 'e0', source: 'in', target: 'dev' },
      { id: 'e1', source: 'dev', target: 'out' },
    ],
  };
}

/** Provenance block persisted with the graph (spec §3). */
export interface SidecarSource {
  fileName: string;
  cameraModel?: string;
  kind: 'raw' | 'jpg';
}

/** The parsed sidecar: the graph plus its wrapper metadata. */
export interface SidecarDoc {
  graph: GraphDoc;
  source?: SidecarSource;
  createdAt?: string;
  /**
   * Star rating 0..5 (ratings pack): metadata about the PHOTO, not the look
   * — it sits next to `createdAt` on the wrapper, not inside `graph`, so
   * rating a photo never touches develop history (see appStore.ts's
   * setRating, which deliberately never calls pushHistory). Always present
   * (0 = unrated, the default for every doc with no `rating` key at all —
   * see sanitizeRating); serializeGraphDoc omits the key entirely at 0 to
   * keep an unrated sidecar's JSON exactly as before this pack existed.
   */
  rating: number;
  /**
   * Photo path relative to the PROJECT dir (absolute if out-of-tree) —
   * project-storage migration (stage 1, docs/brief-bank/project-storage.md):
   * a look file knows which photo it belongs to, since it no longer lives
   * next to it. Absent on legacy adjacent sidecars (they parse forever —
   * principle 9 — just without this field) and on presets/captureLook
   * output (a preset is a look, not a per-photo document — presetDoc.ts's
   * captureLook never passes one to serializeGraphDoc).
   */
  photo?: string;
  /**
   * Cheap content fingerprint of the photo file (project-storage migration,
   * stage 3 — docs/brief-bank/project-storage.md's "Missing photos"
   * section): the hex string main's `fingerprintFile` IPC computes (see
   * src/main/index.ts's computeFingerprint doc comment for the exact byte
   * recipe — it is a forever-stable contract, since Relink compares a
   * candidate file's freshly computed fingerprint against this stored
   * value). Absent on every look saved before stage 3 shipped and on
   * presets/captureLook output (same reasoning as `photo` above) — a look
   * with no fingerprint simply can't auto-verify a relink candidate.
   */
  fingerprint?: string;
  /**
   * Pick/reject flag (reject-flag pack, docs/brief-bank/reject-flag.md):
   * metadata about the PHOTO, like `rating` — an independent axis (LR-
   * consistent: rejecting a photo never clears its rating, and neither field
   * ever touches develop history). Identity-omission convention, same as
   * `photo`/`fingerprint` above — absent means unflagged, `serializeGraphDoc`
   * never writes a literal `flag: null`. Sanitizer (`sanitizeFlag`) drops any
   * value other than `'pick'`/`'reject'` quietly rather than rejecting the
   * whole document — a malformed flag's safe fallback is just "unflagged".
   */
  flag?: PhotoFlag;
  /** Unrecognized wrapper-level keys (DESIGN §9 passthrough) — round-tripped verbatim by serializeGraphDoc. */
  unknown?: Record<string, unknown>;
}

export const SIDECAR_SCHEMA_VERSION = 4;

/** Rating stars, 0 (unrated) .. 5. */
export const MAX_RATING = 5;

/**
 * Normalize an untrusted `rating` payload to an integer 0..MAX_RATING;
 * anything non-numeric/out-of-range/absent sanitizes quietly to 0 (unrated)
 * rather than throwing — a malformed rating must never take the rest of an
 * otherwise-good sidecar down with it (unlike e.g. sanitizeLens, which throws
 * on structural garbage because a bad lens field has no safe fallback other
 * than "reject the whole doc"; a bad rating's safe fallback is just
 * "unrated"). Shared by parseGraphDoc, appStore's setRating action, and the
 * headless CLI's cheap `--min-rating` sidecar read.
 */
export function sanitizeRating(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.min(MAX_RATING, Math.max(0, Math.round(raw)));
}

/**
 * Normalize an untrusted `flag` payload to `'pick' | 'reject' | undefined`;
 * anything else (a stray string, a stale/foreign value, absent) sanitizes
 * quietly to `undefined` (unflagged) — same lenient-coercion spirit as
 * `sanitizeRating` above, never throws. Shared by `parseGraphDoc` and the
 * headless CLI's cheap `--skip-rejected` sidecar read (appStore.ts's
 * readSidecarWrapperMetaCheap).
 */
export function sanitizeFlag(raw: unknown): PhotoFlag | undefined {
  return raw === 'pick' || raw === 'reject' ? raw : undefined;
}

// --- Geometry: non-destructive crop + straighten (input node only) ----------
//
// crop is normalized 0..1 in the ROTATED frame (i.e. it shares the source's
// width/height — rotation alone never changes canvas dims, only the crop
// fraction does). angle is degrees, -45..45 (straighten). Both default to the
// identity transform, so an untouched input node stays a bit-exact
// pass-through — the same invariant every other node kind upholds.

export interface GeometryCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Orientation: applied FIRST, before crop/rotate±45 — flipH (horizontal
 * mirror) happens BEFORE the quarterTurns rotation (documented order; see
 * RESAMPLE_SHADER's orientInverse for the exact inverse mapping). quarterTurns
 * counts 90° counter-clockwise-on-screen turns (same "+angle rotates the
 * displayed image CCW" convention the straighten pass already promises).
 * Identity = 0 turns, no flip — an untouched input node stays a bit-exact
 * pass-through, same invariant crop/angle uphold.
 */
export interface GeometryOrientation {
  quarterTurns: 0 | 1 | 2 | 3;
  flipH: boolean;
}

/**
 * Manual perspective (keystone) correction, -100..100 per axis, 0 = none
 * (docs/spec/perspective.md; the math, including k, lives only in
 * perspective.ts). REQUIRED in memory — even at zero — so typecheck finds
 * every place that rebuilds a geometry by hand. On disk it is NOT part of
 * `geometry`: it is a sibling `perspective` key on the input node, written
 * only when non-zero, folded in by parseGraphDoc and out by
 * serializeGraphDoc (an older build's sanitizeGeometry would drop it from
 * inside `geometry`; an unknown node key survives its save).
 */
export type GeometryPerspective = PerspectiveValues;

export interface GeometryParams {
  crop: GeometryCrop;
  angle: number;
  orientation: GeometryOrientation;
  perspective: GeometryPerspective;
}

/** Smallest allowed crop.w/h — keeps the resample from collapsing to a sliver. */
export const GEOMETRY_MIN_CROP_SIZE = 0.05;
const GEOMETRY_MAX_ANGLE = 45;
/** |vertical| and |horizontal| bound. */
export const GEOMETRY_MAX_PERSPECTIVE = 100;

export function defaultGeometryOrientation(): GeometryOrientation {
  return { quarterTurns: 0, flipH: false };
}

export function defaultGeometryPerspective(): GeometryPerspective {
  return { vertical: 0, horizontal: 0 };
}

export function defaultGeometryParams(): GeometryParams {
  return { crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0, orientation: defaultGeometryOrientation(), perspective: defaultGeometryPerspective() };
}

/** Both values 0 (or absent, for untyped debug-hook payloads) ⇒ no perspective. */
export function isIdentityPerspective(p: GeometryPerspective | undefined): boolean {
  return !p || (p.vertical === 0 && p.horizontal === 0);
}

export function isIdentityGeometry(g: GeometryParams): boolean {
  const o = g.orientation ?? defaultGeometryOrientation();
  return (
    isIdentityPerspective(g.perspective) &&
    g.angle === 0 &&
    g.crop.x === 0 &&
    g.crop.y === 0 &&
    g.crop.w === 1 &&
    g.crop.h === 1 &&
    o.quarterTurns === 0 &&
    o.flipH === false
  );
}

/**
 * Dims of the frame AFTER orientation (before crop): odd quarterTurns swap
 * width/height (a 90°/270° turn), even turns leave them unchanged. Shared by
 * computeOutputDims (sync UI sizing) and GraphRenderer.baseDims (GPU) so both
 * agree on the crop rectangle's reference frame.
 */
export function orientedDims(
  srcWidth: number,
  srcHeight: number,
  orientation: GeometryOrientation
): { width: number; height: number } {
  return orientation.quarterTurns % 2 === 1
    ? { width: srcHeight, height: srcWidth }
    : { width: srcWidth, height: srcHeight };
}

/**
 * Clamp an already-numeric geometry into valid ranges: w/h in
 * [GEOMETRY_MIN_CROP_SIZE, 1], x/y in [0, 1 - w/h] (crop never spills past the
 * rotated frame), angle in [-45, 45], perspective values in [-100, 100].
 * Used both by the sidecar sanitizer and by runtime mutations (drag handles,
 * the angle slider) so a stray value can never wedge the doc into an invalid
 * state. `orientation` passes through untouched (already validated by the
 * caller — sanitizeGeometry or a typed runtime literal); missing
 * `orientation`/`perspective` (older call sites / debug-hook payloads) falls
 * back to identity.
 */
export function clampGeometry(g: GeometryParams): GeometryParams {
  const w = Math.min(1, Math.max(GEOMETRY_MIN_CROP_SIZE, g.crop.w));
  const h = Math.min(1, Math.max(GEOMETRY_MIN_CROP_SIZE, g.crop.h));
  let x = Math.min(1, Math.max(0, g.crop.x));
  let y = Math.min(1, Math.max(0, g.crop.y));
  if (x + w > 1) x = 1 - w;
  if (y + h > 1) y = 1 - h;
  const angle = Math.min(GEOMETRY_MAX_ANGLE, Math.max(-GEOMETRY_MAX_ANGLE, g.angle));
  const orientation = g.orientation ?? defaultGeometryOrientation();
  const p = g.perspective ?? defaultGeometryPerspective();
  const clampP = (v: number) => Math.min(GEOMETRY_MAX_PERSPECTIVE, Math.max(-GEOMETRY_MAX_PERSPECTIVE, v));
  return { crop: { x, y, w, h }, angle, orientation, perspective: { vertical: clampP(p.vertical), horizontal: clampP(p.horizontal) } };
}

/**
 * Output dims for a decoded image of (srcWidth, srcHeight) under `doc`'s
 * input-node geometry — the same round(crop.w*srcW)/round(crop.h*srcH)
 * formula GraphRenderer applies, exposed here so the UI (viewport fit, canvas
 * sizing) can compute it SYNCHRONOUSLY from store state, without waiting on
 * the GPU renderer's own async setGraph()/render() round-trip.
 */
export function computeOutputDims(srcWidth: number, srcHeight: number, doc: GraphDoc): { width: number; height: number } {
  const inputNode = doc.nodes.find((n) => n.kind === 'input');
  const geometry = inputNode?.geometry ?? defaultGeometryParams();
  if (isIdentityGeometry(geometry)) return { width: srcWidth, height: srcHeight };
  const oriented = orientedDims(srcWidth, srcHeight, geometry.orientation ?? defaultGeometryOrientation());
  return {
    width: Math.max(1, Math.round(geometry.crop.w * oriented.width)),
    height: Math.max(1, Math.round(geometry.crop.h * oriented.height)),
  };
}

/**
 * Normalize an untrusted orientation payload; missing ⇒ identity default (old
 * sidecars with no `orientation` field load unchanged). Throws on structural
 * garbage, same convention as the rest of sanitizeGeometry.
 */
function sanitizeOrientation(raw: unknown, nodeId: string): GeometryOrientation {
  const base = defaultGeometryOrientation();
  if (raw === undefined) return base;
  if (typeof raw !== 'object' || raw === null) {
    throw new Error(`${nodeId}.geometry.orientation must be an object`);
  }
  const src = raw as Partial<Record<keyof GeometryOrientation, unknown>>;
  const quarterTurns = src.quarterTurns === undefined ? base.quarterTurns : src.quarterTurns;
  if (quarterTurns !== 0 && quarterTurns !== 1 && quarterTurns !== 2 && quarterTurns !== 3) {
    throw new Error(`${nodeId}.geometry.orientation.quarterTurns must be 0, 1, 2, or 3`);
  }
  const flipH = src.flipH === undefined ? base.flipH : src.flipH;
  if (typeof flipH !== 'boolean') throw new Error(`${nodeId}.geometry.orientation.flipH must be a boolean`);
  return { quarterTurns, flipH };
}

/**
 * Normalize the input node's untrusted sibling `perspective` payload:
 * absent ⇒ zero, a missing axis ⇒ 0, a non-object (an array included) or a
 * non-finite value throws (sanitizeGeometry style), out of range is clamped by clampGeometry.
 */
export function sanitizePerspective(raw: unknown, nodeId: string): GeometryPerspective {
  if (raw === undefined) return defaultGeometryPerspective();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${nodeId}.perspective must be an object`);
  const src = raw as Partial<Record<keyof GeometryPerspective, unknown>>;
  const num = (v: unknown, path: string): number => {
    if (v === undefined) return 0;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${path} must be a finite number`);
    return v;
  };
  return {
    vertical: num(src.vertical, `${nodeId}.perspective.vertical`),
    horizontal: num(src.horizontal, `${nodeId}.perspective.horizontal`),
  };
}

/**
 * Normalize an untrusted geometry payload; throws on non-finite numbers
 * (mergeDevelopParams style). A `perspective` found INSIDE `geometry` is
 * ignored (it is not stored there — see GeometryPerspective); the result
 * carries zero perspective and parseGraphDoc folds the sibling key in.
 */
export function sanitizeGeometry(raw: unknown, nodeId: string): GeometryParams {
  const base = defaultGeometryParams();
  if (typeof raw !== 'object' || raw === null) return base;
  const src = raw as { crop?: Partial<GeometryCrop>; angle?: unknown; orientation?: unknown };
  const num = (v: unknown, fallback: number, path: string): number => {
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`geometry ${path} must be a finite number`);
    return v;
  };
  return clampGeometry({
    crop: {
      x: num(src.crop?.x, base.crop.x, `${nodeId}.geometry.crop.x`),
      y: num(src.crop?.y, base.crop.y, `${nodeId}.geometry.crop.y`),
      w: num(src.crop?.w, base.crop.w, `${nodeId}.geometry.crop.w`),
      h: num(src.crop?.h, base.crop.h, `${nodeId}.geometry.crop.h`),
    },
    angle: num(src.angle, base.angle, `${nodeId}.geometry.angle`),
    orientation: sanitizeOrientation(src.orientation, nodeId),
    perspective: base.perspective,
  });
}

// --- Lens: manual lens corrections (distortion / CA / vignette recovery) ----
//
// Optical, like geometry, so it lives on the input node and is folded into
// the SAME resample pass as crop/straighten — the image is resampled once.
// Unlike geometry it never changes output dims (crop alone does). All four
// fields default to 0 = identity, so an untouched input node stays a
// bit-exact pass-through, same invariant geometry upholds.

/**
 * Sony embedded lens-profile toggle (task #34, F3b). The correction SPLINES
 * live on the decoded image (parsed from the ARW bytes — see
 * decodeWorker.ts / sonyLensProfile.ts); only this on/off flag is
 * document/sidecar state. DEFAULT enabled true on a fresh open WHEN the image
 * carries a profile (camera/LR behavior — set in appStore.openImageByPath);
 * older sidecars with no `profile` key sanitize to enabled:false so their
 * existing renders never change.
 */
export interface LensProfileState {
  enabled: boolean;
}

export interface LensParams {
  /** −100..100; + straightens barrel distortion. */
  distortion: number;
  /** −100..100; radial scale of the R channel (chromatic aberration). */
  caRed: number;
  /** −100..100; radial scale of the B channel (chromatic aberration). */
  caBlue: number;
  /** 0..100; corner illumination recovery. */
  vignette: number;
  /** Sony embedded auto-correction toggle; stacks on TOP of the manual fields (LR-style). */
  profile?: LensProfileState;
}

export function defaultLensParams(): LensParams {
  return { distortion: 0, caRed: 0, caBlue: 0, vignette: 0, profile: { enabled: false } };
}

/**
 * True when the MANUAL corrections are all identity. Deliberately ignores
 * `profile` — the profile's own activation (it needs the image's splines,
 * which the doc can't see) is decided by the renderer (GraphRenderer). This
 * keeps the manual-only pass-through invariant intact.
 */
export function isIdentityLens(l: LensParams): boolean {
  return l.distortion === 0 && l.caRed === 0 && l.caBlue === 0 && l.vignette === 0;
}

/** Clamp an already-numeric lens payload into valid ranges (see LensParams field docs). */
export function clampLens(l: LensParams): LensParams {
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  return {
    distortion: clamp(l.distortion, -100, 100),
    caRed: clamp(l.caRed, -100, 100),
    caBlue: clamp(l.caBlue, -100, 100),
    vignette: clamp(l.vignette, 0, 100),
    ...(l.profile ? { profile: { enabled: l.profile.enabled } } : {}),
  };
}

/** Normalize an untrusted lens payload; throws on non-finite numbers (sanitizeGeometry style). */
export function sanitizeLens(raw: unknown, nodeId: string): LensParams {
  const base = defaultLensParams();
  if (typeof raw !== 'object' || raw === null) return base;
  const src = raw as Partial<Record<keyof LensParams, unknown>>;
  const num = (v: unknown, fallback: number, path: string): number => {
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`lens ${path} must be a finite number`);
    return v;
  };
  // Profile toggle is additive: a sidecar with no `profile` key (every
  // pre-F3b sidecar) sanitizes to enabled:false, leaving its render unchanged.
  const rawProfile = src.profile;
  let profile: LensProfileState = { enabled: false };
  if (rawProfile !== undefined) {
    if (typeof rawProfile !== 'object' || rawProfile === null) {
      throw new Error(`${nodeId}.lens.profile must be an object`);
    }
    const enabled = (rawProfile as { enabled?: unknown }).enabled;
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      throw new Error(`${nodeId}.lens.profile.enabled must be a boolean`);
    }
    profile = { enabled: enabled === true };
  }
  return clampLens({
    distortion: num(src.distortion, base.distortion, `${nodeId}.lens.distortion`),
    caRed: num(src.caRed, base.caRed, `${nodeId}.lens.caRed`),
    caBlue: num(src.caBlue, base.caBlue, `${nodeId}.lens.caBlue`),
    vignette: num(src.vignette, base.vignette, `${nodeId}.lens.vignette`),
    profile,
  });
}

/**
 * Wrapper-level keys `serializeGraphDoc`/`parseGraphDoc` know about; anything
 * else round-trips verbatim (DESIGN §9). `snapshots` is left out on purpose —
 * it relies on that round trip (see snapshots.ts).
 */
const KNOWN_WRAPPER_KEYS = new Set(['schemaVersion', 'source', 'createdAt', 'updatedAt', 'rating', 'flag', 'photo', 'fingerprint', 'graph']);
/** Node-level keys the schema knows about; anything else round-trips verbatim per node. */
const KNOWN_NODE_KEYS = new Set([
  'id',
  'kind',
  'position',
  'params',
  'develop',
  'shader',
  'geometry',
  'perspective',
  'lens',
  'mask',
  'spots',
  'image',
  'external',
  'denoise',
  'lut',
  'localtone',
  'disabled',
  'blendMode',
  'name',
  'export',
  'link',
]);
/** Edge-level keys the schema knows about; anything else round-trips verbatim per edge. */
const KNOWN_EDGE_KEYS = new Set(['id', 'source', 'target', 'targetHandle']);

/**
 * Serialize for the sidecar (spec §3): a schemaVersion-3 wrapper with the
 * source block and timestamps around the graph. Nodes serialize their kind
 * as `type` and edges as from/to — the spec's field names; an edge's
 * internal `targetHandle` port serializes as `port` (schema v3's formalized
 * port concept — see GraphEdge's doc comment). Unrecognized keys on the
 * wrapper/nodes/edges (`unknownWrapperFields` + whatever extra properties
 * ride along on a parsed node/edge object — see parseGraphDoc) are written
 * back verbatim, with known keys winning on conflict (DESIGN §9). Pretty-
 * printed and newline-terminated for git.
 *
 * `rating` (ratings pack, default 0) is the wrapper's own star rating —
 * omitted entirely from the written JSON at 0 (unrated), so an untouched/
 * never-rated sidecar's bytes are identical to before this pack existed
 * (same "identity ⇒ not emitted" convention `name`/`export`/`mask`/`spots`
 * already follow on nodes). presetDoc.ts's captureLook round-trip calls this
 * with no `rating` arg at all — a preset is a look, not a per-photo rating.
 *
 * `photo` (project-storage migration, stage 1) is the look file's own
 * `photo` wrapper field — omitted when absent (legacy adjacent-sidecar
 * writes don't exist anymore post-migration, but presetDoc.ts's captureLook
 * round-trip still calls this with no `photo` arg, same reasoning as
 * `rating` above).
 *
 * `fingerprint` (project-storage migration, stage 3) is the photo file's
 * cheap content hash (SidecarDoc.fingerprint's own doc comment has the
 * stability contract) — omitted when absent, same "no arg ⇒ no key" rule as
 * `photo`.
 *
 * `flag` (reject-flag pack) is the wrapper's own pick/reject flag — omitted
 * entirely when absent (unflagged), same "identity ⇒ not emitted" rule
 * `rating`'s 0 follows above; presetDoc.ts's captureLook round-trip calls
 * this with no `flag` arg either, same reasoning (a preset is a look, not a
 * per-photo flag).
 */
export function serializeGraphDoc(
  doc: GraphDoc,
  source: SidecarSource | null,
  createdAt: string | null,
  unknownWrapperFields?: Record<string, unknown>,
  rating = 0,
  photo?: string,
  fingerprint?: string,
  flag?: PhotoFlag
): string {
  const now = new Date().toISOString();
  const wrapper = {
    ...(unknownWrapperFields ?? {}),
    schemaVersion: SIDECAR_SCHEMA_VERSION,
    ...(source ? { source } : {}),
    createdAt: createdAt ?? now,
    ...(rating > 0 ? { rating: sanitizeRating(rating) } : {}),
    ...(sanitizeFlag(flag) ? { flag: sanitizeFlag(flag) } : {}),
    ...(photo !== undefined ? { photo } : {}),
    ...(fingerprint !== undefined ? { fingerprint } : {}),
    updatedAt: now,
    graph: {
      nodes: doc.nodes.map((n) => {
        const rec = n as unknown as Record<string, unknown>;
        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rec)) {
          // `perspective` is only a schema key on the input node (folded
          // into geometry there); anywhere else it round-trips verbatim.
          const known = KNOWN_NODE_KEYS.has(k) && !(k === 'perspective' && n.kind !== 'input');
          if (!known && v !== undefined) extra[k] = v;
        }
        return {
          ...extra,
          id: n.id,
          type: n.kind,
          position: n.position,
          ...(n.params ? { params: n.params } : {}),
          ...(n.develop ? serializeDevelopKeys(n.develop) : {}),
          ...(n.shader ? { shader: n.shader } : {}),
          ...(n.geometry ? serializeGeometryKeys(n.geometry) : {}),
          ...(n.lens ? { lens: n.lens } : {}),
          ...(n.mask ? { mask: n.mask } : {}),
          ...(n.spots ? { spots: n.spots } : {}),
          ...(n.image ? { image: n.image } : {}),
          ...(n.external ? { external: n.external } : {}),
          ...(n.denoise ? { denoise: n.denoise } : {}),
          ...(n.lut ? { lut: n.lut } : {}),
          ...(n.localtone ? { localtone: n.localtone } : {}),
          ...(n.disabled ? { disabled: true } : {}),
          ...(n.blendMode !== undefined && n.blendMode !== 'normal' && n.blendMode !== '' ? { blendMode: n.blendMode } : {}),
          ...(n.name !== undefined ? { name: n.name } : {}),
          ...(n.export ? { export: serializeExportOverrides(n.export) } : {}),
          ...(n.link ? { link: n.link } : {}),
        };
      }),
      edges: doc.edges.map((e) => {
        const rec = e as unknown as Record<string, unknown>;
        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rec)) {
          if (!KNOWN_EDGE_KEYS.has(k) && v !== undefined) extra[k] = v;
        }
        return {
          ...extra,
          id: e.id,
          from: e.source,
          to: e.target,
          ...(e.targetHandle ? { port: e.targetHandle } : {}),
        };
      }),
    },
  };
  return JSON.stringify(wrapper, null, 2) + '\n';
}

/**
 * The input node's on-disk geometry keys: `geometry` without perspective,
 * then a sibling `perspective` only when non-zero (see GeometryPerspective).
 * Zero perspective ⇒ the same bytes as before perspective existed.
 */
function serializeGeometryKeys(g: GeometryParams): { geometry: Omit<GeometryParams, 'perspective'>; perspective?: GeometryPerspective } {
  const { perspective, ...geometry } = g;
  return isIdentityPerspective(perspective)
    ? { geometry }
    : { geometry, perspective: { vertical: perspective.vertical, horizontal: perspective.horizontal } };
}

/**
 * A Develop node's on-disk keys: `develop` without the parametric tone curve,
 * then a sibling `parametricCurve` only when it differs from the defaults. An
 * older build's mergeDevelopParams would drop it from inside `develop`; an
 * unknown node key survives its save. Defaults ⇒ the same bytes as before the
 * parametric curve existed.
 */
function serializeDevelopKeys(develop: DevelopParams): Record<string, unknown> {
  const { parametric, ...points } = develop.toneCurve;
  const base = defaultParametricCurve();
  const changed = PARAMETRIC_KEYS.some((key) => parametric[key] !== base[key]);
  return { develop: { ...develop, toneCurve: points }, ...(changed ? { parametricCurve: parametric } : {}) };
}

/**
 * Parse + validate a sidecar; throws with a reason on anything malformed.
 * Accepts schemaVersion 2 (today's shape: edges carry `targetHandle` directly,
 * no `mask` kind, no output `name`), 3 (edges carry `port`, formalizing the
 * same concept), and 4 (mask/spot coords stored in ANCHOR space — see
 * anchorSpace.ts). A v2 sidecar loads byte-semantically identically to before
 * v3 existed. Unrecognized keys on the wrapper and on each node/edge are
 * preserved (as extra untyped properties riding along on the parsed objects,
 * or on the returned SidecarDoc's `unknown` for the wrapper) so
 * serializeGraphDoc can write them back verbatim (DESIGN §9).
 *
 * Coordinate migration (v2/v3 → anchor space): pre-v4 docs stored mask/spot
 * coords in the OLD post-geometry OUTPUT frame; they are converted to anchor
 * space here using the doc's OWN input-node geometry (identity geometry ⇒
 * no-op, so the overwhelming-majority untouched-geometry doc is unchanged).
 * The conversion needs the oriented-frame aspect, supplied by the caller as
 * `srcDims` (the decoded image's dims — appStore has them by open time). When
 * `srcDims` is omitted AND geometry is non-identity the coords are left as-is
 * (only reached by dimensionless callers — preset embedding, internal
 * validation — which carry identity geometry).
 */
export function parseGraphDoc(text: string, srcDims?: { width: number; height: number }): SidecarDoc {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null) throw new Error('graph doc must be an object');
  const wrapper = raw as {
    schemaVersion?: unknown;
    source?: SidecarSource;
    createdAt?: unknown;
    rating?: unknown;
    flag?: unknown;
    photo?: unknown;
    fingerprint?: unknown;
    graph?: { nodes?: unknown; edges?: unknown };
  };
  const version = wrapper.schemaVersion;
  if (version !== 2 && version !== 3 && version !== 4) {
    throw new Error(`unsupported sidecar schemaVersion ${String(version)}`);
  }
  const rawNodes = wrapper.graph?.nodes;
  const rawEdges = wrapper.graph?.edges;
  if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) throw new Error('graph doc needs nodes and edges');
  const doc: GraphDoc = {
    version: 1,
    nodes: rawNodes.map((n: Record<string, unknown>) => ({
      ...(n as object),
      kind: n.type,
      type: undefined,
    })) as unknown as GraphNode[],
    edges: rawEdges.map((e: Record<string, unknown>) => {
      // v2 read the port straight off `targetHandle`; v3+ (v3 and v4)
      // formalize it as `port` — either way it lands on the internal
      // `targetHandle` field.
      const portRaw = version === 2 ? e.targetHandle : e.port;
      const extra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(e)) {
        if (k !== 'id' && k !== 'from' && k !== 'to' && k !== 'targetHandle' && k !== 'port') extra[k] = v;
      }
      return {
        ...extra,
        id: e.id,
        source: e.from,
        target: e.to,
        ...(portRaw !== undefined ? { targetHandle: portRaw } : {}),
      };
    }) as unknown as GraphEdge[],
  };
  doc.nodes.forEach((n, i) => {
    if (typeof n.id !== 'string') throw new Error('node id must be a string');
    if (
      n.kind !== 'input' &&
      n.kind !== 'output' &&
      n.kind !== CUSTOM_KIND &&
      n.kind !== BLEND_KIND &&
      n.kind !== DEVELOP_KIND &&
      n.kind !== MASK_KIND &&
      n.kind !== SPOTS_KIND &&
      n.kind !== IMAGE_KIND &&
      n.kind !== EXTERNAL_KIND &&
      n.kind !== DENOISE_KIND &&
      n.kind !== LUT_KIND &&
      n.kind !== LOCALTONE_KIND &&
      n.kind !== REROUTE_KIND &&
      !isOpKind(n.kind)
    ) {
      throw new Error(`unknown node kind ${String(n.kind)}`);
    }
    if (typeof n.position?.x !== 'number' || typeof n.position?.y !== 'number') {
      // position is layout-only and optional — hand-written docs fall back
      // to a simple chain layout
      n.position = { x: 40 + 220 * i, y: 60 };
    }
    for (const v of Object.values(n.params ?? {})) {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`node ${n.id} has a non-numeric param`);
    }
    // Bypass toggle (additive to schemaVersion 4): lenient coercion, not
    // structural validation, like sanitizeRating — a stray non-boolean value
    // has a safe fallback ("just treat it as absent") rather than needing to
    // reject the whole doc. truthy → true, everything else (absent/false/
    // garbage) → absent, so serializeGraphDoc's own `n.disabled ? … : {}`
    // omission rule sees exactly one of those two states.
    n.disabled = n.disabled ? true : undefined;
    // Blend mode (additive to schemaVersion 4, §E): 'normal' and '' fold to
    // absent; anything else is kept verbatim — an unknown string, a
    // non-string, or the key on a non-blend node all render as normal
    // (nodeBlendMode/blendModeCode) but survive the next save.
    if (n.blendMode === 'normal' || n.blendMode === '') n.blendMode = undefined;
    if (n.kind === DEVELOP_KIND) {
      // fill missing sections/keys with identity defaults; reject bad numbers
      n.develop = mergeDevelopParams(n.develop);
      // The parametric tone curve is a sibling key on disk (see
      // serializeDevelopKeys): fold it in, then drop the raw key so it is not
      // also kept as an unknown field.
      const rec = n as unknown as Record<string, unknown>;
      n.develop.toneCurve.parametric = sanitizeParametricCurve(rec.parametricCurve, n.id);
      delete rec.parametricCurve;
      // Linked-look state (stage B) — additive, absent on every prior
      // version and on any node this stage doesn't touch; never throws
      // (see sanitizeDevelopLink's doc comment).
      n.link = sanitizeDevelopLink(n.link);
    }
    if (n.kind === CUSTOM_KIND) {
      n.shader = sanitizeCustomShader(n.shader, n.id);
    }
    if (n.kind === 'input') {
      // Perspective is a sibling key on disk (see GeometryPerspective): fold
      // it into geometry, then drop the raw key so it is not also kept as an
      // unknown field.
      const rec = n as unknown as Record<string, unknown>;
      const perspective = sanitizePerspective(rec.perspective, n.id);
      delete rec.perspective;
      n.geometry = clampGeometry({ ...sanitizeGeometry(n.geometry, n.id), perspective });
      n.lens = sanitizeLens(n.lens, n.id);
    }
    if (n.kind === MASK_KIND) {
      n.mask = sanitizeMaskParams(n.mask, n.id);
    }
    if (n.kind === SPOTS_KIND) {
      n.spots = sanitizeSpotsParams(n.spots, n.id);
    }
    if (n.kind === IMAGE_KIND) {
      n.image = sanitizeImageParams(n.image, n.id);
    }
    if (n.kind === EXTERNAL_KIND) {
      n.external = sanitizeExternalParams(n.external, n.id);
    }
    if (n.kind === DENOISE_KIND) {
      n.denoise = sanitizeDenoiseParams(n.denoise, n.id);
    }
    // LUT import node (docs/brief-bank/lut-import-node.md): additive node
    // kind to schemaVersion 4 (no version bump) — same "extend the
    // recognized-kind list, sanitize when present" pattern IMAGE_KIND/
    // EXTERNAL_KIND/DENOISE_KIND already followed when THEY were added; an
    // older build reading a doc with a 'lut' node fails this very check
    // above ("unknown node kind"), same forward-compat posture those three
    // accepted too.
    if (n.kind === LUT_KIND) {
      n.lut = sanitizeLutParams(n.lut, n.id);
    }
    // Local-adaptive tone node (docs/research/local-adaptive-tone.md, stage
    // 1 implementer brief): additive node kind to schemaVersion 4 (no
    // version bump), same "extend the recognized-kind list, sanitize when
    // present" pattern LUT_KIND/DENOISE_KIND/etc. already followed.
    if (n.kind === LOCALTONE_KIND) {
      n.localtone = sanitizeLocalToneParams(n.localtone, n.id);
    }
    // Reroute (features-next.md D6): additive kind, no payload to sanitize;
    // older builds reject the doc at the kind check above, like 'lut'.
    if (n.kind === 'output') {
      n.name = typeof n.name === 'string' && n.name.trim() !== '' ? n.name : undefined;
      const exportOverrides = sanitizeExportOverrides(n.export, n.id);
      n.export = Object.keys(exportOverrides).length > 0 ? exportOverrides : undefined;
    }
  });
  for (const e of doc.edges) {
    if (typeof e.id !== 'string' || typeof e.source !== 'string' || typeof e.target !== 'string') {
      throw new Error('edges need string id/source/target');
    }
    if (
      e.targetHandle !== undefined &&
      e.targetHandle !== 'a' &&
      e.targetHandle !== 'b' &&
      e.targetHandle !== 'mask'
    ) {
      throw new Error(`edge ${e.id} has an invalid targetHandle`);
    }
  }
  // pre-v4 mask/spot coords are in the OLD post-geometry OUTPUT frame — bring
  // them into anchor space now, before validation/return (see this function's
  // doc comment). Identity geometry (the common case) makes this a no-op.
  if (version !== 4) migrateCoordsToAnchor(doc, srcDims);

  // every output resolves through a valid DAG (buildPlan is pure/side-effect-free — see its doc comment)
  const outputNodes = doc.nodes.filter((n) => n.kind === 'output');
  if (outputNodes.length === 0) throw new Error('graph has no output node');
  for (const out of outputNodes) buildPlan(doc, { outputId: out.id });

  const unknownWrapper: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(wrapper as Record<string, unknown>)) {
    if (!KNOWN_WRAPPER_KEYS.has(k)) unknownWrapper[k] = v;
  }
  return {
    graph: doc,
    ...(wrapper.source ? { source: wrapper.source } : {}),
    ...(typeof wrapper.createdAt === 'string' ? { createdAt: wrapper.createdAt } : {}),
    rating: sanitizeRating(wrapper.rating),
    ...(sanitizeFlag(wrapper.flag) ? { flag: sanitizeFlag(wrapper.flag) } : {}),
    ...(typeof wrapper.photo === 'string' ? { photo: wrapper.photo } : {}),
    // Sanitizer convention (project-storage.md stage 3): any non-string
    // value is dropped silently, same as `photo` above — a malformed
    // fingerprint just means "can't auto-verify a relink", not a reason to
    // reject the whole document.
    ...(typeof wrapper.fingerprint === 'string' ? { fingerprint: wrapper.fingerprint } : {}),
    ...(Object.keys(unknownWrapper).length > 0 ? { unknown: unknownWrapper } : {}),
  };
}

/**
 * In-place migrate a pre-v4 doc's mask/spot coords from the OLD post-geometry
 * OUTPUT frame into anchor space (see parseGraphDoc's doc comment). No-op when
 * the input node's geometry is identity, or when `srcDims` is missing and the
 * geometry is non-identity (can't convert without the oriented aspect).
 */
function migrateCoordsToAnchor(doc: GraphDoc, srcDims?: { width: number; height: number }): void {
  const inputNode = doc.nodes.find((n) => n.kind === 'input');
  // Pre-v4 docs predate perspective; a value saved by a later build and
  // carried through an old one plays no part in the old coordinate frame.
  const geometry = { ...(inputNode?.geometry ?? defaultGeometryParams()), perspective: defaultGeometryPerspective() };
  if (isIdentityGeometry(geometry) || !srcDims) return;
  const oriented = orientedDims(srcDims.width, srcDims.height, geometry.orientation ?? defaultGeometryOrientation());
  for (const n of doc.nodes) {
    if (n.kind === MASK_KIND && n.mask) {
      n.mask = { shapes: n.mask.shapes.map((s) => maskShapeOutputToAnchor(s, geometry, oriented.width, oriented.height)) };
    } else if (n.kind === SPOTS_KIND && n.spots) {
      n.spots = { spots: n.spots.spots.map((s) => spotOutputToAnchor(s, geometry, oriented.width, oriented.height)) };
    }
  }
}

/** Normalize an untrusted customShader payload; throws on structural garbage. */
export function sanitizeCustomShader(raw: unknown, nodeId: string): CustomShaderParams {
  const base = createDefaultCustomShaderParams();
  if (typeof raw !== 'object' || raw === null) return base;
  const src = raw as { code?: { src?: unknown; lastValidSrc?: unknown }; params?: unknown };
  const code = typeof src.code?.src === 'string' ? src.code.src : DEFAULT_CUSTOM_SHADER_SRC;
  const lastValid = typeof src.code?.lastValidSrc === 'string' ? src.code.lastValidSrc : code;
  const params: CustomShaderParam[] = [];
  if (src.params !== undefined) {
    if (!Array.isArray(src.params)) throw new Error(`node ${nodeId} shader params must be an array`);
    const seen = new Set<string>();
    for (const p of src.params as Array<Record<string, unknown>>) {
      const name = p?.name;
      if (typeof name !== 'string' || !WGSL_IDENT_RE.test(name) || seen.has(name)) {
        throw new Error(`node ${nodeId} has an invalid shader param name`);
      }
      seen.add(name);
      const nums = [p.min, p.max, p.default, p.value].map((v) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw new Error(`node ${nodeId} shader param ${name} has a non-numeric field`);
        }
        return v;
      }) as [number, number, number, number];
      params.push({ name, min: nums[0], max: nums[1], default: nums[2], value: nums[3] });
    }
  }
  return { code: { src: code, lastValidSrc: lastValid }, params };
}

/**
 * Deep-merge untrusted Develop params over the identity defaults: unknown
 * keys are dropped, missing keys filled, and non-finite numbers rejected
 * loudly (a typo must not silently zero a section).
 */
export function mergeDevelopParams(raw: unknown): DevelopParams {
  const base = defaultDevelopParams();
  if (typeof raw !== 'object' || raw === null) return base;
  const src = raw as Record<string, unknown>;
  const num = (v: unknown, fallback: number, path: string): number => {
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`develop param ${path} must be a finite number`);
    return v;
  };
  const mergeSection = <T extends Record<string, unknown>>(target: T, source: unknown, path: string): void => {
    if (typeof source !== 'object' || source === null) return;
    for (const key of Object.keys(target)) {
      const t = target[key];
      const s = (source as Record<string, unknown>)[key];
      if (typeof t === 'number') {
        (target as Record<string, unknown>)[key] = num(s, t, `${path}.${key}`);
      } else if (typeof t === 'string') {
        // Malformed VALUE (wrong type) sanitizes quietly by keeping the
        // default rather than rejecting the whole document (sidecar-spec.md
        // rule 7) — enum-specific sanitizing (profile.source) happens as a
        // targeted post-pass below, same pattern toneCurve points use.
        if (typeof s === 'string') (target as Record<string, unknown>)[key] = s;
      } else if (typeof t === 'boolean') {
        // Bug fix (found while implementing develop-aware-thumbnails-impl.md
        // — a fresh parseGraphDoc read is the ONLY thing this function's own
        // caller does that re-derives DevelopParams from raw JSON, and this
        // branch was simply missing): every boolean develop leaf (currently
        // just bw.enabled) fell through every prior branch untouched, so a
        // saved `true` silently reverted to the default `false` on every
        // reparse — invisible in the live session (the in-memory graph never
        // round-trips through this function), but real on any actual sidecar
        // re-read (closing/reopening the photo, or this feature's own CPU
        // mirror over a closed photo's look file). Same lenient-on-garbage
        // posture as the string branch above — a non-boolean value quietly
        // keeps the default rather than rejecting the whole document.
        if (typeof s === 'boolean') (target as Record<string, unknown>)[key] = s;
      } else if (Array.isArray(t)) {
        if (s !== undefined) (target as Record<string, unknown>)[key] = s; // curve points; sanitized at use
      } else if (typeof t === 'object' && t !== null) {
        mergeSection(t as Record<string, unknown>, s, `${path}.${key}`);
      }
    }
  };
  mergeSection(base as unknown as Record<string, unknown>, src, 'develop');
  for (const ch of ['rgb', 'r', 'g', 'b'] as const) {
    const sanitized = sanitizeCurvePoints(base.toneCurve[ch]);
    if (!sanitized) throw new Error(`develop toneCurve.${ch} is invalid`);
    base.toneCurve[ch] = sanitized;
  }
  // profile.source is a closed enum ('builtin' | 'dcp' | 'acrlook' — the
  // latter added stage base-2, fix ②) — an unrecognized string sanitizes
  // quietly to 'builtin' rather than rejecting the doc (sidecar-spec.md rule
  // 7), same posture as `rating`/`flag`.
  if (base.profile.source !== 'dcp' && base.profile.source !== 'acrlook') base.profile.source = 'builtin';
  // profile.baseTone is likewise a closed enum (engine/color/baseTone.ts)
  base.profile.baseTone = sanitizeBaseTone(base.profile.baseTone);
  return base;
}

const PARAMETRIC_KEYS = [...PARAMETRIC_REGIONS, ...PARAMETRIC_SPLITS] as const;

/**
 * Normalize a Develop node's untrusted sibling `parametricCurve`: absent (or a
 * missing key) ⇒ the default, a non-object or a non-finite value throws
 * (sanitizePerspective's convention), out of range is clamped.
 */
function sanitizeParametricCurve(raw: unknown, nodeId: string): ParametricCurveParams {
  const out = defaultParametricCurve();
  if (raw === undefined) return out;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${nodeId}.parametricCurve must be an object`);
  for (const key of PARAMETRIC_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${nodeId}.parametricCurve.${key} must be a finite number`);
    out[key] = v;
  }
  return clampParametricCurve(out);
}

/** Smallest `${prefix}-N` (N ≥ 1) not taken by any node or edge id. */
export function nextId(doc: GraphDoc, prefix: string): string {
  const taken = new Set([...doc.nodes.map((n) => n.id), ...doc.edges.map((e) => e.id)]);
  for (let n = 1; ; n++) {
    const id = `${prefix}-${n}`;
    if (!taken.has(id)) return id;
  }
}

type Vec4 = [number, number, number, number];
type Rgb = [number, number, number];

/**
 * One executable step; `src*` index a previous step's output (-1 = the
 * decoded input). 'passes' steps run 1..n fullscreen passes sequentially
 * (ops = 1, Develop = its active sections); `cpu` is the whole-step CPU
 * mirror, or null when no reference exists. Identity nodes never become
 * steps at all — buildPlan resolves them to their source, which is what
 * makes untouched nodes bit-exact pass-throughs.
 */
export type PlanStep =
  | {
      nodeId: string;
      type: 'passes';
      passes: PassSpec[];
      src: number;
      /** (px, x, y, width, height) — x/y are the render target's integer texel coords. */
      cpu: ((px: Rgb, x: number, y: number, width: number, height: number) => Rgb) | null;
    }
  | {
      nodeId: string;
      type: 'blend';
      uniform: Vec4;
      srcA: number;
      srcB: number;
      /** Optional mask input (spec §3): out = mix(a, b, maskValue.r * uniform.amount) when present. */
      srcMask?: number;
    }
  | {
      nodeId: string;
      type: 'image';
      /**
       * Raw (as-authored) `image.path` — the render worker's per-path GPU
       * texture cache key (see graphRenderer.ts's setImageNodeTexture);
       * relative-to-sidecar resolution happens OUTSIDE buildPlan, on the
       * main thread, before the decoded pixels ever reach the worker (image
       * node feature's fragile-spot note). Empty string = no file chosen.
       * ZERO inputs — this is a SOURCE step like the decoded main image
       * (index -1), not a transform of one; it has no CPU mirror (like a
       * spatial op — see planHasCpuReference/cpuEvalPlan) because it reads
       * an entirely separate texture the CPU reference path never loads.
       */
      path: string;
    }
  | {
      nodeId: string;
      type: 'external';
      src: number;
      /** `{in}`/`{out}` command template (externalNode.ts) — the plan carries it verbatim; the runtime round trip (readback → subprocess → GPU re-entry) lives in graphRenderer.ts, keyed by a content hash it computes itself (not part of the plan — the plan is a pure function of the DOC, the hash depends on actual PIXELS). */
      command: string;
      /** true = 16-bit sRGB-encoded round trip; false = 32-bit linear Rec.2020 float — see externalNode.ts's ExternalParams doc comment. */
      encoded: boolean;
    }
  | {
      nodeId: string;
      type: 'denoise';
      src: number;
      /** 0–100 output-blend strength (denoiseNode.ts's DenoiseParams.strength) — carried into the plan so the GPU re-entry blend pass (graphRenderer.ts) knows how much of the full-strength inference result to mix in; the runtime round trip itself (readback → main-process ORT inference → GPU re-entry) is keyed by a content hash computed separately (not part of the plan — see graphRenderer.ts's checkDenoiseNodes), same "plan is pure, hash depends on pixels" split as the 'external' step. */
      strength: number;
    }
  | {
      nodeId: string;
      type: 'lut3d';
      src: number;
      /**
       * Raw (as-authored) `lut.path` — the render worker's per-path GPU
       * strip-texture cache key (see graphRenderer.ts's setLutTexture,
       * mirroring imageNodeTextures). Unlike 'image', this step is a
       * TRANSFORM of `src` (one input), not a zero-input source — a
       * not-yet-uploaded texture falls back to a plain pass-through of
       * `src` (see graphRenderer.ts's resolveSteps), never a placeholder
       * color.
       */
      path: string;
      /** 0..1 mix vs identity — same role as blend's uniform.x. */
      amount: number;
      /**
       * CPU mirror: exact trilinear match of graphRenderer.ts's
       * LUT3D_SHADER (see engine/color/lutCube.ts's applyCubeLutCpu). The
       * LUT import node is a per-pixel color transform WITH a CPU mirror
       * (NOT spatial, unlike 'image'/'external'/'denoise' above) — an
       * engine invariant (docs/brief-bank/lut-import-node.md item 4).
       */
      cpu: (px: Rgb) => Rgb;
    }
  | {
      nodeId: string;
      type: 'localtone';
      src: number;
      /** 0..100 — see localToneNode.ts's LocalToneParams.shadows. */
      shadows: number;
      /** -100..0 — see localToneNode.ts's LocalToneParams.highlights. */
      highlights: number;
      /** Pixels (base-blur sigma, STAGE 1d) — see localToneNode.ts's LocalToneParams.sigmaR. */
      sigmaR: number;
      /** 0..1 mix vs identity — same role as blend's uniform.x / lut3d's amount. */
      amount: number;
      /**
       * NO CPU mirror (spatial class, same as 'image'/'external'/'denoise'
       * above) — the global scene reference (`ref`) depends on the WHOLE
       * image, not a per-pixel neighborhood a JS reference could mirror
       * inside cpuEvalPlan. See localToneNode.ts's module doc comment.
       */
    };

/** Wrap an op's `applyOp` WGSL into a complete pass shader (vec4 uniform). */
export function opPassWgsl(applyOp: string): string {
  return /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> params: vec4f;
${applyOp}
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return applyOp(textureLoad(src, vec2i(pos.xy), 0), params);
}
`;
}

function vec4Buffer(v: Vec4): ArrayBuffer {
  const buf = new ArrayBuffer(16);
  new Float32Array(buf).set(v);
  return buf;
}

export interface RenderPlan {
  /** Topologically ordered: every step only reads earlier outputs. */
  steps: PlanStep[];
  /** Step index whose output feeds the output node (-1 = the input itself). */
  output: number;
  /**
   * Every node id's OWN resolved step index (-1 = the raw/geometry-resampled
   * source), for every node reachable from whichever id `output` above was
   * resolved from (per-node-preview pack, tier 1: node thumbnails). An
   * identity/bypassed node (default-valued op, unconnected mask, a blend at
   * amount 0…) maps to the SAME index as its upstream ancestor — buildPlan's
   * `resolve()` returns that ancestor's index for it rather than pushing a
   * new step — so GraphRenderer.thumbnails() naturally renders the identical
   * texture for both, which IS "show the upstream thumb" with no special
   * casing. A node NOT reachable from the resolved output (a disconnected
   * branch) has no entry at all — the UI shows a placeholder for those.
   * Reroute nodes never have an entry (they have no preview of their own).
   */
  nodeSteps: Record<string, number>;
  /**
   * Present only when the input node's geometry is non-identity (crop,
   * straighten, orientation and/or perspective). When present, the renderer
   * resamples the source into a BASE texture of dims (round(crop.w*srcW),
   * round(crop.h*srcH)) before running `steps` — absent means zero added
   * cost, bit-exact pass-through. `perspective` is the raw slider values,
   * present only when non-zero; k is built from them by perspective.ts's
   * perspectiveK (the only place that builds it) against the oriented dims.
   */
  geometry?: { angleRad: number; crop: GeometryCrop; orientation: GeometryOrientation; perspective?: GeometryPerspective };
  /**
   * Present only when the input node's lens corrections are non-identity.
   * Folded into the SAME resample pass as `geometry` (one resample, not two)
   * — absent means zero added cost, same rule as geometry.
   */
  lens?: LensParams;
}

/** Per-compile context: the image's WB model + render/full resolution ratio. */
export interface CompileContext {
  /** Defaults to DEFAULT_WB_MODEL when omitted (e.g. parseGraphDoc's own internal validation calls). */
  wb?: WbModel;
  /** renderLongEdge / fullLongEdge (≤1 preview, 1 export); scales Detail kernels. */
  renderScale?: number;
  /**
   * Camera model (PreparedImage.capture.cameraModel) — selects the per-camera
   * fitted PROFILE lattice (profileFit.ts). A short string, cheap to thread
   * per frame; omitted callers get the fallback profile. Only matters when the
   * Develop node's profile.amount > 0 (fresh RAW default look).
   */
  cameraModel?: string | null;
  /**
   * DCP profile mode (docs/brief-bank/dcp-profile.md, Stage 1): the BAKED
   * residual lattice (engine/color/dcp/pipeline.ts's `bakeDcpLattice`,
   * PROFILE_LATTICE_N³ entries) for whichever DCP file the Develop node's
   * `profile.dcpPath` currently names — resolved OUTSIDE buildPlan (baking
   * needs file IO + parsing, buildPlan must stay pure/synchronous) and
   * threaded in here, the same "resolved elsewhere, threaded through ctx"
   * shape `cameraModel` already uses for the builtin lattice. Undefined/null
   * (not yet loaded, load failed, or no DCP configured) falls back to an
   * all-zero (identity) lattice — see the DEVELOP_KIND branch below — so an
   * in-flight or failed load renders as a safe no-op, never a crash.
   */
  dcpLattice?: readonly number[] | null;
  /**
   * "Adobe Color (local)" mode (stage base-2, fix ②, docs/research/lr-base-
   * gap.md): the BAKED lattice for the local Adobe Standard DCP + ACR Look
   * table + PV2012 curve (dcp/localAdobeProfile.ts's `bakeAcrLookLattice`) —
   * resolved OUTSIDE buildPlan (file IO + base85/zlib decode) and threaded in
   * here, the exact same shape `dcpLattice` uses. Falls back to the all-zero
   * (identity) lattice when absent/not-yet-loaded, same safety contract.
   */
  acrLookLattice?: readonly number[] | null;
  /**
   * WB color-matrix correction (stage base-2, fix ①, docs/research/lr-base-
   * gap.md): a flat row-major 3×3 (dcp/wbCorrection.ts's `flattenMat3`) that
   * corrects the decoder's single-ColorMatrix conversion by reprojecting
   * through the shot-CCT-mired-interpolated ColorMatrix1/2 of the photo's
   * local Adobe Standard DCP — see wbCorrection.ts's doc comment for the
   * full derivation and its documented exclusivity with 'dcp'/'acrlook'
   * profile modes (only consulted in the 'builtin' arm below). `null`/absent
   * = no correction available (no local DCP, or nothing to correct) — the
   * pre-fix-① behavior exactly.
   */
  wbColorMatrixCorrection?: readonly number[] | null;
  /**
   * This photo's dehaze strength multiplier (color/dehazeAdaptation.ts). A
   * function, called only when a Develop node has dehaze ≠ 0, so a photo
   * nobody dehazes is never measured. Omitted = the open photo's when `wb`
   * says the caller plans the open photo, otherwise the neutral 1 (validation,
   * filmstrip thumbnails).
   */
  dehazeAdaptation?: () => number;
  /**
   * LUT import node (docs/brief-bank/lut-import-node.md): parsed .cube
   * tables, keyed by the SAME raw (as-authored) `lut.path` string a 'lut'
   * node carries — resolved OUTSIDE buildPlan (file IO + parsing, see
   * lutSource.ts, which posts each result into the render worker's own map
   * threaded in here) the SAME "resolved elsewhere, threaded through ctx"
   * shape `dcpLattice` uses. A path with NO entry (map absent, or present
   * but not containing this path — still loading) or an entry of `null`
   * (load failed / malformed .cube) both fall back to IDENTITY — the
   * "missing .cube = pass-through, never a crash" contract (unlike
   * dcpLattice's own all-zero-lattice fallback, a LUT's safe fallback is
   * simply "don't emit the pass at all", since there is no meaningful
   * identity LUT table to substitute).
   */
  lutTables?: ReadonlyMap<string, CubeLut | null>;
  /**
   * Selects which output node to resolve when the doc has more than one
   * (named-outputs, spec §6) — matched against a node's `id`. Default (or no
   * match) = the doc's first output node, in `doc.nodes` array order.
   */
  outputId?: string;
  /**
   * Decoded image dims (pre-orientation), used ONLY to convert anchor-space
   * mask/spot coords into the output frame the passes evaluate in (see
   * anchorSpace.ts). Omitted (validation / LUT paths) ⇒ no conversion, which
   * is correct there because those paths carry identity geometry (the map is
   * the identity anyway).
   */
  srcWidth?: number;
  srcHeight?: number;
  /**
   * Inspect mode (per-node-preview pack, tier 2): render THIS node's own
   * output instead of the selected output node's — "up to node X" is exactly
   * the step index `resolve(id)` returns, so the rest of buildPlan is
   * unchanged; anything downstream of the inspected node is simply never
   * visited. Falls back to the normal output resolution when the id doesn't
   * name a node in `doc` (e.g. the inspected node was deleted mid-flight —
   * the caller is expected to clear inspection itself, but a stale id must
   * never throw).
   */
  inspectNodeId?: string;
  /**
   * External-tool hook node gate (task #41): default true (interactive UI —
   * the per-node confirm button, not this flag, is the real gate there). The
   * headless CLI sets this false unless `--allow-external` was passed
   * (appStore.ts's runCliRender) — false forces EVERY 'external' node to
   * resolve as identity regardless of its command, the exact same
   * bit-exact-pass-through mechanism an empty command already gets, so a
   * batch job never executes an arbitrary command without explicit opt-in.
   */
  allowExternal?: boolean;
}

/** All-zero residual lattice (identity) — the DCP profile's safe fallback while no bake has landed yet (see CompileContext.dcpLattice). */
const ZERO_DCP_LATTICE: readonly number[] = new Array(PROFILE_LATTICE_N * PROFILE_LATTICE_N * PROFILE_LATTICE_N * 3).fill(0);

/**
 * Compile the GraphDoc into an execution plan by resolving the output node's
 * ancestry. The graph is a DAG: ops and custom nodes take one input, blend
 * takes two or three ('a'/'b'/optional 'mask' handles), anything may fan
 * out. Nodes not reachable from the SELECTED output are allowed but simply
 * not executed. Throws on cycles, missing connections, or unknown kinds.
 */
export function buildPlan(doc: GraphDoc, ctx?: CompileContext): RenderPlan {
  const wb = ctx?.wb ?? DEFAULT_WB_MODEL;
  const renderScale = ctx?.renderScale ?? 1;
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, GraphEdge[]>();
  for (const e of doc.edges) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e]);
  const outputs = doc.nodes.filter((n) => n.kind === 'output');
  if (outputs.length === 0) throw new Error('graph has no output node');
  const output = (ctx?.outputId !== undefined && outputs.find((n) => n.id === ctx.outputId)) || outputs[0]!;
  const inputNode = doc.nodes.find((n) => n.kind === 'input');
  if (!inputNode) throw new Error('graph has no input node');

  // Anchor→output conversion context (see anchorSpace.ts): mask/spot coords
  // are STORED in anchor space but the passes evaluate in the output frame, so
  // convert when we pack their uniforms + build their CPU mirrors below. When
  // the geometry map is the identity (untouched geometry) OR we weren't given
  // the source dims, the shapes pass through unchanged — bit-exact.
  const geometry = inputNode.geometry ?? defaultGeometryParams();
  const orientedForAnchor =
    ctx?.srcWidth !== undefined && ctx?.srcHeight !== undefined && !isIdentityGeometry(geometry)
      ? orientedDims(ctx.srcWidth, ctx.srcHeight, geometry.orientation ?? defaultGeometryOrientation())
      : null;
  const toOutputMaskShape = (shape: MaskShape) =>
    orientedForAnchor ? maskShapeAnchorToOutput(shape, geometry, orientedForAnchor.width, orientedForAnchor.height) : shape;
  const toOutputSpot = (spot: Spot) =>
    orientedForAnchor ? spotAnchorToOutput(spot, geometry, orientedForAnchor.width, orientedForAnchor.height) : spot;
  // Non-zero perspective: the map is projective, so radial/linear masks and
  // spots are NOT converted — their `-persp` passes evaluate the stored
  // anchor-space shapes per pixel through this map (anchorSpace.ts,
  // maskNode.ts, spotsNode.ts). Null at zero perspective or without source
  // dims (thumbnails), which keeps today's passes byte for byte.
  const perspMap = orientedForAnchor ? anchorPerspectiveMap(geometry, orientedForAnchor.width, orientedForAnchor.height) : null;

  const steps: PlanStep[] = [];
  const memo = new Map<string, number>();
  const visiting = new Set<string>();

  /** First non-reroute node up a chain of reroutes from `id` (`id` itself when not a reroute); cycles and dangling reroutes are reported by resolve(). */
  const maskOriginId = (id: string): string => {
    let cur = id;
    const seen = new Set<string>();
    while (byId.get(cur)?.kind === REROUTE_KIND && !seen.has(cur)) {
      seen.add(cur);
      const ins = incoming.get(cur) ?? [];
      if (ins.length !== 1) break;
      cur = ins[0]!.source;
    }
    return cur;
  };

  const resolve = (id: string): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) throw new Error('graph contains a cycle');
    const node = byId.get(id);
    if (!node) throw new Error(`edge references missing node ${id}`);
    if (node.kind === 'input') {
      memo.set(id, -1);
      return -1;
    }
    visiting.add(id);
    const ins = incoming.get(id) ?? [];
    let index: number;
    if (node.kind === BLEND_KIND) {
      const ea = ins.find((e) => e.targetHandle === 'a');
      const eb = ins.find((e) => e.targetHandle === 'b');
      const emask = ins.find((e) => e.targetHandle === 'mask');
      const expectedCount = emask ? 3 : 2;
      if (!ea || !eb || ins.length !== expectedCount) throw new Error(`blend ${id} needs exactly inputs a and b`);
      const srcA = resolve(ea.source);
      const srcB = resolve(eb.source);
      // Resolved regardless of the mask node's own `disabled` (so its OWN
      // nodeSteps entry — and thus its thumbnail/inspect view — still
      // reflects its normal identity-when-disabled behavior, handled where
      // MASK_KIND is dispatched below); but a DISABLED mask source makes
      // THIS blend treat the edge as if it were never wired at all (bypass
      // feature's decided semantics) — the resolved index is deliberately
      // discarded below rather than fed in as srcMask, because feeding the
      // mask node's own (identity-resolved) upstream color in as a mask
      // value would multiply by whatever that upstream pixel happens to be,
      // not by "no mask" (see srcMask's absent-vs-present contract in
      // cpuEvalPlan/the WGSL blend pass).
      // A mask routed through reroute nodes is judged by the node at the
      // start of the reroute chain — the reroutes themselves are
      // transparent and never disabled (rerouteNode.ts).
      const maskNode = emask ? byId.get(maskOriginId(emask.source)) : undefined;
      const srcMaskResolved = emask ? resolve(emask.source) : undefined;
      const srcMask = maskNode?.disabled ? undefined : srcMaskResolved;
      const uniform = packBlendUniform(node.params ?? {}, nodeBlendMode(node));
      if (node.disabled || uniform[0] === 0) {
        // Bypassed, or amount 0 = pure input a — identity, no step (mix(a,b,mask*0)=a regardless of the mask)
        index = srcA;
      } else {
        steps.push({ nodeId: id, type: 'blend', uniform, srcA, srcB, ...(srcMask !== undefined ? { srcMask } : {}) });
        index = steps.length - 1;
      }
    } else if (node.kind === IMAGE_KIND) {
      // Zero-input SOURCE (like 'input') — never checked against `ins`
      // (see the generic ins.length!==1 guard below, which this branch
      // deliberately runs BEFORE). Always emits a step: unlike an
      // identity op, "no file chosen" (path '') still needs to render
      // something (solid mid-gray, per the renderer) whenever this node is
      // reachable from the resolved output, so there is no pass-through
      // ancestor to resolve to instead.
      const img = node.image ?? defaultImageParams();
      steps.push({ nodeId: id, type: 'image', path: img.path });
      index = steps.length - 1;
    } else {
      if (ins.length !== 1) throw new Error(`node ${id} needs exactly one input (has ${ins.length})`);
      const src = resolve(ins[0]!.source);
      if (node.kind === 'output' || node.kind === REROUTE_KIND) {
        // A reroute is transparent (rerouteNode.ts): no step, ever — not even
        // when a hand-edited file marks it disabled.
        index = src;
      } else if (node.disabled) {
        // Bypass toggle (node bypass feature): every 1-in/1-out chain kind
        // (ops incl. whitebalance, custom, Develop, mask, spots, external)
        // resolves to its own input exactly like an identity-valued node —
        // the SAME mechanism/invariant each kind's own identity check below
        // already uses, just short-circuited before any of those checks run.
        // A disabled MASK node resolving this way is exactly what makes its
        // OWN thumbnail/inspect view show a plain passthrough; a blend
        // consuming it via the 'mask' edge has its OWN separate handling
        // above (treats the edge as absent, not "mask = upstream color").
        index = src;
      } else if (node.kind === CUSTOM_KIND) {
        // Only validated artifacts render (customShaderNode cache); a node
        // that has none yet (e.g. mid-revalidation after load) passes through.
        const artifact = getCustomShaderArtifact(id);
        if (!artifact) {
          index = src;
        } else {
          steps.push({
            nodeId: id,
            type: 'passes',
            passes: [
              {
                shaderId: artifact.shaderId,
                wgsl: artifact.wgsl,
                uniforms: packCustomShaderUniforms(artifact, node.shader?.params ?? []),
              },
            ],
            src,
            cpu: null, // user WGSL has no CPU mirror
          });
          index = steps.length - 1;
        }
      } else if (node.kind === DEVELOP_KIND) {
        const params = node.develop ?? defaultDevelopParams();
        const wbGains = wb.gains(params.basic.temp, params.basic.tint);
        // Profile source (docs/brief-bank/dcp-profile.md; 'acrlook' added
        // stage base-2, fix ②): every source shares the EXACT residual-
        // lattice shape/trilinear code the builtin fitted profile uses (see
        // compileDevelop/PROFILE_WGSL) — only WHICH array feeds it, and
        // (stage base-4) which DOMAIN it's looked up in, differs.
        // 'dcp'/'acrlook' fall back to an all-zero lattice when their bake
        // hasn't landed yet (loading, failed, or — 'acrlook' — the local
        // files are absent): identity, never a crash or a stale render (the
        // domain choice is moot on an all-zero lattice — every node is 0
        // regardless of where it's indexed).
        // 'builtin' additionally composes fix ①'s WB color-matrix correction
        // when one is available (see wbCorrection.ts's doc comment for why
        // this composition is EXCLUSIVE to 'builtin' — 'dcp'/'acrlook'
        // already do a full correct reconstruction of their own).
        const source = profileSource(params.profile);
        const lattice =
          source === 'dcp'
            ? (ctx?.dcpLattice ?? ZERO_DCP_LATTICE)
            : source === 'acrlook'
              ? (ctx?.acrLookLattice ?? ZERO_DCP_LATTICE)
              : ctx?.wbColorMatrixCorrection
                ? bakeWbCorrectedLattice(ctx?.cameraModel, profileForModel(ctx?.cameraModel), ctx.wbColorMatrixCorrection)
                : profileForModel(ctx?.cameraModel);
        const dehazeAdaptation =
          params.effects.dehaze === 0
            ? DEHAZE_NEUTRAL_ADAPTATION
            : ctx?.dehazeAdaptation
              ? ctx.dehazeAdaptation()
              : ctx?.wb
                ? openPhotoDehazeAdaptation()
                : DEHAZE_NEUTRAL_ADAPTATION;
        const compiled = compileDevelop(params, wbGains, renderScale, lattice, profileDomain(source), dehazeAdaptation);
        if (compiled.passes.length === 0) {
          index = src; // untouched Develop = bit-exact pass-through
        } else {
          steps.push({ nodeId: id, type: 'passes', passes: compiled.passes, src, cpu: compiled.cpu });
          index = steps.length - 1;
        }
      } else if (node.kind === MASK_KIND) {
        // Analytic per-pixel mask (masks milestone): NO identity skip — a
        // mask node always produces its mask when it's part of the resolved
        // DAG. An UNCONNECTED mask node never affects any render simply
        // because it's never reached by `resolve()` in the first place (same
        // "not reachable from output = not executed" rule every other node
        // kind gets — see this function's doc comment). The node's own
        // input (`src`) is read only for frame-size context by the shader/
        // CPU mirror; its color is ignored entirely.
        const shapes = node.mask?.shapes ?? defaultMaskParams().shapes;
        const stored = shapes[0] ?? defaultMaskParams().shapes[0]!;
        if (perspMap && stored.type !== 'colorKey') {
          // Perspective: the STORED anchor-space shape goes to the pass as is,
          // evaluated per pixel in anchor space (maskNode.ts's
          // MASK_PERSP_WGSL); the CPU mirror takes the same path.
          const persp = { uvToAnchor: perspMap.uvToAnchor, W: perspMap.W, H: perspMap.H };
          steps.push({
            nodeId: id,
            type: 'passes',
            passes: [
              {
                shaderId: 'mask/analytic-persp',
                wgsl: MASK_PERSP_WGSL,
                uniforms: packMaskPerspUniform(stored, persp).buffer as ArrayBuffer,
              },
            ],
            src,
            cpu: (px, x, y, w, h) => cpuMaskShape(stored, px, x, y, w, h, persp),
          });
        } else {
          // Convert the STORED anchor-space shape into the output frame the pass
          // evaluates in; the GPU uniform AND the CPU mirror both use this same
          // converted shape, so the GPU/CPU parity check stays green untouched.
          const shape = toOutputMaskShape(stored);
          steps.push({
            nodeId: id,
            type: 'passes',
            passes: [{ shaderId: 'mask/analytic', wgsl: MASK_WGSL, uniforms: packMaskUniform(shape).buffer as ArrayBuffer }],
            src,
            cpu: (px, x, y, w, h) => cpuMaskShape(shape, px, x, y, w, h),
          });
        }
        index = steps.length - 1;
      } else if (node.kind === SPOTS_KIND) {
        // Spot removal (task #50): empty list = bit-exact pass-through, same
        // "identity params ⇒ pass not emitted" invariant every other node
        // kind upholds. Once any spot is present the pass is SPATIAL (it
        // samples the input texture at an offset position, not just this
        // pixel) — cpu: null, same mechanism Detail/custom shaders use, and
        // planHasCpuReference (below) picks that up automatically.
        const spotsParams = node.spots ?? defaultSpotsParams();
        if (spotsParams.spots.length === 0) {
          index = src;
        } else {
          // Stored in anchor space; convert each spot into the output frame the
          // pass evaluates in (see the mask branch above / anchorSpace.ts) —
          // or, under perspective, hand the stored spots and the map to the
          // per-pixel anchor-space pass (spotsNode.ts's SPOTS_PERSP_WGSL).
          const pass = perspMap
            ? {
                shaderId: 'spots/clone-persp',
                wgsl: SPOTS_PERSP_WGSL,
                uniforms: packSpotsPerspUniform(spotsParams.spots, perspMap).buffer as ArrayBuffer,
              }
            : {
                shaderId: 'spots/clone',
                wgsl: SPOTS_WGSL,
                uniforms: packSpotsUniform(spotsParams.spots.map(toOutputSpot)).buffer as ArrayBuffer,
              };
          steps.push({ nodeId: id, type: 'passes', passes: [pass], src, cpu: null });
          index = steps.length - 1;
        }
      } else if (node.kind === EXTERNAL_KIND) {
        // External-tool hook node (task #41): identity when the command is
        // empty OR the CLI withheld --allow-external (ctx.allowExternal ===
        // false) — same bit-exact pass-through invariant every other node
        // kind upholds for its own identity params. No CPU mirror (cpu: null
        // territory) — the round trip depends on actual pixel content via an
        // out-of-band subprocess, nothing cpuEvalPlan could ever mirror.
        const params = node.external ?? defaultExternalParams();
        if (isIdentityExternal(params) || ctx?.allowExternal === false) {
          index = src;
        } else {
          steps.push({ nodeId: id, type: 'external', src, command: params.command, encoded: params.encoded });
          index = steps.length - 1;
        }
      } else if (node.kind === DENOISE_KIND) {
        // In-engine ML denoise (denoise v2, stage 1): identity at strength 0
        // — same bit-exact pass-through invariant every other node kind
        // upholds for its own identity params. Unlike 'external' there is no
        // ctx-level CLI gate (no --allow-external-style opt-in — this is a
        // first-party built-in, see docs/brief-bank/denoise-v2.md); the ONE
        // gate (model-download consent) lives entirely in main
        // (denoiseModel.ts) and denoiseNodeRunner.ts, resolved at RUN time,
        // never at buildPlan/compile time — a doc with a nonzero-strength
        // denoise node and no consent yet still compiles this step and
        // renders pass-through until consent is granted (see
        // GraphRenderer.checkDenoiseNodes). No CPU mirror (cpu: null
        // territory, like 'external') — the round trip depends on actual
        // pixel content via an out-of-process (main) ORT inference call.
        const params = node.denoise ?? defaultDenoiseParams();
        if (isIdentityDenoise(params)) {
          index = src;
        } else {
          steps.push({ nodeId: id, type: 'denoise', src, strength: params.strength });
          index = steps.length - 1;
        }
      } else if (node.kind === LUT_KIND) {
        // LUT import node (docs/brief-bank/lut-import-node.md): identity at
        // amount 0 (isIdentityLut), no path chosen, or the table hasn't
        // loaded/failed to load yet (ctx.lutTables — see its own doc
        // comment) — every one of these is a bit-exact pass-through, the
        // same invariant every other node kind upholds for its own identity
        // condition. 1D tables (LUT_1D_SIZE) reuse the generic 'passes'
        // step (a small storage-buffer pass, no extra GPU binding needed —
        // see lutNode.ts's buildLut1DWgsl); 3D tables (LUT_3D_SIZE, the
        // common film-sim case) need a dedicated 'lut3d' step because the
        // strip-texture sample needs a SECOND texture binding the generic
        // 'passes' shape doesn't have (mirrors 'denoise's own re-entry
        // texture bind, see graphRenderer.ts's LUT3D_SHADER).
        const params = node.lut ?? defaultLutParams();
        const table = params.path ? ctx?.lutTables?.get(params.path) : undefined;
        if (isIdentityLut(params) || !params.path || !table) {
          index = src;
        } else if (table.kind === '1d') {
          steps.push({
            nodeId: id,
            type: 'passes',
            passes: [
              {
                shaderId: `lut/1d-${table.size}`,
                wgsl: buildLut1DWgsl(table.size),
                uniforms: packLut1DStorage(table, params.amount),
                storage: true,
              },
            ],
            src,
            cpu: (px) => applyCubeLutCpu(table, params.amount, px),
          });
          index = steps.length - 1;
        } else {
          steps.push({
            nodeId: id,
            type: 'lut3d',
            src,
            path: params.path,
            amount: params.amount,
            cpu: (px) => applyCubeLutCpu(table, params.amount, px),
          });
          index = steps.length - 1;
        }
      } else if (node.kind === LOCALTONE_KIND) {
        // Local-adaptive tone node (docs/research/local-adaptive-tone.md,
        // stage 1): identity at amount 0 OR shadows=highlights=0
        // (isIdentityLocalTone) — same bit-exact pass-through invariant
        // every other node kind upholds. Spatial class (Fast Local
        // Laplacian pyramid) — no CPU mirror, see PlanStep's 'localtone'
        // doc comment.
        const params = node.localtone ?? defaultLocalToneParams();
        if (isIdentityLocalTone(params)) {
          index = src;
        } else {
          steps.push({
            nodeId: id,
            type: 'localtone',
            src,
            shadows: params.shadows,
            highlights: params.highlights,
            sigmaR: params.sigmaR,
            amount: params.amount,
          });
          index = steps.length - 1;
        }
      } else if (node.kind === 'whitebalance') {
        // the atomic WB shares the per-image Kelvin/Tint model — the uniform
        // carries the computed relative gains, and as-shot values skip
        const params = node.params ?? {};
        const g = wb.gains(params.temp ?? 0, params.tint ?? 0);
        if (g[0] === 1 && g[1] === 1 && g[2] === 1) {
          index = src;
        } else {
          const uniform: Vec4 = [g[0], g[1], g[2], 0];
          steps.push({
            nodeId: id,
            type: 'passes',
            passes: [{ shaderId: 'op/whitebalance', wgsl: opPassWgsl(OPS.whitebalance.wgsl), uniforms: vec4Buffer(uniform) }],
            src,
            cpu: (px) => OPS.whitebalance.apply(px, uniform),
          });
          index = steps.length - 1;
        }
      } else {
        if (!isOpKind(node.kind)) throw new Error(`unexpected node kind ${node.kind}`);
        const op = OPS[node.kind];
        const params = node.params ?? {};
        if (op.isIdentity(params)) {
          index = src; // default-valued op = bit-exact pass-through
        } else {
          const uniform = op.packUniform(params);
          steps.push({
            nodeId: id,
            type: 'passes',
            passes: [{ shaderId: `op/${node.kind}`, wgsl: opPassWgsl(op.wgsl), uniforms: vec4Buffer(uniform) }],
            src,
            cpu: (px) => op.apply(px, uniform),
          });
          index = steps.length - 1;
        }
      }
    }
    visiting.delete(id);
    memo.set(id, index);
    return index;
  };

  // Inspect mode (per-node-preview pack, tier 2): resolve the inspected
  // node's OWN id instead of the selected output's — see CompileContext's
  // inspectNodeId doc comment. Anything downstream of it is simply never
  // reached by resolve(), which is exactly "render up to node X".
  const targetId = ctx?.inspectNodeId !== undefined && byId.has(ctx.inspectNodeId) ? ctx.inspectNodeId : output.id;
  const outputIndex = resolve(targetId);
  // Reroutes get no thumbnail of their own (features-next.md D5), so they
  // are left out of nodeSteps.
  const nodeSteps = Object.fromEntries([...memo].filter(([id]) => byId.get(id)?.kind !== REROUTE_KIND));
  const plan: RenderPlan = { steps, output: outputIndex, nodeSteps };
  if (!isIdentityGeometry(geometry)) {
    plan.geometry = {
      angleRad: (geometry.angle * Math.PI) / 180,
      crop: geometry.crop,
      orientation: geometry.orientation ?? defaultGeometryOrientation(),
    };
    if (!isIdentityPerspective(geometry.perspective)) {
      plan.geometry.perspective = { horizontal: geometry.perspective.horizontal, vertical: geometry.perspective.vertical };
    }
  }
  const lens = inputNode.lens ?? defaultLensParams();
  // Emit plan.lens when the MANUAL fields are non-identity OR the embedded
  // profile is toggled on. Whether the profile actually does work (the image
  // must carry splines) is the renderer's call — see GraphRenderer; a
  // profile-on doc opened against a JPEG/non-Sony image resamples to nothing
  // and the renderer skips the pass, preserving the bit-exact invariant.
  if (!isIdentityLens(lens) || lens.profile?.enabled) {
    plan.lens = lens;
  }
  return plan;
}

/**
 * CPU reference for one pixel; caller must ensure every step has a mirror.
 * `x`/`y` are the render target's integer texel coords, `width`/`height` its
 * dimensions — passed through to each step's cpu mirror for position-aware
 * ops (vignette, grain); every other mirror simply ignores them.
 */
export function cpuEvalPlan(plan: RenderPlan, px: Rgb, x: number, y: number, width: number, height: number): Rgb {
  const outputs: Rgb[] = [];
  const at = (i: number) => (i < 0 ? px : outputs[i]!);
  for (const step of plan.steps) {
    if (step.type === 'passes') {
      if (!step.cpu) throw new Error(`step ${step.nodeId} has no CPU reference`);
      outputs.push(step.cpu(at(step.src), x, y, width, height));
    } else if (step.type === 'image') {
      // No CPU mirror — an image-node step reads an entirely separate
      // texture the CPU reference path never decodes (see PlanStep's doc
      // comment). Callers must check planHasCpuReference first, same
      // contract this function's own doc comment already states for a
      // custom-shader/spatial-op's null `cpu`.
      throw new Error(`step ${step.nodeId} has no CPU reference`);
    } else if (step.type === 'external') {
      // No CPU mirror — the round trip is an out-of-process subprocess over
      // GPU-readback pixels; there is nothing a JS reference implementation
      // could mirror even in principle. Same "check planHasCpuReference
      // first" contract as 'image'/spatial ops.
      throw new Error(`step ${step.nodeId} has no CPU reference`);
    } else if (step.type === 'denoise') {
      // No CPU mirror — a neural net's receptive field is spatial by
      // construction, same class of step as 'external'/spatial ops; the
      // round trip depends on main-process ORT inference over GPU-readback
      // pixels, nothing a JS reference could mirror even in principle.
      throw new Error(`step ${step.nodeId} has no CPU reference`);
    } else if (step.type === 'lut3d') {
      // Real CPU mirror (unlike 'image'/'external'/'denoise' above) — see
      // PlanStep's 'lut3d' doc comment.
      outputs.push(step.cpu(at(step.src)));
    } else if (step.type === 'localtone') {
      // No CPU mirror — the global scene reference depends on the WHOLE
      // image (spatial class, same as 'image'/'external'/'denoise' above) —
      // see PlanStep's 'localtone' doc comment.
      throw new Error(`step ${step.nodeId} has no CPU reference`);
    } else {
      const a = at(step.srcA);
      const b = at(step.srcB);
      // out = mix(a, b, maskValue.r * factor) when a mask is connected
      // (factor = the blend's own uniform, now acting as an adjustment
      // strength); exactly today's mix(a,b,amount) otherwise.
      const t =
        step.srcMask !== undefined ? Math.min(Math.max(at(step.srcMask)[0] * step.uniform[0], 0), 1) : step.uniform[0];
      // Non-normal blend mode (uniform.y, blendModes.ts): mix toward the
      // W3C blend result instead of toward b — same as the WGSL blend pass.
      const r = step.uniform[1] > 0.5 ? blendModeRgb(a, b, Math.round(step.uniform[1])) : b;
      outputs.push([a[0] + (r[0] - a[0]) * t, a[1] + (r[1] - a[1]) * t, a[2] + (r[2] - a[2]) * t]);
    }
  }
  return at(plan.output);
}

/**
 * Whether ONE compiled step has a CPU mirror — the single source of truth
 * cpuEvalPlan's own throw sites (above) key off. `planHasCpuReference` and
 * `stripNoCpuMirrorSteps` below both call this rather than each keeping
 * their own list, so "what counts as spatial/no-CPU-mirror" is defined
 * exactly once. Analytic masks are 'passes' steps with a real `cpu`
 * (cpuMaskShape, buildPlan's mask branch) — NOT excluded, despite reading
 * like a "spatial" concept; a masked blend keeps its CPU reference alive
 * exactly like an unmasked one.
 */
function stepHasCpuMirror(s: PlanStep): boolean {
  if (s.type === 'passes') return s.cpu !== null;
  if (s.type === 'image') return false; // no CPU mirror — see PlanStep's doc comment
  if (s.type === 'external') return false; // no CPU mirror — see PlanStep's doc comment
  if (s.type === 'denoise') return false; // no CPU mirror — see PlanStep's doc comment
  if (s.type === 'lut3d') return true; // real CPU mirror — see PlanStep's 'lut3d' doc comment
  if (s.type === 'localtone') return false; // no CPU mirror — see PlanStep's doc comment
  return true; // blend (always has a CPU-evaluable inline mix)
}

/**
 * True when every step in the plan has a CPU mirror (geometry/lens have none
 * — like spatial ops).
 */
export function planHasCpuReference(plan: RenderPlan): boolean {
  if (plan.geometry || plan.lens) return false;
  return plan.steps.every(stepHasCpuMirror);
}

/**
 * Build a variant of `plan` with every no-CPU-mirror step BYPASSED rather
 * than left in (which would make cpuEvalPlan throw) or refusing the whole
 * plan (planHasCpuReference's all-or-nothing check, right for callers that
 * need an EXACT reference — CanvasView.tsx's cpuReferenceMean, lutExport.ts
 * — or nothing). Used ONLY by the develop-aware filmstrip thumbnail
 * (Filmstrip.tsx's buildDevelopPlanForLook, docs/brief-bank/
 * develop-aware-thumbnails-impl.md's bug fix): that feature is a direction
 * indicator that would rather show the mirrorable color/tone edits (EV,
 * contrast, WB, curves, HSL, B&W, grading, dehaze/vignette/grain — sharpening
 * etc. is invisible at ~160px anyway) than show nothing just because the
 * look also carries a spatial op (Detail, spots, custom WGSL, external,
 * denoise, an image-composite node).
 *
 * A dropped step BYPASSES to whatever it read from — the exact "identity
 * node resolves to its own source" mechanism buildPlan's own `resolve()`
 * already uses for a default-valued op, just applied post-compile instead
 * of pre-compile. A dropped 'passes'/'external'/'denoise' step (single
 * input) bypasses to its own `src`. A dropped 'image' step is a zero-input
 * SOURCE, not a transform of one (see PlanStep's doc comment) — it has no
 * upstream to bypass to at all, so it falls back to the raw input pixel
 * (-1); a rare, deliberately-approximate edge case (an image/composite node
 * inside an otherwise-mirrorable chain), not this feature's target scenario.
 *
 * `geometry`/`lens` are dropped from the result (cpuEvalPlan never reads
 * them anyway — see thumbnailCache.ts's own doc comment on why geometry is
 * never applied to a thumbnail); `nodeSteps` comes back empty since it would
 * otherwise carry stale ORIGINAL-plan indices (per-node-preview's own
 * concern, unused by cpuEvalPlan).
 */
export function stripNoCpuMirrorSteps(plan: RenderPlan): RenderPlan {
  const resolvedAncestor: number[] = []; // old index -> old index of the nearest KEPT ancestor, or -1
  const newIndexOf = new Map<number, number>(); // old KEPT index -> new index
  const newSteps: PlanStep[] = [];
  const resolveOld = (oldIdx: number): number => (oldIdx < 0 ? -1 : resolvedAncestor[oldIdx]!);
  const toNew = (oldResolved: number): number => (oldResolved < 0 ? -1 : newIndexOf.get(oldResolved)!);

  plan.steps.forEach((step, i) => {
    if (!stepHasCpuMirror(step)) {
      resolvedAncestor[i] =
        step.type === 'passes' || step.type === 'external' || step.type === 'denoise' || step.type === 'localtone'
          ? resolveOld(step.src)
          : -1; // 'image' — zero-input source, no upstream to bypass to
      return;
    }
    if (step.type === 'passes' || step.type === 'lut3d') {
      newSteps.push({ ...step, src: toNew(resolveOld(step.src)) });
    } else if (step.type === 'blend') {
      // The only OTHER kind stepHasCpuMirror keeps — but its own inputs may
      // still need bypassing.
      const srcA = toNew(resolveOld(step.srcA));
      const srcB = toNew(resolveOld(step.srcB));
      const srcMask = step.srcMask !== undefined ? toNew(resolveOld(step.srcMask)) : undefined;
      newSteps.push({ ...step, srcA, srcB, ...(srcMask !== undefined ? { srcMask } : {}) });
    }
    newIndexOf.set(i, newSteps.length - 1);
    resolvedAncestor[i] = i;
  });

  return { steps: newSteps, output: toNew(resolveOld(plan.output)), nodeSteps: {} };
}
