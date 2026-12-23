import { useEffect, useRef, useState } from 'react';
import { HistoryPanel } from './HistoryPanel';
import { useAppStore } from '../store/appStore';
import { isDevelopFamily, isKnownFamilyId, type PresetFamilyId } from '../engine/graph/presetFamilies';
import { parsePresetFile } from '../engine/graph/presetDoc';
import { BASE_TONE_IDS, BASE_TONE_LABELS, sanitizeBaseTone, type BaseToneId } from '../engine/color/baseTone';
import {
  BLEND_KIND,
  BLEND_PARAM_DEFS,
  CUSTOM_KIND,
  OPS,
  TEMP_GRADIENT,
  TINT_GRADIENT,
  isOpKind,
  toneCurvePoint,
  type OpParamDef,
} from '../engine/graph/ops';
import {
  DEVELOP_KIND,
  outputName,
  defaultGeometryOrientation,
  defaultGeometryParams,
  defaultLensParams,
  orientedDims,
  type ExportOverrides,
  type GraphNode,
  nodeBlendMode,
} from '../engine/graph/graphDoc';
import { BLEND_MODES, isBlendMode, type BlendMode } from '../engine/graph/blendModes';
import {
  defaultColorKeyMaskShape,
  defaultLinearMaskShape,
  defaultMaskParams,
  defaultRadialMaskShape,
  MASK_KIND,
  type MaskShape,
} from '../engine/graph/maskNode';
import { DEFAULT_SPOT_FEATHER, SPOTS_CAP, SPOTS_KIND } from '../engine/graph/spotsNode';
import { IMAGE_KIND, imageBaseName } from '../engine/graph/imageNode';
import { defaultExternalParams, EXTERNAL_KIND } from '../engine/graph/externalNode';
import { defaultDenoiseParams, DENOISE_KIND } from '../engine/graph/denoiseNode';
import { denoiseModelSizeLabel } from '../../../shared/denoiseModel';
import { EXPORT_COLOR_SPACES, EXPORT_SHARPEN_VALUES } from '../../../shared/ipc';
import { defaultLutParams, LUT_KIND } from '../engine/graph/lutNode';
import { defaultLocalToneParams, LOCALTONE_KIND, LOCALTONE_SIGMA_R_DEFAULT } from '../engine/graph/localToneNode';
import { REROUTE_KIND } from '../engine/graph/rerouteNode';
import { anchorRadiusToOutput, outputRadiusToAnchor } from '../engine/graph/anchorSpace';
import {
  defaultDevelopParams,
  defaultParametricCurve,
  GRADING_REGIONS,
  HSL_BAND_CENTER_DEG,
  HSL_BANDS,
  PARAMETRIC_SPLIT_RANGE,
  PARAMETRIC_SPLITS,
  parametricSplitRange,
  type DevelopParams,
  type HslBand,
  type ParametricCurveParams,
  type ParametricSplit,
  type ProfileParams,
} from '../engine/graph/developNode';
import { ColorWheel } from './ColorWheel';
import { createDefaultCustomShaderParams } from '../engine/graph/customShaderNode';
import { ShaderEditor } from './ShaderEditor';
import { ToneCurveEditor } from './ToneCurveEditor';
import { capitalized } from './labels';
import { showAcrLookOption } from './profileSourceOptions';
import { Button, Checkbox, IconButton, ParamField, ParamRow, Row, Section, Segmented, Select, TextField, type ParamDef } from './kit';

/**
 * A node parameter as a kit ParamRow (label + number field; double-click resets). Commits through
 * updateNodeParam(nodeId, def.key, v). `defaultValue` overrides the static def.default
 * (WB resets to the image's as-shot values).
 */
function NodeParamRow({
  nodeId,
  def,
  value,
  defaultValue,
  testId,
}: {
  nodeId: string;
  def: OpParamDef;
  value: number;
  defaultValue?: number;
  /** Optional data-testid on the number field — most rows are found by label/position instead. */
  testId?: string;
}) {
  const updateNodeParam = useAppStore((s) => s.updateNodeParam);
  return (
    <ParamRow
      def={def}
      value={value}
      defaultValue={defaultValue}
      data-testid={testId}
      onChange={(v) => updateNodeParam(nodeId, def.key, v)}
    />
  );
}

/**
 * A ParamRow whose store action takes a coalesceKey (lens, masks, spots, and the node kinds with
 * their own setter): `commit(v, key)` gets one key per drag, so a drag is one undo entry. A run of
 * key steps (↑ ↓) shares a key until the next press on the row; a typed value or a reset passes
 * null, an entry of its own.
 */
function SessionParamRow({
  def,
  value,
  sessionKey,
  commit,
  title,
  testId,
}: {
  def: ParamDef;
  value: number;
  /** Prefix of the coalesceKey; unique per node and field. */
  sessionKey: string;
  commit: (v: number, coalesceKey: string | null) => void;
  title?: string;
  testId?: string;
}) {
  const session = useRef<number | null>(null);
  return (
    <div
      onPointerDown={() => {
        session.current = Date.now();
      }}
      onPointerUp={() => {
        session.current = null;
      }}
    >
      <ParamRow
        def={def}
        value={value}
        title={title}
        data-testid={testId}
        onChange={(v, how) => {
          if (how === 'type' || how === 'reset') {
            commit(v, null);
            return;
          }
          session.current ??= Date.now();
          commit(v, `${sessionKey}:${session.current}`);
        }}
      />
    </div>
  );
}

/** A Develop slider: `key` is the dotted path into DevelopParams, which is also what a commit writes. */
type DevelopRowDef = OpParamDef & { testId?: string };

const develop = (key: string, label: string, min: number, max: number, step: number, def: number, testId?: string): DevelopRowDef => ({
  key,
  label,
  min,
  max,
  step,
  default: def,
  testId,
});

/** The number at `key`'s path in the Develop params. */
function developValue(params: DevelopParams, key: string): number | undefined {
  const v = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], params);
  return typeof v === 'number' ? v : undefined;
}

/** One row per def: adding a Develop slider is adding a line to its section's defs. */
function DevelopRows({ nodeId, params, defs }: { nodeId: string; params: DevelopParams; defs: DevelopRowDef[] }) {
  return defs.map((def) => (
    <NodeParamRow
      key={def.key}
      nodeId={nodeId}
      def={def}
      value={developValue(params, def.key) ?? def.default}
      testId={def.testId}
    />
  ));
}

const BASIC_DEFS = [
  develop('basic.ev', 'Exposure', -5, 5, 0.01, 0),
  develop('basic.contrast', 'Contrast', -100, 100, 1, 0),
  develop('basic.highlights', 'Highlights', -100, 100, 1, 0),
  develop('basic.shadows', 'Shadows', -100, 100, 1, 0),
  develop('basic.whites', 'Whites', -100, 100, 1, 0),
  develop('basic.blacks', 'Blacks', -100, 100, 1, 0),
  develop('basic.saturation', 'Saturation', -100, 100, 1, 0),
  develop('basic.vibrance', 'Vibrance', -100, 100, 1, 0),
];

const REGION_DEFS = [
  develop('toneCurve.parametric.highlights', 'Highlights', -100, 100, 1, 0, 'curve-region-highlights'),
  develop('toneCurve.parametric.lights', 'Lights', -100, 100, 1, 0, 'curve-region-lights'),
  develop('toneCurve.parametric.darks', 'Darks', -100, 100, 1, 0, 'curve-region-darks'),
  develop('toneCurve.parametric.shadows', 'Shadows', -100, 100, 1, 0, 'curve-region-shadows'),
];

const SPLIT_LABELS: Record<ParametricSplit, string> = {
  shadowSplit: 'Shadow Split',
  midtoneSplit: 'Midtone Split',
  highlightSplit: 'Highlight Split',
};

/**
 * Where the regions meet. A row keeps its whole range, so its bar does not move when a neighbour
 * does; a value past a neighbour is committed as the nearest one allowed.
 */
function SplitRows({ nodeId, parametric }: { nodeId: string; parametric: ParametricCurveParams }) {
  const updateNodeParam = useAppStore((s) => s.updateNodeParam);
  const defaults = defaultParametricCurve();
  return PARAMETRIC_SPLITS.map((split) => {
    const [min, max] = PARAMETRIC_SPLIT_RANGE[split];
    return (
      <ParamRow
        key={split}
        def={{ label: SPLIT_LABELS[split], min, max, step: 1, default: defaults[split] }}
        value={parametric[split]}
        data-testid={`curve-split-row-${split}`}
        onChange={(v) => {
          const [lo, hi] = parametricSplitRange(parametric, split);
          updateNodeParam(nodeId, `toneCurve.parametric.${split}`, Math.min(hi, Math.max(lo, v)));
        }}
      />
    );
  });
}

const PROFILE_DEFS = [develop('profile.amount', 'Amount', 0, 100, 1, 0)];

const GRADING_DEFS = [
  develop('grading.blending', 'Blending', 0, 100, 1, 50),
  develop('grading.balance', 'Balance', -100, 100, 1, 0),
];

const SHARPEN_DEFS = [
  develop('detail.sharpen.amount', 'Amount', 0, 150, 1, 0),
  develop('detail.sharpen.radius', 'Radius', 0.5, 3, 0.1, 1),
  develop('detail.sharpen.masking', 'Masking', 0, 100, 1, 0),
];

const NOISE_DEFS = [
  develop('detail.noiseLuminance.amount', 'Luminance', 0, 100, 1, 0),
  develop('detail.noiseLuminance.detail', 'Luminance Detail', 0, 100, 1, 50, 'detail-noise-luminance-detail'),
  develop('detail.noiseLuminance.contrast', 'Luminance Contrast', 0, 100, 1, 0, 'detail-noise-luminance-contrast'),
  develop('detail.noiseColor.amount', 'Color', 0, 100, 1, 0),
  develop('detail.noiseColor.detail', 'Color Detail', 0, 100, 1, 50, 'detail-noise-color-detail'),
  develop('detail.noiseColor.smoothness', 'Color Smoothness', 0, 100, 1, 50, 'detail-noise-color-smoothness'),
];

const EFFECTS_DEFS = [
  develop('effects.dehaze', 'Dehaze', -100, 100, 1, 0),
  develop('effects.clarity', 'Clarity', -100, 100, 1, 0),
  develop('effects.texture', 'Texture', -100, 100, 1, 0),
  develop('effects.grain', 'Grain', 0, 100, 1, 0),
  develop('effects.grainSize', 'Grain Size', 1, 3, 0.1, 1.5),
  develop('effects.grainRoughness', 'Roughness', 0, 100, 1, 50),
  develop('effects.vignette', 'Vignette', -100, 100, 1, 0),
  develop('effects.vignetteMidpoint', 'Midpoint', 0, 1, 0.01, 0.5),
];

const HSL_CHANNELS = [
  { id: 'h', label: 'Hue', 'data-testid': 'hsl-tab-h' },
  { id: 's', label: 'Saturation', 'data-testid': 'hsl-tab-s' },
  { id: 'l', label: 'Luminance', 'data-testid': 'hsl-tab-l' },
];

/** Per-band track ramp: hue = reachable rotation, sat = gray→vivid, lum = dark→bright. */
function hslTrackGradient(band: HslBand, channel: 'h' | 's' | 'l'): string {
  const c = HSL_BAND_CENTER_DEG[band];
  if (channel === 'h') {
    return `linear-gradient(90deg, hsl(${(c + 330) % 360},80%,55%), hsl(${c},80%,55%), hsl(${(c + 30) % 360},80%,55%))`;
  }
  if (channel === 's') {
    return `linear-gradient(90deg, hsl(${c},0%,55%), hsl(${c},90%,55%))`;
  }
  return `linear-gradient(90deg, hsl(${c},60%,20%), hsl(${c},60%,80%))`;
}

/** LR-style HSL section: 3 sub-tabs × 8 band sliders with band-color tracks. */
function HslSection({ node, params }: { node: GraphNode; params: DevelopParams }) {
  const [channel, setChannel] = useState<'h' | 's' | 'l'>('h');
  return (
    <>
      <div className="inspector-row">
        <Segmented
          aria-label="HSL channel"
          items={HSL_CHANNELS}
          value={channel}
          onChange={(id) => setChannel(id as 'h' | 's' | 'l')}
        />
      </div>
      {HSL_BANDS.map((band) => (
        <NodeParamRow
          key={`${band}.${channel}`}
          nodeId={node.id}
          def={{
            key: `hsl.${band}.${channel}`,
            label: capitalized(band),
            min: -100,
            max: 100,
            step: 1,
            default: 0,
            gradient: hslTrackGradient(band, channel),
          }}
          value={params.hsl[band][channel]}
        />
      ))}
    </>
  );
}

/** Desaturated tint per band (brief: "shown desaturated-tinted") — same hue center as hslTrackGradient's tracks, much lower saturation so the B&W tabs read as siblings of the HSL tabs without competing with them. */
function bwTrackGradient(band: HslBand): string {
  const c = HSL_BAND_CENTER_DEG[band];
  return `linear-gradient(90deg, hsl(${c},22%,32%), hsl(${c},22%,62%))`;
}

/**
 * B&W section (docs/brief-bank/bw-mixer.md): an enable toggle + the 8
 * HSL_BANDS sliders, in the HSL tab's visual style (same band swatch hues,
 * desaturated-tinted). Disabled collapses to just the toggle — no auto-mix
 * button in v1. `mix` stays inert-but-preserved while disabled (toggling
 * back on restores whatever was dialed in).
 */
function BwSection({ node, params }: { node: GraphNode; params: DevelopParams }) {
  const setDevelopBwEnabled = useAppStore((s) => s.setDevelopBwEnabled);
  const bw = params.bw;
  return (
    <>
      <div className="inspector-row">
        <Checkbox data-testid="bw-enable" checked={bw.enabled} onChange={(on) => setDevelopBwEnabled(node.id, on)}>
          Convert to Black &amp; White
        </Checkbox>
      </div>
      {bw.enabled &&
        HSL_BANDS.map((band, i) => (
          <NodeParamRow
            key={band}
            nodeId={node.id}
            def={{
              key: `bw.mix.${i}`,
              label: capitalized(band),
              min: -100,
              max: 100,
              step: 1,
              default: 0,
              gradient: bwTrackGradient(band),
            }}
            value={bw.mix[i] ?? 0}
          />
        ))}
    </>
  );
}

/**
 * Base tone (docs/decisions/0001 + 0002): the named display transform that
 * maps the neutral decode into display range. 'None' is the fresh-RAW
 * default; presets carry the choice with the basic-tone family.
 */
function BaseToneSelect({ nodeId, profile }: { nodeId: string; profile: ProfileParams }) {
  const setDevelopBaseTone = useAppStore((s) => s.setDevelopBaseTone);
  const previewBaseTone = useAppStore((s) => s.previewBaseTone);
  const dcpToneActive = useAppStore((s) => s.dcpHasToneCurve && s.dcpProfileStatus === 'ready');
  const value = sanitizeBaseTone(profile.baseTone);
  const [open, setOpen] = useState(false);
  // Keyboard highlight while open; hovering a row moves it too.
  const [active, setActive] = useState<BaseToneId>(value);
  // A tone-carrying DCP already maps tone inside the profile lattice; a base
  // tone on top applies tone twice. Allowed (a deliberate stack is legal), but
  // never silent.
  const doubleTone = profile.source === 'dcp' && dcpToneActive && value !== 'none';
  // Hover preview: a plain row list instead of a native <select> (an OS-drawn
  // popup gives no hover events), same reason as PresetsMenu. Hovering only
  // swaps the RENDER (previewLook); the doc and history change on click.
  const close = () => {
    setOpen(false);
    previewBaseTone(null);
  };
  useEffect(() => () => previewBaseTone(null), [previewBaseTone]);
  const hover = (id: BaseToneId) => {
    setActive(id);
    previewBaseTone(id === value ? null : { nodeId, baseTone: id });
  };
  const commit = (id: BaseToneId) => {
    close();
    setDevelopBaseTone(nodeId, id);
  };
  const onKeyDown = (ev: React.KeyboardEvent) => {
    if (!open) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        setActive(value);
        setOpen(true);
      }
      return;
    }
    const i = BASE_TONE_IDS.indexOf(active);
    if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
    } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const n = BASE_TONE_IDS.length;
      hover(BASE_TONE_IDS[(i + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n]!);
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      commit(active);
    }
  };
  return (
    <>
      <Row label="Base Tone">
        <span className="base-tone-menu">
          <Button
            className="base-tone-button"
            data-testid="base-tone-select"
            data-value={value}
            aria-haspopup="listbox"
            aria-expanded={open}
            tip="Hover a choice to preview it; click to apply"
            onClick={() => {
              if (open) close();
              else {
                setActive(value);
                setOpen(true);
              }
            }}
            onKeyDown={onKeyDown}
          >
            {BASE_TONE_LABELS[value]}
          </Button>
          {open && (
            <>
              <div className="add-node-menu-backdrop" onClick={close} />
              <div className="base-tone-list" role="listbox" data-testid="base-tone-list" onMouseLeave={() => previewBaseTone(null)}>
                {BASE_TONE_IDS.map((id) => (
                  <div
                    key={id}
                    role="option"
                    aria-selected={id === value}
                    data-testid={`base-tone-option-${id}`}
                    className={`preset-row${id === value ? ' preset-row--selected' : ''}${id === active ? ' base-tone-row--active' : ''}`}
                    onMouseEnter={() => hover(id)}
                    onClick={() => commit(id)}
                  >
                    {BASE_TONE_LABELS[id]}
                  </div>
                ))}
              </div>
            </>
          )}
        </span>
      </Row>
      {doubleTone && (
        <div className="inspector-hint inspector-hint--warning" data-testid="base-tone-dcp-hint">
          この DCP はトーンカーブを内蔵しています。ベーストーンと二重にかかるので、DCP 使用時は None がおすすめです。
        </div>
      )}
    </>
  );
}

/**
 * DCP camera-profile mode (docs/brief-bank/dcp-profile.md, stage 1) —
 * minimal source selector: Built-in (today's base-curve + round-6 lattice,
 * the default) vs a user-chosen .dcp file, executing the DNG spec's own
 * camera-profile pipeline (engine/color/dcp/). Deliberately small (per the
 * brief) — polish is a later stage. The `Amount` slider right below this
 * component (rendered by the caller) blends either mode's result the same
 * way, so it isn't duplicated here.
 */
function DcpSourceControls({ nodeId, profile }: { nodeId: string; profile: ProfileParams }) {
  const setDevelopProfileSource = useAppStore((s) => s.setDevelopProfileSource);
  const setDevelopProfileDcpPath = useAppStore((s) => s.setDevelopProfileDcpPath);
  const dcpProfileStatus = useAppStore((s) => s.dcpProfileStatus);
  const dcpProfileError = useAppStore((s) => s.dcpProfileError);
  // "Adobe Color (local)" mode (stage base-2, fix ②, docs/research/lr-base-
  // gap.md): runtime-discovered only (no manual file picker — the brief's
  // own posture) — `acrLookAvailable` is re-probed on every image open (see
  // appStore.ts's `refreshAcrLook`) and drives whether the option even
  // appears, so there is never a dead selectable option pointing at files
  // that aren't on this machine.
  const acrLookAvailable = useAppStore((s) => s.acrLookAvailable);
  const acrLookStatus = useAppStore((s) => s.acrLookStatus);
  const acrLookError = useAppStore((s) => s.acrLookError);
  const source = profile.source === 'dcp' ? 'dcp' : profile.source === 'acrlook' ? 'acrlook' : 'builtin';
  const chooseFile = async () => {
    const result = await window.silverbox.openDcpDialog();
    if (result.canceled) return;
    setDevelopProfileDcpPath(nodeId, result.path);
    if (source !== 'dcp') setDevelopProfileSource(nodeId, 'dcp');
  };
  return (
    <>
      <Row label="Source">
        <Select
          aria-label="Profile source"
          data-testid="profile-source-select"
          value={source}
          onChange={(ev) => {
            const v = ev.target.value;
            setDevelopProfileSource(nodeId, v === 'dcp' ? 'dcp' : v === 'acrlook' ? 'acrlook' : 'builtin');
          }}
        >
          <option value="builtin">Built-in</option>
          <option value="dcp">DCP file…</option>
          {/* Hidden for new choices (decision 0003, flag in
              profileSourceOptions.ts) and whenever the local files aren't
              present — never a dead option; if the CURRENT doc already
              names 'acrlook' (e.g. an older sidecar) it's kept selectable
              so the user isn't silently bounced to a different mode. */}
          {showAcrLookOption(acrLookAvailable, source) && <option value="acrlook">Adobe Color (local)</option>}
        </Select>
      </Row>
      {source === 'dcp' && (
        <div className="inspector-row">
          <Button data-testid="dcp-choose-file-button" onClick={() => void chooseFile()}>
            Choose DCP file…
          </Button>
          <span className="inspector-file" data-testid="dcp-profile-path" title={profile.dcpPath || undefined}>
            {profile.dcpPath ? profile.dcpPath.split('/').pop() : 'No file chosen'}
          </span>
          {dcpProfileStatus === 'loading' && <span data-testid="dcp-profile-status">Loading…</span>}
          {dcpProfileStatus === 'error' && (
            <span className="inspector-error-text" data-testid="dcp-profile-status" title={dcpProfileError ?? undefined}>
              {dcpProfileError ?? 'Failed to load'}
            </span>
          )}
        </div>
      )}
      {source === 'acrlook' && (
        <div className="inspector-row">
          {acrLookStatus === 'loading' && <span data-testid="acrlook-profile-status">Loading…</span>}
          {acrLookStatus === 'error' && (
            <span className="inspector-error-text" data-testid="acrlook-profile-status" title={acrLookError ?? undefined}>
              {acrLookError ?? 'Failed to load'}
            </span>
          )}
        </div>
      )}
    </>
  );
}

/** The aggregated Develop panel — Basic now; more sections per spec order. */
function DevelopInspector({ node }: { node: GraphNode }) {
  const wbModel = useAppStore((s) => s.wbModel);
  const wbPicking = useAppStore((s) => s.wbPicking);
  const setWbPicking = useAppStore((s) => s.setWbPicking);
  const imageStatus = useAppStore((s) => s.imageStatus);
  const resetDevelopNode = useAppStore((s) => s.resetDevelopNode);
  const project = useAppStore((s) => s.project);
  const revertFamilyToLook = useAppStore((s) => s.revertFamilyToLook);
  const resetAllFamiliesToLook = useAppStore((s) => s.resetAllFamiliesToLook);
  const unlinkLook = useAppStore((s) => s.unlinkLook);
  const params: DevelopParams = node.develop ?? defaultDevelopParams();
  const basic = params.basic as unknown as Record<string, number>;
  const wbDefs: OpParamDef[] = [
    { key: 'basic.temp', label: 'Temp', min: 2000, max: 50000, step: 1, default: 0, scale: 'log', gradient: TEMP_GRADIENT },
    { key: 'basic.tint', label: 'Tint', min: -150, max: 150, step: 1, default: 0, gradient: TINT_GRADIENT },
  ];
  const wbDefault = (key: string) => (key === 'basic.temp' ? wbModel.asShot.temp : wbModel.asShot.tint);
  const wbValue = (key: string) => {
    const v = basic[key.split('.')[1]!] ?? 0;
    return v !== 0 || key === 'basic.tint' ? v : wbDefault(key); // temp 0 = unresolved placeholder
  };

  // Linked look (docs/brief-bank/linked-looks-stage-b.md): which develop
  // families the look OFFERS (its own `includes`) is only known by reading
  // the shared-look file — fetched once per (node, look) pair, same
  // fetch-on-demand idiom PresetsMenu's hover preview uses. `forkedFamilies`
  // = offered families NOT currently in `follows` — the 「この写真だけ
  // 個別調整中」 badge's own condition (semantic 4).
  const link = node.link;
  const [offeredFamilies, setOfferedFamilies] = useState<PresetFamilyId[]>([]);
  useEffect(() => {
    let cancelled = false;
    if (!link || !project) {
      setOfferedFamilies([]);
      return;
    }
    void (async () => {
      const text = await window.silverbox.sharedLookRead(project.dir, link.look);
      if (cancelled) return;
      if (!text) {
        // Missing/unreadable shared-look file (e.g. deleted this session,
        // or a git checkout that dropped it — stage D's drift detection is
        // out of scope here, but this stage must still degrade quietly
        // rather than leave stale badge state around): "link present but
        // look unavailable" — no offered families known, so no fork badge
        // and no per-family revert button render, and the "共通ルックに
        // リセット" button (gated on offeredFamilies.length > 0) disables
        // itself. No crash either way.
        setOfferedFamilies([]);
        return;
      }
      try {
        const parsed = parsePresetFile(text);
        const offered = (parsed.includes ?? []).filter(isKnownFamilyId).filter(isDevelopFamily);
        if (!cancelled) setOfferedFamilies(offered);
      } catch {
        if (!cancelled) setOfferedFamilies([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [link, project]);

  const forkedFamilies = new Set(link ? offeredFamilies.filter((f) => !link.follows.includes(f)) : []);
  const familyBadge = (family: PresetFamilyId) => {
    if (!forkedFamilies.has(family)) return null;
    return (
      <span className="family-fork-badge" data-testid={`family-fork-badge-${family}`}>
        この写真だけ個別調整中
        <Button
          data-testid={`family-revert-${family}`}
          onClick={() => void revertFamilyToLook(node.id, family)}
          tip="共通ルックに合わせる — re-write this family's values from the shared look"
        >
          合わせる
        </Button>
      </span>
    );
  };
  // "Basic" combines the basic-tone AND wb families in one UI section — the
  // badge fires if EITHER is forked (a deliberate simplification: the
  // section groups two families visually, so its badge does too).
  const basicBadge = forkedFamilies.has('basic-tone') || forkedFamilies.has('wb') ? familyBadge('basic-tone') ?? familyBadge('wb') : null;

  return (
    <>
      <div className="inspector-title-row">
        <div className="inspector-title">Develop</div>
        <Button
          data-testid="develop-reset-button"
          disabled={imageStatus !== 'ready'}
          tip="Reset this Develop node to the fresh-open defaults for this photo (one undo entry)"
          onClick={() => resetDevelopNode(node.id)}
        >
          Reset Develop
        </Button>
      </div>
      {link && (
        <div className="inspector-title-row linked-look-row" data-testid="linked-look-row">
          <div className="inspector-title" data-testid="linked-look-name">
            共通ルック: {link.look}
          </div>
          <Button
            data-testid="linked-look-reset-all"
            disabled={imageStatus !== 'ready' || offeredFamilies.length === 0}
            tip="共通ルックにリセット — re-follow every offered family"
            onClick={() => void resetAllFamiliesToLook(node.id)}
          >
            共通ルックにリセット
          </Button>
          <Button
            data-testid="linked-look-unlink"
            disabled={imageStatus !== 'ready'}
            tip="共通ルックから外す — 見た目は変わらない (values untouched, only the link metadata is dropped)"
            onClick={() => void unlinkLook(node.id)}
          >
            共通ルックから外す
          </Button>
        </div>
      )}
      <Section title="Profile">
        <DcpSourceControls nodeId={node.id} profile={params.profile} />
        <DevelopRows nodeId={node.id} params={params} defs={PROFILE_DEFS} />
      </Section>
      {/* Base tone sits with Profile, above Basic: it is the look you pick
          first and rarely revisit (LR puts its profile picker at the top of
          Basic, too), even though it runs after the Basic sliders
          (docs/decisions/0001). It rides the basic-tone preset family, whose
          fork badge stays on Basic only (one badge per family). */}
      <Section title="Base Tone">
        <BaseToneSelect nodeId={node.id} profile={params.profile} />
      </Section>
      <Section title="Basic" badge={basicBadge}>
        <div className="inspector-row">
          <Button
            data-testid="wb-eyedropper"
            aria-pressed={wbPicking}
            tip="Pick a neutral point in the image to set white balance (Esc to cancel)"
            onClick={() => setWbPicking(!wbPicking)}
          >
            {wbPicking ? 'Click the image…' : 'Eyedropper'}
          </Button>
        </div>
        {wbDefs.map((def) => (
          <NodeParamRow
            key={def.key}
            nodeId={node.id}
            def={def}
            value={wbValue(def.key)}
            defaultValue={wbDefault(def.key)}
          />
        ))}
        <DevelopRows nodeId={node.id} params={params} defs={BASIC_DEFS} />
      </Section>
      <Section title="Tone Curve" badge={familyBadge('curves')}>
        <ToneCurveEditor nodeId={node.id} params={params} />
        <div className="detail-group-label">Region</div>
        <DevelopRows nodeId={node.id} params={params} defs={REGION_DEFS} />
        <SplitRows nodeId={node.id} parametric={params.toneCurve.parametric} />
      </Section>
      <Section title="HSL" badge={familyBadge('hsl')}>
        <HslSection node={node} params={params} />
      </Section>
      <Section title="B&W" badge={familyBadge('bw')}>
        <BwSection node={node} params={params} />
      </Section>
      <Section title="Color Grading" badge={familyBadge('grading')}>
        <div className="grading-wheels">
          {GRADING_REGIONS.map((region) => (
            <ColorWheel key={region} nodeId={node.id} region={region} wheel={params.grading[region]} />
          ))}
        </div>
        <DevelopRows nodeId={node.id} params={params} defs={GRADING_DEFS} />
      </Section>
      <Section title="Detail" badge={familyBadge('detail')}>
        <div className="detail-group-label">Sharpening</div>
        <DevelopRows nodeId={node.id} params={params} defs={SHARPEN_DEFS} />
        <div className="detail-group-label">Noise Reduction</div>
        <DevelopRows nodeId={node.id} params={params} defs={NOISE_DEFS} />
        <div className="detail-hint inspector-hint">
          Preview is downsampled — judge sharpening/NR at 100% zoom or in the exported file.
        </div>
      </Section>
      <Section title="Effects" badge={familyBadge('effects')}>
        <DevelopRows nodeId={node.id} params={params} defs={EFFECTS_DEFS} />
      </Section>
    </>
  );
}

/** A declared shader param as a row: 200 steps over its range (0.01 for an empty one). */
function shaderParamDef(p: { name: string; min: number; max: number; default: number }): ParamDef {
  const step = (p.max - p.min) / 200 || 0.01;
  // a typed value may be finer than the step; trailing zeros are not shown
  const precision = Math.min(8, Math.max(4, Math.ceil(-Math.log10(step)) + 1));
  return { label: p.name, min: p.min, max: p.max, step, default: p.default, precision };
}

/** customShader inspector: GUI param declarations + the Monaco WGSL editor. */
function CustomShaderInspector({ node }: { node: GraphNode }) {
  const addShaderParam = useAppStore((s) => s.addShaderParam);
  const removeShaderParam = useAppStore((s) => s.removeShaderParam);
  const updateShaderParam = useAppStore((s) => s.updateShaderParam);
  const [draft, setDraft] = useState({ name: '', min: '0', max: '1', default: '0' });
  const [addError, setAddError] = useState<string | null>(null);
  const shader = node.shader ?? createDefaultCustomShaderParams();

  const add = () => {
    const err = addShaderParam(node.id, {
      name: draft.name.trim(),
      min: Number(draft.min),
      max: Number(draft.max),
      default: Number(draft.default),
    });
    setAddError(err);
    if (!err) setDraft({ name: '', min: '0', max: '1', default: '0' });
  };

  return (
    <>
      <div className="inspector-title">Custom Shader — {node.id}</div>
      <Section title="Parameters">
        {shader.params.map((p) => (
          <div key={p.name} className="shader-param-row">
            <ParamRow
              def={shaderParamDef(p)}
              value={p.value}
              onChange={(v) => updateShaderParam(node.id, p.name, v)}
            />
            <IconButton label={`remove ${p.name}`} variant="ghost" onClick={() => removeShaderParam(node.id, p.name)}>
              ✕
            </IconButton>
          </div>
        ))}
        <div className="shader-add-param-row">
          <TextField
            aria-label="Parameter name"
            placeholder="Name"
            value={draft.name}
            data-testid="shader-param-name"
            onChange={(ev) => setDraft({ ...draft, name: ev.target.value })}
          />
          {(['min', 'max', 'default'] as const).map((k) => (
            <TextField
              key={k}
              numeric
              aria-label={k}
              title={k}
              value={draft[k]}
              onChange={(ev) => setDraft({ ...draft, [k]: ev.target.value })}
            />
          ))}
          <Button onClick={add} disabled={draft.name.trim() === ''} data-testid="shader-param-add">
            + Add
          </Button>
        </div>
        {addError && <div className="inspector-error-text inspector-error-text--block">{addError}</div>}
        <div className="inspector-hint">Params become P.&lt;name&gt; (f32) in the shader body.</div>
      </Section>
      <Section title="Shader (WGSL)">
        <ShaderEditor nodeId={node.id} src={shader.code.src} />
      </Section>
    </>
  );
}

/** x/y plot of the tone curve in encoded space (identity = the diagonal). */
function CurvePreview({ node }: { node: GraphNode }) {
  const uniform = OPS.tonecurve.packUniform(node.params ?? {});
  const size = 120;
  const points = Array.from({ length: 65 }, (_, i) => {
    const x = i / 64;
    return `${x * size},${(1 - toneCurvePoint(x, uniform)) * size}`;
  }).join(' ');
  return (
    <svg
      className="curve-preview"
      data-testid="curve-preview"
      viewBox={`0 0 ${size} ${size}`}
      width={size}
      height={size}
    >
      <line x1="0" y1={size} x2={size} y2="0" stroke="var(--vn-border)" strokeDasharray="3 3" />
      <polyline points={points} fill="none" stroke="var(--vn-text)" strokeWidth="1.5" />
    </svg>
  );
}

const LENS_SLIDER_DEFS: { key: 'distortion' | 'caRed' | 'caBlue' | 'vignette'; label: string; min: number; max: number }[] = [
  { key: 'distortion', label: 'Distortion', min: -100, max: 100 },
  { key: 'caRed', label: 'CA Red', min: -100, max: 100 },
  { key: 'caBlue', label: 'CA Blue', min: -100, max: 100 },
  { key: 'vignette', label: 'Vignetting', min: 0, max: 100 },
];

/**
 * Manual lens corrections — optical, so (like geometry/crop) it lives on the
 * input node rather than a Develop section. Pinned as the input node's ONLY
 * inspector content (geometry itself is edited via the crop overlay, not a
 * slider here). Each row commits through setLens with a per-drag session key
 * (SessionParamRow), so a whole drag is one undo entry.
 */
function LensSection({ node }: { node: GraphNode }) {
  const setLens = useAppStore((s) => s.setLens);
  // The embedded profile lives on the decoded image (parsed from the ARW);
  // the checkbox is disabled + hinted when there is none (JPEG / non-Sony).
  const hasProfile = useAppStore((s) => !!s.image?.profile);
  // EXIF LensModel (task #51 §2), shown next to the toggle so the user can see
  // WHICH lens the embedded profile corrects (e.g. "FE 24mm F2.8 G").
  const lensModel = useAppStore((s) => s.image?.lensModel);
  const lens = node.lens ?? defaultLensParams();
  const profileEnabled = lens.profile?.enabled ?? false;

  return (
    <Section title="Lens Corrections">
      <div className="inspector-row" title={hasProfile ? undefined : 'No embedded profile (JPEG or non-Sony image)'}>
        <Checkbox
          data-testid="lens-profile-toggle"
          disabled={!hasProfile}
          checked={hasProfile && profileEnabled}
          onChange={(enabled) => setLens({ ...lens, profile: { enabled } }, null)}
        >
          Profile corrections (embedded)
        </Checkbox>
        {lensModel && (
          <span className="inspector-file" data-testid="lens-profile-model" title={lensModel}>
            {lensModel}
          </span>
        )}
      </div>
      {LENS_SLIDER_DEFS.map((d) => (
        <SessionParamRow
          key={d.key}
          def={{ label: d.label, min: d.min, max: d.max, step: 1, default: 0 }}
          value={lens[d.key]}
          sessionKey={`lens:${node.id}:${d.key}`}
          commit={(v, key) => setLens({ ...lens, [d.key]: v }, key)}
        />
      ))}
    </Section>
  );
}

const MASK_TYPES = [
  { id: 'radial', label: 'Radial', 'data-testid': 'mask-type-radial' },
  { id: 'linear', label: 'Linear', 'data-testid': 'mask-type-linear' },
  { id: 'colorKey', label: 'Color Key', 'data-testid': 'mask-type-colorkey' },
];

const FRESH_MASK_SHAPE: Record<MaskShape['type'], () => MaskShape> = {
  radial: defaultRadialMaskShape,
  linear: defaultLinearMaskShape,
  colorKey: defaultColorKeyMaskShape,
};

type MaskField = Omit<ParamDef, 'default'> & { key: string };
const maskField = (key: string, label: string, min: number, max: number, step: number): MaskField => ({ key, label, min, max, step });

const MASK_FIELDS: Record<MaskShape['type'], MaskField[]> = {
  radial: [
    maskField('cx', 'Center X', 0, 1, 0.01),
    maskField('cy', 'Center Y', 0, 1, 0.01),
    maskField('radius', 'Radius', 0, 1.5, 0.01),
    maskField('feather', 'Feather', 0, 1, 0.01),
  ],
  linear: [
    maskField('x0', 'X0', -0.5, 1.5, 0.01),
    maskField('y0', 'Y0', -0.5, 1.5, 0.01),
    maskField('x1', 'X1', -0.5, 1.5, 0.01),
    maskField('y1', 'Y1', -0.5, 1.5, 0.01),
    maskField('feather', 'Feather', 0, 1, 0.01),
  ],
  colorKey: [
    maskField('hue', 'Hue', 0, 360, 1),
    maskField('hueRange', 'Hue Range', 0, 180, 1),
    maskField('sat', 'Saturation', 0, 1, 0.01),
    maskField('satRange', 'Sat Range', 0, 1, 0.01),
    maskField('lum', 'Luminance', 0, 1, 0.01),
    maskField('lumRange', 'Lum Range', 0, 1, 0.01),
    maskField('softness', 'Softness', 0, 1, 0.01),
  ],
};

const maskNumber = (shape: MaskShape, key: string): number => (shape as unknown as Record<string, number>)[key] ?? 0;

/**
 * Mask node inspector (masks milestone): a shape-type toggle (fresh default
 * shape of the other type — combine modes/multi-shape editing ship later, so
 * only shapes[0] is ever touched here), numeric rows for its geometry (the
 * canvas overlay's drag handles edit the SAME fields), and feather/invert.
 * Each field's own session key coalesces a whole drag into one undo entry
 * (SessionParamRow); the type toggle and the invert checkbox are each their
 * own discrete undo entry. A row resets to the fresh shape's value.
 *
 * colorKey (secondary color mask) adds an eyedropper (same picking-mode
 * pattern as the WB eyedropper — see CanvasView's handleColorKeyPick) that
 * seeds hue/sat/lum from a clicked pixel in one undo entry, plus its own
 * numeric rows.
 */
function MaskInspector({ node }: { node: GraphNode }) {
  const setMaskShape = useAppStore((s) => s.setMaskShape);
  const colorKeyPicking = useAppStore((s) => s.colorKeyPicking);
  const setColorKeyPicking = useAppStore((s) => s.setColorKeyPicking);
  const mask = node.mask ?? defaultMaskParams();
  const shape = mask.shapes[0] ?? defaultMaskParams().shapes[0]!;

  const commitDiscrete = (next: MaskShape) => {
    setMaskShape(node.id, next, null);
  };

  return (
    <>
      <div className="inspector-title">Mask</div>
      <Section title="Mask">
        <div className="inspector-row">
          <Segmented
            aria-label="Mask type"
            items={MASK_TYPES}
            value={shape.type}
            // pressing the current type again starts over from its fresh shape
            onChange={(id) => commitDiscrete(FRESH_MASK_SHAPE[id as MaskShape['type']]())}
          />
        </div>
        {shape.type === 'colorKey' && (
          <div className="inspector-row">
            <Button
              data-testid="colorkey-eyedropper"
              aria-pressed={colorKeyPicking}
              tip="Pick a pixel in the image to set hue/sat/lum (Esc to cancel)"
              onClick={() => setColorKeyPicking(!colorKeyPicking)}
            >
              {colorKeyPicking ? 'Click the image…' : 'Eyedropper'}
            </Button>
          </div>
        )}
        {MASK_FIELDS[shape.type].map(({ key, ...def }) => (
          <SessionParamRow
            key={`${shape.type}.${key}`}
            def={{ ...def, default: maskNumber(FRESH_MASK_SHAPE[shape.type](), key) }}
            value={maskNumber(shape, key)}
            sessionKey={`mask:${node.id}:${key}`}
            commit={(v, coalesceKey) => setMaskShape(node.id, { ...shape, [key]: v }, coalesceKey)}
          />
        ))}
        <div className="inspector-row">
          <Checkbox data-testid="mask-invert" checked={shape.invert} onChange={(invert) => commitDiscrete({ ...shape, invert })}>
            Invert
          </Checkbox>
        </div>
      </Section>
    </>
  );
}

/**
 * Spots (spot removal, task #50) node inspector: spot count + a "clear all"
 * button (one undo entry), plus — round-7 hand-test fix ("spotの値調整って
 * できないんだっけ？maskの滑らかさとかradiusとか？spotごとに必要な気も") — the
 * SELECTED spot's own editable params (radius, feather) once one exists.
 * Move/resize-by-drag/delete-one still live entirely in the on-canvas
 * SpotOverlay while spot mode is active; this section adds the same two
 * fields as number rows (SessionParamRow: one undo entry per drag).
 *
 * Radius is stored in ANCHOR space (anchorSpace.ts, same convention as
 * masks) but displayed/edited in OUTPUT space, exactly like SpotOverlay's own
 * canvas slider (spotAnchorToOutput / outputRadiusToAnchor) — same
 * conversion path, so a value typed here and the same value dragged on the
 * canvas slider always land on the identical anchor radius. With perspective
 * the spot is no circle on the canvas; the number is then the size it has on
 * the photo, as it measures at the image centre (anchorSpace.ts), so equal
 * numbers heal equal areas of the photo wherever the spots sit. Feather has no
 * spatial meaning, so it round-trips untouched.
 */
function SpotsInspector({ node }: { node: GraphNode }) {
  const setSpots = useAppStore((s) => s.setSpots);
  const updateSpot = useAppStore((s) => s.updateSpot);
  const selectedSpotIndex = useAppStore((s) => s.selectedSpotIndex);
  const image = useAppStore((s) => s.image);
  const graph = useAppStore((s) => s.graph);
  const spots = node.spots?.spots ?? [];
  const count = spots.length;

  const inputGeometry = graph.nodes.find((n) => n.kind === 'input')?.geometry ?? defaultGeometryParams();
  const anchorDims = image
    ? orientedDims(image.width, image.height, inputGeometry.orientation ?? defaultGeometryOrientation())
    : null;

  // selectedSpotIndex can go stale (undo/redo past a point where this spot no
  // longer exists) — same bounds guard SpotOverlay itself uses.
  const selected = selectedSpotIndex !== null ? spots[selectedSpotIndex] : undefined;
  const showFields = !!selected && !!anchorDims;

  const commit = (patch: { radius: number } | { feather: number }, coalesceKey: string | null) =>
    updateSpot(node.id, selectedSpotIndex!, patch, coalesceKey);

  const outputRadius =
    selected && anchorDims ? anchorRadiusToOutput(selected.radius, inputGeometry, anchorDims.width, anchorDims.height) : 0;
  const commitRadius = (outRadius: number, coalesceKey: string | null) => {
    if (!anchorDims) return;
    commit({ radius: outputRadiusToAnchor(outRadius, inputGeometry, anchorDims.width, anchorDims.height) }, coalesceKey);
  };

  return (
    <>
      <div className="inspector-title">Spot Removal</div>
      <Section title="Spots">
        <div className="inspector-note" data-testid="spots-count">
          {count} spot{count === 1 ? '' : 's'} ({SPOTS_CAP} max)
        </div>
        {showFields && (
          <>
            <div className="inspector-note" data-testid="spots-selected-index">
              Spot {selectedSpotIndex! + 1} of {count}
            </div>
            <SessionParamRow
              key={`radius-${selectedSpotIndex}`}
              title="Double-click the canvas rim handle for the same control"
              testId="spot-inspector-radius"
              def={{ label: 'Radius', min: 0.002, max: 0.15, step: 0.001 }}
              value={outputRadius}
              sessionKey={`spot-radius:${node.id}:${selectedSpotIndex}`}
              commit={commitRadius}
            />
            <SessionParamRow
              key={`feather-${selectedSpotIndex}`}
              testId="spot-inspector-feather"
              def={{ label: 'Feather', min: 0, max: 1, step: 0.01, default: DEFAULT_SPOT_FEATHER }}
              value={selected!.feather}
              sessionKey={`spot-feather:${node.id}:${selectedSpotIndex}`}
              commit={(feather, coalesceKey) => commit({ feather }, coalesceKey)}
            />
          </>
        )}
        <div className="inspector-row">
          <Button data-testid="spots-clear-all" disabled={count === 0} onClick={() => setSpots(node.id, [], null)}>
            Clear all
          </Button>
        </div>
      </Section>
      <RepairSheetSection spotCount={count} />
    </>
  );
}

/**
 * ゴミ取りセット (repair sheet) controls, sitting under the Spot Removal
 * inspector (parent spec §5: "UI near the spot tool"). Save the open photo's
 * current spots as a sensor-anchored sheet, then apply/delete existing sheets.
 * Apply stamps onto the whole filmstrip selection (primary + secondaries); the
 * store action reports per-target skips/refusals via the project notice.
 */
function RepairSheetSection({ spotCount }: { spotCount: number }) {
  const repairSheets = useAppStore((s) => s.repairSheets);
  const saveRepairSheet = useAppStore((s) => s.saveRepairSheet);
  const applyRepairSheet = useAppStore((s) => s.applyRepairSheet);
  const deleteRepairSheet = useAppStore((s) => s.deleteRepairSheet);
  const image = useAppStore((s) => s.image);
  const [name, setName] = useState('');
  // A sheet needs a RAW frame carrying a readout window + at least one spot.
  const canSave = spotCount > 0 && !!image?.readoutOrigin && name.trim().length > 0;

  return (
    <Section title="ゴミ取りセット">
      <div className="inspector-row">
        <TextField
          aria-label="セット名"
          data-testid="repair-sheet-name"
          placeholder="セット名"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
        />
        <Button
          data-testid="repair-sheet-save"
          disabled={!canSave}
          onClick={() => {
            void saveRepairSheet(name).then(() => setName(''));
          }}
        >
          保存
        </Button>
      </div>
      {!image?.readoutOrigin && <div className="inspector-note">読み出し枠を持つ RAW 写真でのみ保存できます</div>}
      {repairSheets.map((sheet) => (
        <div key={sheet.slug} className="inspector-row" data-testid="repair-sheet-row" data-slug={sheet.slug}>
          <span className="inspector-file inspector-file--grow" title={sheet.name}>
            {sheet.name}
          </span>
          <Button data-testid="repair-sheet-apply" onClick={() => void applyRepairSheet(sheet.slug)}>
            適用
          </Button>
          <Button variant="danger" data-testid="repair-sheet-delete" onClick={() => void deleteRepairSheet(sheet.slug)}>
            削除
          </Button>
        </div>
      ))}
    </Section>
  );
}

const EXPORT_METADATA = ['all', 'minimal', 'none'].map((id) => ({ id, label: capitalized(id) }));

/** One export override: the checkbox that pins it, and its control while it is pinned. */
function OverrideRow({
  name,
  label,
  enabled,
  onToggle,
  children,
}: {
  /** In the checkbox's test id: `export-override-<name>-enabled`. */
  name: string;
  label: string;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="export-override-row">
      <Checkbox data-testid={`export-override-${name}-enabled`} checked={enabled} onChange={onToggle}>
        {label}
      </Checkbox>
      {children}
    </div>
  );
}

/**
 * Export overrides section (per-output export settings design note): each
 * control is "inherit" (checkbox off — the field is simply ABSENT from
 * node.export) or a concrete value (checkbox on). Checking a box seeds the
 * value from the export dialog's OWN current defaults (settings.export) so
 * the starting point is "same as the dialog, now pinned to this output" —
 * the user only has to change what should actually differ. maxDim's blank
 * field means "full resolution", the same convention ExportDialog's own
 * "Long edge" input uses (an explicit override CAN still be `null` — see
 * ExportOverrides's doc comment).
 */
function ExportOverridesSection({ node }: { node: GraphNode }) {
  const setExportOverrides = useAppStore((s) => s.setExportOverrides);
  const dialogDefaults = useAppStore((s) => s.settings.export);
  const sessionRef = useRef<Record<string, number | null>>({});
  const overrides = node.export ?? {};

  const commit = (next: ExportOverrides, key: string | null) => {
    if (key === null) {
      setExportOverrides(node.id, next, null);
      return;
    }
    sessionRef.current[key] ??= Date.now();
    setExportOverrides(node.id, next, `export-override:${node.id}:${key}:${sessionRef.current[key]}`);
  };

  const toggle = <K extends keyof ExportOverrides>(key: K, enabled: boolean, seed: ExportOverrides[K]) => {
    const next: ExportOverrides = { ...overrides };
    if (enabled) next[key] = seed;
    else delete next[key];
    commit(next, null);
  };

  /** A choice; pressing the current one is not an edit. */
  const pick = <K extends 'metadata' | 'colorSpace' | 'sharpen'>(key: K, value: ExportOverrides[K]) => {
    if (value !== overrides[key]) commit({ ...overrides, [key]: value }, null);
  };

  return (
    <Section title="Export Overrides">
      <OverrideRow
        name="quality"
        label="Quality"
        enabled={'quality' in overrides}
        onToggle={(on) => toggle('quality', on, dialogDefaults.quality)}
      >
        {overrides.quality !== undefined && (
          <ParamField
            data-testid="export-override-quality"
            def={{ label: 'Quality', min: 1, max: 100, step: 1, default: dialogDefaults.quality }}
            value={overrides.quality}
            onChange={(v) => commit({ ...overrides, quality: Math.round(v) }, 'quality')}
          />
        )}
      </OverrideRow>
      <OverrideRow
        name="maxdim"
        label="Long Edge"
        enabled={'maxDim' in overrides}
        onToggle={(on) => toggle('maxDim', on, dialogDefaults.maxDim)}
      >
        {'maxDim' in overrides && (
          <TextField
            numeric
            aria-label="Long Edge"
            placeholder="Full"
            data-testid="export-override-maxdim"
            value={overrides.maxDim ?? ''}
            onChange={(ev) => {
              const raw = ev.target.value.trim();
              if (raw === '') {
                commit({ ...overrides, maxDim: null }, 'maxdim');
                return;
              }
              const v = Number(raw);
              if (Number.isFinite(v) && v > 0) commit({ ...overrides, maxDim: Math.round(v) }, 'maxdim');
            }}
          />
        )}
      </OverrideRow>
      <OverrideRow
        name="metadata"
        label="Metadata"
        enabled={'metadata' in overrides}
        onToggle={(on) => toggle('metadata', on, dialogDefaults.metadata)}
      >
        {overrides.metadata !== undefined && (
          <Segmented
            aria-label="Metadata"
            data-testid="export-override-metadata"
            items={EXPORT_METADATA}
            value={overrides.metadata}
            onChange={(id) => pick('metadata', id as ExportOverrides['metadata'])}
          />
        )}
      </OverrideRow>
      <OverrideRow
        name="colorspace"
        label="Color Space"
        enabled={'colorSpace' in overrides}
        onToggle={(on) => toggle('colorSpace', on, dialogDefaults.colorSpace)}
      >
        {overrides.colorSpace !== undefined && (
          // a Select, like Sharpen: the names do not fit side by side in the value column
          <Select
            aria-label="Color Space"
            data-testid="export-override-colorspace"
            value={overrides.colorSpace}
            onChange={(ev) => pick('colorSpace', ev.target.value as ExportOverrides['colorSpace'])}
          >
            {EXPORT_COLOR_SPACES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </Select>
        )}
      </OverrideRow>
      <OverrideRow
        name="sharpen"
        label="Sharpen"
        enabled={'sharpen' in overrides}
        onToggle={(on) => toggle('sharpen', on, dialogDefaults.sharpen ?? 'none')}
      >
        {overrides.sharpen !== undefined && (
          // a Select: four words side by side do not fit the value column at the default panel width
          <Select
            aria-label="Sharpen"
            data-testid="export-override-sharpen"
            value={overrides.sharpen}
            onChange={(ev) => pick('sharpen', ev.target.value as ExportOverrides['sharpen'])}
          >
            {EXPORT_SHARPEN_VALUES.map((v) => (
              <option key={v} value={v}>
                {capitalized(v)}
              </option>
            ))}
          </Select>
        )}
      </OverrideRow>
    </Section>
  );
}

/** Output node inspector: editable display name (spec §6, default 'main') + per-output export overrides. */
function OutputInspector({ node }: { node: GraphNode }) {
  const renameOutput = useAppStore((s) => s.renameOutput);
  const sessionRef = useRef<number | null>(null);
  return (
    <>
      <div className="inspector-title" title="sRGB-encoded display">Output</div>
      <Section title="Output">
        <Row label="Name">
          <TextField
            aria-label="Name"
            data-testid="output-name"
            value={outputName(node)}
            onChange={(ev) => {
              sessionRef.current ??= Date.now();
              renameOutput(node.id, ev.target.value, `output-name:${node.id}:${sessionRef.current}`);
            }}
            onBlur={() => {
              sessionRef.current = null;
            }}
          />
        </Row>
      </Section>
      <ExportOverridesSection node={node} />
    </>
  );
}

/**
 * Image node (composite/mask-by-another-file feature): path + a "Choose…"
 * button (main-process open dialog, images filter — reuses openImageDialog,
 * the same channel the main "Open…" toolbar action uses, but with
 * `scope: 'imageNode'` so PNG is additionally offered — round-9 fix pack
 * item 4, "maskはpngも許容でいい気がする"; the decode path already handles
 * PNG natively via createImageBitmap, see decodeWorker.ts's prepareJpeg) +
 * the filename, plus a graphBroken-style notice (not a hard error) when the
 * referenced file failed to decode. v1 only ever WRITES an absolute path
 * here; a relative one is merely ACCEPTED on parse (see imageNode.ts's
 * resolveImagePath).
 */
function ImageInspector({ node }: { node: GraphNode }) {
  const setImagePath = useAppStore((s) => s.setImagePath);
  const missing = useAppStore((s) => s.imageNodeMissing[node.id] === true);
  const path = node.image?.path ?? '';
  const choose = async () => {
    const result = await window.silverbox.openImageDialog('imageNode');
    if (result.canceled) return;
    setImagePath(node.id, result.path, null);
  };
  return (
    <>
      <div className="inspector-title" title="Another file, to composite with or to mask by">Image</div>
      <Section title="Referenced File">
        <Row label="File">
          <span className="inspector-file" title={path || 'No file chosen'} data-testid="image-node-filename">
            {path ? imageBaseName(path) : 'No file chosen'}
          </span>
        </Row>
        <div className="inspector-row">
          <Button data-testid="image-node-choose" onClick={() => void choose()}>
            Choose…
          </Button>
        </div>
        {missing && (
          <div className="inspector-notice" data-testid="image-node-missing-notice">
            File not found — rendering solid gray until it's fixed or replaced.
          </div>
        )}
      </Section>
    </>
  );
}

/**
 * External-tool hook node (denoise v1, task #41): a `{in}`/`{out}` command
 * template + the encoded/linear color-boundary toggle, plus the SECURITY
 * confirm button (a doc's external node never auto-runs — see
 * externalNodeRunner.ts) and a badge for the round trip's own status
 * (pending confirm / failed — pass-through either way, never a hard error).
 * An empty command is identity (bit-exact pass-through), same invariant
 * every other node kind's default params uphold.
 */
function ExternalInspector({ node }: { node: GraphNode }) {
  const setExternalCommand = useAppStore((s) => s.setExternalCommand);
  const setExternalEncoded = useAppStore((s) => s.setExternalEncoded);
  const needsConfirm = useAppStore((s) => s.externalNodeNeedsConfirm[node.id]);
  const error = useAppStore((s) => s.externalNodeErrors[node.id]);
  const running = useAppStore((s) => s.externalNodeRunning[node.id]);
  const confirmExternalNode = useAppStore((s) => s.confirmExternalNode);
  const params = node.external ?? defaultExternalParams();
  const sessionRef = useRef<number | null>(null);
  return (
    <>
      <div className="inspector-title" title="Runs a command over this node's input">External</div>
      <Section title="Command">
        <div className="inspector-row">
          <TextField
            aria-label="Command"
            data-testid="external-node-command"
            placeholder="gmic {in} -denoise_patchpca 5 -cut 0,255 -o {out},uint8"
            value={params.command}
            onChange={(ev) => {
              sessionRef.current ??= Date.now();
              setExternalCommand(node.id, ev.target.value, `external-command:${node.id}:${sessionRef.current}`);
            }}
            onBlur={() => {
              sessionRef.current = null;
            }}
          />
        </div>
        <div className="inspector-hint">
          {'{in}'} and {'{out}'} become temp file paths. No shell: double-quote a token to keep its spaces. The tool must
          write 8-bit output clamped to 0–255 (gmic: -cut 0,255 before the {'{out}'},uint8 suffix).
        </div>
        <div
          className="inspector-row"
          title={
            params.encoded
              ? 'sRGB-encoded TIFF round trip (what most external denoisers expect)'
              : 'Linear Rec.2020 TIFF round trip (for a color-space-aware tool; highlights above 1.0 clip at this boundary)'
          }
        >
          <Checkbox
            data-testid="external-node-encoded"
            checked={params.encoded}
            onChange={(on) => setExternalEncoded(node.id, on)}
          >
            Encoded (sRGB)
          </Checkbox>
        </div>
      </Section>
      {needsConfirm && (
        <Section title="Confirm">
          <div className="inspector-notice" data-testid="external-node-confirm-notice">
            A fresh sidecar never auto-runs an external command.
          </div>
          {/* the whole command, wrapped: the button must never hide part of what it runs */}
          <code className="inspector-command">{needsConfirm}</code>
          <div className="inspector-row">
            <Button
              aria-label={`Run external tool: ${needsConfirm}`}
              data-testid="external-node-confirm"
              onClick={() => confirmExternalNode(node.id)}
            >
              Run external tool
            </Button>
          </div>
        </Section>
      )}
      {running && (
        // Round trip is non-realtime (seconds to minutes) — this notice is
        // the Inspector's own visible sign of activity, so a user watching
        // this panel (rather than the node editor's ⟳ badge) still sees
        // something is happening instead of a silent, seemingly-frozen wait.
        <div className="inspector-notice" data-testid="external-node-running-notice">
          Running external tool…
        </div>
      )}
      {error && (
        // Copyable (round-2 hand-test feedback: the user had to screenshot
        // this instead of selecting the text) — .inspector-notice-text opts
        // back into text selection against the app's global user-select:none
        // (see styles.css), and the Copy button is a one-click alternative
        // for the whole string (title={error} above already shows it in a
        // native tooltip, but that isn't selectable either).
        <div className="inspector-notice inspector-notice--row" data-testid="external-node-error-notice" title={error}>
          <span className="inspector-notice-text">Failed — rendering pass-through until it succeeds: {error}</span>
          <Button
            data-testid="external-node-error-copy"
            tip="Copy the full error text to the clipboard"
            onClick={() => {
              void navigator.clipboard.writeText(error);
            }}
          >
            Copy
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * In-engine ML denoise (denoise v2, stage 1): a single strength slider (0 =
 * identity, bit-exact pass-through) plus the one-time model-download consent
 * button — see docs/brief-bank/denoise-v2.md's SECURITY section and
 * denoiseNodeRunner.ts's doc comment for why this is a DIFFERENT kind of
 * gate than the external-tool node's per-command confirm: consent is
 * persisted (Settings.denoiseModelConsent), granted once per install, and
 * gates a NETWORK DOWNLOAD, not "running this node" — a denoise node whose
 * model is already downloaded needs no button at all, ever.
 */
function DenoiseInspector({ node }: { node: GraphNode }) {
  const setDenoiseStrength = useAppStore((s) => s.setDenoiseStrength);
  const needsConsent = useAppStore((s) => s.denoiseNodeNeedsConsent[node.id]);
  const error = useAppStore((s) => s.denoiseNodeErrors[node.id]);
  const running = useAppStore((s) => s.denoiseNodeRunning[node.id]);
  const consentDenoiseModel = useAppStore((s) => s.consentDenoiseModel);
  const params = node.denoise ?? defaultDenoiseParams();
  return (
    <>
      <div className="inspector-title" title="In-engine ML noise reduction (NAFNet)">Denoise</div>
      <Section title="Strength">
        <SessionParamRow
          title="How much of the denoised result to blend in (0 = off). A run takes seconds"
          testId="denoise-node-strength"
          def={{ label: 'Strength', min: 0, max: 100, step: 1, default: 0 }}
          value={params.strength}
          sessionKey={`denoise-strength:${node.id}`}
          commit={(v, key) => setDenoiseStrength(node.id, v, key)}
        />
      </Section>
      {needsConsent && (
        <Section title="Model Download">
          <div className="inspector-notice" data-testid="denoise-node-consent-notice">
            This node needs the NAFNet denoise model (~{denoiseModelSizeLabel()}), downloaded once and reused by every
            doc — never fetched without this explicit click.
          </div>
          <div className="inspector-row">
            <Button data-testid="denoise-node-consent" onClick={() => void consentDenoiseModel(node.id)}>
              Download denoise model (~{denoiseModelSizeLabel()})?
            </Button>
          </div>
        </Section>
      )}
      {running && (
        <div className="inspector-notice" data-testid="denoise-node-running-notice">
          Running denoise…
        </div>
      )}
      {error && (
        <div className="inspector-notice inspector-notice--row" data-testid="denoise-node-error-notice" title={error}>
          <span className="inspector-notice-text">Failed — rendering pass-through until it succeeds: {error}</span>
          <Button
            data-testid="denoise-node-error-copy"
            tip="Copy the full error text to the clipboard"
            onClick={() => {
              void navigator.clipboard.writeText(error);
            }}
          >
            Copy
          </Button>
        </div>
      )}
    </>
  );
}

const LUT_INPUT_SPACES = [
  { id: 'srgb', label: 'sRGB' },
  { id: 'rec709', label: 'Rec.709' },
];

/**
 * LUT import node (docs/brief-bank/lut-import-node.md): filename + a
 * "選択…" button (native .cube picker) + input-space selector + amount
 * slider, plus a relink notice when the referenced file failed to load —
 * reuses the Image node's file-reference + relink UI pattern (ImageInspector
 * above). Japanese display text (this feature's UI convention), English
 * code.
 */
function LutInspector({ node }: { node: GraphNode }) {
  const setLutPath = useAppStore((s) => s.setLutPath);
  const setLutInputSpace = useAppStore((s) => s.setLutInputSpace);
  const setLutAmount = useAppStore((s) => s.setLutAmount);
  const missing = useAppStore((s) => s.lutNodeMissing[node.id] === true);
  const lut = node.lut ?? defaultLutParams();
  const choose = async () => {
    const result = await window.silverbox.openLutDialog();
    if (result.canceled) return;
    setLutPath(node.id, result.path, null);
  };
  return (
    <>
      <div className="inspector-title" title="所有する .cube フィルムシミュレーション／クリエイティブ LUT を適用">LUT</div>
      <Section title="参照ファイル">
        <Row label="ファイル">
          <span className="inspector-file" title={lut.path || '未選択'} data-testid="lut-node-filename">
            {lut.path ? imageBaseName(lut.path) : '未選択'}
          </span>
        </Row>
        <div className="inspector-row">
          <Button data-testid="lut-node-choose" onClick={() => void choose()}>
            選択…
          </Button>
        </div>
        {missing && (
          <div className="inspector-notice" data-testid="lut-node-missing-notice">
            ファイルが見つかりません — 修復・再選択するまで元の色のまま（無効化）で表示します。
          </div>
        )}
      </Section>
      <Section title="入力色空間">
        <Row label="Input Space">
          <Segmented
            aria-label="Input Space"
            data-testid="lut-node-input-space"
            items={LUT_INPUT_SPACES}
            value={lut.inputSpace}
            // pressing the current one is not an edit
            onChange={(id) => id !== lut.inputSpace && setLutInputSpace(node.id, id === 'rec709' ? 'rec709' : 'srgb')}
          />
        </Row>
      </Section>
      <Section title="適用量">
        <SessionParamRow
          title="ダブルクリックでリセット"
          testId="lut-node-amount"
          def={{ label: 'Amount', min: 0, max: 1, step: 0.01, default: 1 }}
          value={lut.amount}
          sessionKey={`lut-amount:${node.id}`}
          commit={(v, key) => setLutAmount(node.id, v, key)}
        />
      </Section>
    </>
  );
}

/**
 * Local-adaptive tone node (docs/research/local-adaptive-tone.md, STAGE 1d —
 * global-reference + small-radius base/detail split, see localToneNode.ts's
 * module doc comment): EXPERIMENTAL, opt-in shadows/highlights. Minimal
 * panel per the brief — four rows, same SessionParamRow pattern
 * as DenoiseInspector above. `clarity` is reserved for a later stage
 * (band-limited micro-contrast on the now-explicit detail channel) and
 * intentionally has NO control here — it is carried through the sidecar but
 * inert (no shader reads it) in stage 1, so a slider for it would just be
 * misleading.
 */
function LocalToneInspector({ node }: { node: GraphNode }) {
  const setLocalToneParams = useAppStore((s) => s.setLocalToneParams);
  const p = node.localtone ?? defaultLocalToneParams();
  const row = (key: 'shadows' | 'highlights' | 'sigmaR' | 'amount', def: ParamDef, title?: string) => (
    <SessionParamRow
      title={title}
      testId={`localtone-node-${key}`}
      def={def}
      value={p[key]}
      sessionKey={`localtone-${key}:${node.id}`}
      commit={(v, coalesceKey) => setLocalToneParams(node.id, { [key]: v }, coalesceKey)}
    />
  );
  return (
    <>
      <div className="inspector-title" title="Scene-relative shadows and highlights: locality-aware, halo-resistant">
        Local Tone (experimental)
      </div>
      <Section title="Shadows / Highlights">
        {row('shadows', { label: 'Shadows', min: 0, max: 100, step: 1, default: 0 }, 'Lifts pixels that are dark for their surroundings, relative to the whole scene (0 = off)')}
        {row('highlights', { label: 'Highlights', min: -100, max: 0, step: 1, default: 0 }, 'Darkens pixels that are bright for their surroundings, relative to the whole scene (0 = off)')}
      </Section>
      <Section title="Advanced">
        {row('sigmaR', { label: 'Local Radius', unit: 'px', min: 1, max: 8, step: 0.1, default: LOCALTONE_SIGMA_R_DEFAULT })}
        {row('amount', { label: 'Amount', min: 0, max: 1, step: 0.01, default: 1 }, '0 = this node changes nothing')}
      </Section>
    </>
  );
}

const BLEND_MODE_LABELS: Record<BlendMode, string> = {
  normal: 'Normal',
  multiply: 'Multiply',
  screen: 'Screen',
  overlay: 'Overlay',
  'soft-light': 'Soft Light',
  'hard-light': 'Hard Light',
  darken: 'Darken',
  lighten: 'Lighten',
  color: 'Color',
  luminosity: 'Luminosity',
};

/** Blend node inspector: one Row per setting. */
function BlendInspector({ node }: { node: GraphNode }) {
  const setBlendMode = useAppStore((s) => s.setBlendMode);
  const mode = nodeBlendMode(node) ?? 'normal';
  return (
    <>
      <div className="inspector-title">Blend</div>
      <Row label="Mode" changed={mode !== 'normal'}>
        <Select
          aria-label="Blend mode"
          data-testid="blend-mode"
          title="How b is laid over a (Mix then fades between a and the result)"
          value={mode}
          onChange={(ev) => isBlendMode(ev.target.value) && setBlendMode(node.id, ev.target.value)}
        >
          {BLEND_MODES.map((m) => (
            <option key={m} value={m}>
              {BLEND_MODE_LABELS[m]}
            </option>
          ))}
          {/* a mode from a newer version: kept in the file, rendered as normal */}
          {!isBlendMode(mode) && (
            <option value={mode} disabled>
              {mode} (unknown, shown as Normal)
            </option>
          )}
        </Select>
      </Row>
      {BLEND_PARAM_DEFS.map((p) => (
        <NodeParamRow key={p.key} nodeId={node.id} def={p} value={node.params?.[p.key] ?? p.default} />
      ))}
    </>
  );
}

function NodeContent({ node }: { node: GraphNode | undefined }) {
  const wbModel = useAppStore((s) => s.wbModel);
  if (!node) {
    return <div className="inspector-placeholder">Select a node to edit it.</div>;
  }
  if (node.kind === DEVELOP_KIND) {
    return <DevelopInspector node={node} />;
  }
  if (node.kind === CUSTOM_KIND) {
    return <CustomShaderInspector node={node} />;
  }
  if (node.kind === BLEND_KIND) {
    return <BlendInspector node={node} />;
  }
  if (node.kind === MASK_KIND) {
    return <MaskInspector node={node} />;
  }
  if (node.kind === SPOTS_KIND) {
    return <SpotsInspector node={node} />;
  }
  if (node.kind === IMAGE_KIND) {
    return <ImageInspector node={node} />;
  }
  if (node.kind === EXTERNAL_KIND) {
    return <ExternalInspector node={node} />;
  }
  if (node.kind === DENOISE_KIND) {
    return <DenoiseInspector node={node} />;
  }
  if (node.kind === LUT_KIND) {
    return <LutInspector node={node} />;
  }
  if (node.kind === LOCALTONE_KIND) {
    return <LocalToneInspector node={node} />;
  }
  if (node.kind === 'input') {
    return (
      <>
        <div className="inspector-title">Input</div>
        <LensSection node={node} />
      </>
    );
  }
  if (node.kind === 'output') {
    return <OutputInspector node={node} />;
  }
  if (node.kind === REROUTE_KIND) {
    return (
      <>
        <div className="inspector-title">Reroute</div>
        <div className="inspector-placeholder">Passes its input on unchanged.</div>
      </>
    );
  }
  if (!isOpKind(node.kind)) {
    return <div className="inspector-placeholder">Output: sRGB-encoded display.</div>;
  }
  const def = OPS[node.kind];
  // the WB atomic resets to the image's as-shot values, not a fixed default
  const dynamicDefault = (key: string): number | undefined => {
    if (node.kind !== 'whitebalance') return undefined;
    return key === 'temp' ? wbModel.asShot.temp : wbModel.asShot.tint;
  };
  return (
    <>
      <div className="inspector-title">{def.label}</div>
      {node.kind === 'tonecurve' && <CurvePreview node={node} />}
      {def.params.map((p) => (
        <NodeParamRow
          key={p.key}
          nodeId={node.id}
          def={p}
          value={node.params?.[p.key] ?? dynamicDefault(p.key) ?? p.default}
          defaultValue={dynamicDefault(p.key)}
        />
      ))}
    </>
  );
}

/** Histogram + parameter editor for the node selected in the graph. */
export function InspectorPanel() {
  const graph = useAppStore((s) => s.graph);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const node = graph.nodes.find((n) => n.id === selectedNodeId);
  return (
    <div className="inspector">
      <NodeContent node={node} />
      {/* about the whole session, not the selected node: below it, whatever it is */}
      <HistoryPanel />
    </div>
  );
}
