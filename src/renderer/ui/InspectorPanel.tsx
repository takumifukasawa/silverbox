import { useEffect, useRef, useState } from 'react';
import { HistoryPanel } from './HistoryPanel';
import { useAppStore } from '../store/appStore';
import { isDevelopFamily, isKnownFamilyId, type PresetFamilyId } from '../engine/graph/presetFamilies';
import { parsePresetFile } from '../engine/graph/presetDoc';
import { BASE_TONE_IDS, sanitizeBaseTone, type BaseToneId } from '../engine/color/baseTone';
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
import { BLEND_MODES, isBlendMode } from '../engine/graph/blendModes';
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
  type ProfileParams,
} from '../engine/graph/developNode';
import { ColorWheel } from './ColorWheel';
import { createDefaultCustomShaderParams } from '../engine/graph/customShaderNode';
import { ShaderEditor } from './ShaderEditor';
import { ToneCurveEditor } from './ToneCurveEditor';
import { useText, type Texts } from '../i18n';
import { optionLabel } from './labels';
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

/**
 * A Develop slider: `key` is the dotted path into DevelopParams, which is also what a commit writes
 * and what the row's name is looked up by (`developRows` in i18n/inspector.ts).
 */
type DevelopRowDef = Omit<OpParamDef, 'label'> & { key: keyof Texts<'inspector'>['developRows']; testId?: string };

const develop = (key: DevelopRowDef['key'], min: number, max: number, step: number, def: number, testId?: string): DevelopRowDef => ({
  key,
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
  const names = useText('inspector').developRows;
  return defs.map((def) => (
    <NodeParamRow
      key={def.key}
      nodeId={nodeId}
      def={{ ...def, label: names[def.key] }}
      value={developValue(params, def.key) ?? def.default}
      testId={def.testId}
    />
  ));
}

const BASIC_DEFS = [
  develop('basic.ev', -5, 5, 0.01, 0),
  develop('basic.contrast', -100, 100, 1, 0),
  develop('basic.highlights', -100, 100, 1, 0),
  develop('basic.shadows', -100, 100, 1, 0),
  develop('basic.whites', -100, 100, 1, 0),
  develop('basic.blacks', -100, 100, 1, 0),
  develop('basic.saturation', -100, 100, 1, 0),
  develop('basic.vibrance', -100, 100, 1, 0),
];

const REGION_DEFS = [
  develop('toneCurve.parametric.highlights', -100, 100, 1, 0, 'curve-region-highlights'),
  develop('toneCurve.parametric.lights', -100, 100, 1, 0, 'curve-region-lights'),
  develop('toneCurve.parametric.darks', -100, 100, 1, 0, 'curve-region-darks'),
  develop('toneCurve.parametric.shadows', -100, 100, 1, 0, 'curve-region-shadows'),
];

/**
 * Where the regions meet. A row keeps its whole range, so its bar does not move when a neighbour
 * does; a value past a neighbour is committed as the nearest one allowed.
 */
function SplitRows({ nodeId, parametric }: { nodeId: string; parametric: ParametricCurveParams }) {
  const updateNodeParam = useAppStore((s) => s.updateNodeParam);
  const names = useText('inspector').developRows;
  const defaults = defaultParametricCurve();
  return PARAMETRIC_SPLITS.map((split) => {
    const [min, max] = PARAMETRIC_SPLIT_RANGE[split];
    return (
      <ParamRow
        key={split}
        def={{ label: names[`toneCurve.parametric.${split}`], min, max, step: 1, default: defaults[split] }}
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

const PROFILE_DEFS = [develop('profile.amount', 0, 100, 1, 0)];

const GRADING_DEFS = [
  develop('grading.blending', 0, 100, 1, 50),
  develop('grading.balance', -100, 100, 1, 0),
];

const SHARPEN_DEFS = [
  develop('detail.sharpen.amount', 0, 150, 1, 0),
  develop('detail.sharpen.radius', 0.5, 3, 0.1, 1),
  develop('detail.sharpen.masking', 0, 100, 1, 0),
];

const NOISE_DEFS = [
  develop('detail.noiseLuminance.amount', 0, 100, 1, 0),
  develop('detail.noiseLuminance.detail', 0, 100, 1, 50, 'detail-noise-luminance-detail'),
  develop('detail.noiseLuminance.contrast', 0, 100, 1, 0, 'detail-noise-luminance-contrast'),
  develop('detail.noiseColor.amount', 0, 100, 1, 0),
  develop('detail.noiseColor.detail', 0, 100, 1, 50, 'detail-noise-color-detail'),
  develop('detail.noiseColor.smoothness', 0, 100, 1, 50, 'detail-noise-color-smoothness'),
];

const EFFECTS_DEFS = [
  develop('effects.dehaze', -100, 100, 1, 0),
  develop('effects.clarity', -100, 100, 1, 0),
  develop('effects.texture', -100, 100, 1, 0),
  develop('effects.grain', 0, 100, 1, 0),
  develop('effects.grainSize', 1, 3, 0.1, 1.5),
  develop('effects.grainRoughness', 0, 100, 1, 50),
  develop('effects.vignette', -100, 100, 1, 0),
  develop('effects.vignetteMidpoint', 0, 1, 0.01, 0.5),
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
  const t = useText('inspector');
  const [channel, setChannel] = useState<'h' | 's' | 'l'>('h');
  const channels = [
    { id: 'h', label: t.hue, 'data-testid': 'hsl-tab-h' },
    { id: 's', label: t.saturation, 'data-testid': 'hsl-tab-s' },
    { id: 'l', label: t.luminance, 'data-testid': 'hsl-tab-l' },
  ];
  return (
    <>
      <div className="inspector-row">
        <Segmented
          aria-label={t.hslChannel}
          items={channels}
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
            label: optionLabel(band),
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
  const t = useText('inspector');
  const setDevelopBwEnabled = useAppStore((s) => s.setDevelopBwEnabled);
  const bw = params.bw;
  return (
    <>
      <div className="inspector-row">
        <Checkbox data-testid="bw-enable" checked={bw.enabled} onChange={(on) => setDevelopBwEnabled(node.id, on)}>
          {t.bwEnable}
        </Checkbox>
      </div>
      {bw.enabled &&
        HSL_BANDS.map((band, i) => (
          <NodeParamRow
            key={band}
            nodeId={node.id}
            def={{
              key: `bw.mix.${i}`,
              label: optionLabel(band),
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
  const t = useText('inspector');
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
      <Row label={t.baseTone}>
        <span className="base-tone-menu">
          <Button
            className="base-tone-button"
            data-testid="base-tone-select"
            data-value={value}
            aria-haspopup="listbox"
            aria-expanded={open}
            tip={t.baseToneTip}
            onClick={() => {
              if (open) close();
              else {
                setActive(value);
                setOpen(true);
              }
            }}
            onKeyDown={onKeyDown}
          >
            {t.baseTones[value]}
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
                    {t.baseTones[id]}
                  </div>
                ))}
              </div>
            </>
          )}
        </span>
      </Row>
      {doubleTone && (
        <div className="inspector-hint inspector-hint--warning" data-testid="base-tone-dcp-hint">
          {t.baseToneWithDcp}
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
  const t = useText('inspector');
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
      <Row label={t.profileSource}>
        <Select
          aria-label={t.profileSourceName}
          data-testid="profile-source-select"
          value={source}
          onChange={(ev) => {
            const v = ev.target.value;
            setDevelopProfileSource(nodeId, v === 'dcp' ? 'dcp' : v === 'acrlook' ? 'acrlook' : 'builtin');
          }}
        >
          <option value="builtin">{t.profileBuiltin}</option>
          <option value="dcp">{t.profileDcp}</option>
          {/* Hidden for new choices (decision 0003, flag in
              profileSourceOptions.ts) and whenever the local files aren't
              present — never a dead option; if the CURRENT doc already
              names 'acrlook' (e.g. an older sidecar) it's kept selectable
              so the user isn't silently bounced to a different mode. */}
          {showAcrLookOption(acrLookAvailable, source) && <option value="acrlook">{t.profileAcrLook}</option>}
        </Select>
      </Row>
      {source === 'dcp' && (
        <div className="inspector-row">
          <Button data-testid="dcp-choose-file-button" onClick={() => void chooseFile()}>
            {t.chooseDcp}
          </Button>
          <span className="inspector-file" data-testid="dcp-profile-path" title={profile.dcpPath || undefined}>
            {profile.dcpPath ? profile.dcpPath.split('/').pop() : t.noFile}
          </span>
          {dcpProfileStatus === 'loading' && <span data-testid="dcp-profile-status">{t.loading}</span>}
          {dcpProfileStatus === 'error' && (
            <span className="inspector-error-text" data-testid="dcp-profile-status" title={dcpProfileError ?? undefined}>
              {t.loadFailed(dcpProfileError)}
            </span>
          )}
        </div>
      )}
      {source === 'acrlook' && (
        <div className="inspector-row">
          {acrLookStatus === 'loading' && <span data-testid="acrlook-profile-status">{t.loading}</span>}
          {acrLookStatus === 'error' && (
            <span className="inspector-error-text" data-testid="acrlook-profile-status" title={acrLookError ?? undefined}>
              {t.loadFailed(acrLookError)}
            </span>
          )}
        </div>
      )}
    </>
  );
}

/** The aggregated Develop panel — Basic now; more sections per spec order. */
function DevelopInspector({ node }: { node: GraphNode }) {
  const t = useText('inspector');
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
    { key: 'basic.temp', label: t.developRows['basic.temp'], min: 2000, max: 50000, step: 1, default: 0, scale: 'log', gradient: TEMP_GRADIENT },
    { key: 'basic.tint', label: t.developRows['basic.tint'], min: -150, max: 150, step: 1, default: 0, gradient: TINT_GRADIENT },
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
        {t.forked}
        <Button
          data-testid={`family-revert-${family}`}
          onClick={() => void revertFamilyToLook(node.id, family)}
          tip={t.forkedRevertTip}
        >
          {t.forkedRevert}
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
        <div className="inspector-title">{t.develop}</div>
        <Button
          data-testid="develop-reset-button"
          disabled={imageStatus !== 'ready'}
          tip={t.resetDevelopTip}
          onClick={() => resetDevelopNode(node.id)}
        >
          {t.resetDevelop}
        </Button>
      </div>
      {link && (
        <div className="inspector-title-row linked-look-row" data-testid="linked-look-row">
          <div className="inspector-title" data-testid="linked-look-name">
            {t.linkedLook(link.look)}
          </div>
          <Button
            data-testid="linked-look-reset-all"
            disabled={imageStatus !== 'ready' || offeredFamilies.length === 0}
            tip={t.linkedLookResetTip}
            onClick={() => void resetAllFamiliesToLook(node.id)}
          >
            {t.linkedLookReset}
          </Button>
          <Button
            data-testid="linked-look-unlink"
            disabled={imageStatus !== 'ready'}
            tip={t.linkedLookUnlinkTip}
            onClick={() => void unlinkLook(node.id)}
          >
            {t.linkedLookUnlink}
          </Button>
        </div>
      )}
      <Section title={t.profile}>
        <DcpSourceControls nodeId={node.id} profile={params.profile} />
        <DevelopRows nodeId={node.id} params={params} defs={PROFILE_DEFS} />
      </Section>
      {/* Base tone sits with Profile, above Basic: it is the look you pick
          first and rarely revisit (LR puts its profile picker at the top of
          Basic, too), even though it runs after the Basic sliders
          (docs/decisions/0001). It rides the basic-tone preset family, whose
          fork badge stays on Basic only (one badge per family). */}
      <Section title={t.baseTone}>
        <BaseToneSelect nodeId={node.id} profile={params.profile} />
      </Section>
      <Section title={t.basic} badge={basicBadge}>
        <div className="inspector-row">
          <Button
            data-testid="wb-eyedropper"
            aria-pressed={wbPicking}
            tip={t.wbEyedropperTip}
            onClick={() => setWbPicking(!wbPicking)}
          >
            {wbPicking ? t.eyedropperPicking : t.eyedropper}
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
      <Section title={t.toneCurve} badge={familyBadge('curves')}>
        <ToneCurveEditor nodeId={node.id} params={params} />
        <div className="detail-group-label">{t.curveRegion}</div>
        <DevelopRows nodeId={node.id} params={params} defs={REGION_DEFS} />
        <SplitRows nodeId={node.id} parametric={params.toneCurve.parametric} />
      </Section>
      <Section title={t.hsl} badge={familyBadge('hsl')}>
        <HslSection node={node} params={params} />
      </Section>
      <Section title={t.bw} badge={familyBadge('bw')}>
        <BwSection node={node} params={params} />
      </Section>
      <Section title={t.grading} badge={familyBadge('grading')}>
        <div className="grading-wheels">
          {GRADING_REGIONS.map((region) => (
            <ColorWheel key={region} nodeId={node.id} region={region} wheel={params.grading[region]} />
          ))}
        </div>
        <DevelopRows nodeId={node.id} params={params} defs={GRADING_DEFS} />
      </Section>
      <Section title={t.detail} badge={familyBadge('detail')}>
        <div className="detail-group-label">{t.sharpening}</div>
        <DevelopRows nodeId={node.id} params={params} defs={SHARPEN_DEFS} />
        <div className="detail-group-label">{t.noiseReduction}</div>
        <DevelopRows nodeId={node.id} params={params} defs={NOISE_DEFS} />
        <div className="detail-hint inspector-hint">
          {t.detailHint}
        </div>
      </Section>
      <Section title={t.effects} badge={familyBadge('effects')}>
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
  const t = useText('inspector');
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
      <div className="inspector-title">{t.customShader(node.id)}</div>
      <Section title={t.shaderParams}>
        {shader.params.map((p) => (
          <div key={p.name} className="shader-param-row">
            <ParamRow
              def={shaderParamDef(p)}
              value={p.value}
              onChange={(v) => updateShaderParam(node.id, p.name, v)}
            />
            <IconButton label={t.shaderParamRemove(p.name)} variant="ghost" onClick={() => removeShaderParam(node.id, p.name)}>
              ✕
            </IconButton>
          </div>
        ))}
        <div className="shader-add-param-row">
          <TextField
            aria-label={t.shaderParamName}
            placeholder={t.shaderParamNamePlaceholder}
            value={draft.name}
            data-testid="shader-param-name"
            onChange={(ev) => setDraft({ ...draft, name: ev.target.value })}
          />
          {(['min', 'max', 'default'] as const).map((k) => (
            <TextField
              key={k}
              numeric
              aria-label={t.shaderParamFields[k]}
              title={t.shaderParamFields[k]}
              value={draft[k]}
              onChange={(ev) => setDraft({ ...draft, [k]: ev.target.value })}
            />
          ))}
          <Button onClick={add} disabled={draft.name.trim() === ''} data-testid="shader-param-add">
            {t.shaderParamAdd}
          </Button>
        </div>
        {addError && <div className="inspector-error-text inspector-error-text--block">{addError}</div>}
        <div className="inspector-hint">{t.shaderParamHint}</div>
      </Section>
      <Section title={t.shaderCode}>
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

const LENS_SLIDER_DEFS: { key: 'distortion' | 'caRed' | 'caBlue' | 'vignette'; min: number; max: number }[] = [
  { key: 'distortion', min: -100, max: 100 },
  { key: 'caRed', min: -100, max: 100 },
  { key: 'caBlue', min: -100, max: 100 },
  { key: 'vignette', min: 0, max: 100 },
];

/**
 * Manual lens corrections — optical, so (like geometry/crop) it lives on the
 * input node rather than a Develop section. Pinned as the input node's ONLY
 * inspector content (geometry itself is edited via the crop overlay, not a
 * slider here). Each row commits through setLens with a per-drag session key
 * (SessionParamRow), so a whole drag is one undo entry.
 */
function LensSection({ node }: { node: GraphNode }) {
  const t = useText('inspector');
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
    <Section title={t.lens}>
      <div className="inspector-row" title={hasProfile ? undefined : t.lensNoProfile}>
        <Checkbox
          data-testid="lens-profile-toggle"
          disabled={!hasProfile}
          checked={hasProfile && profileEnabled}
          onChange={(enabled) => setLens({ ...lens, profile: { enabled } }, null)}
        >
          {t.lensProfile}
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
          def={{ label: t.lensRows[d.key], min: d.min, max: d.max, step: 1, default: 0 }}
          value={lens[d.key]}
          sessionKey={`lens:${node.id}:${d.key}`}
          commit={(v, key) => setLens({ ...lens, [d.key]: v }, key)}
        />
      ))}
    </Section>
  );
}

const FRESH_MASK_SHAPE: Record<MaskShape['type'], () => MaskShape> = {
  radial: defaultRadialMaskShape,
  linear: defaultLinearMaskShape,
  colorKey: defaultColorKeyMaskShape,
};

type MaskField = Omit<ParamDef, 'default' | 'label'> & { key: keyof Texts<'inspector'>['maskRows'] };
const maskField = (key: MaskField['key'], min: number, max: number, step: number): MaskField => ({ key, min, max, step });

const MASK_FIELDS: Record<MaskShape['type'], MaskField[]> = {
  radial: [
    maskField('cx', 0, 1, 0.01),
    maskField('cy', 0, 1, 0.01),
    maskField('radius', 0, 1.5, 0.01),
    maskField('feather', 0, 1, 0.01),
  ],
  linear: [
    maskField('x0', -0.5, 1.5, 0.01),
    maskField('y0', -0.5, 1.5, 0.01),
    maskField('x1', -0.5, 1.5, 0.01),
    maskField('y1', -0.5, 1.5, 0.01),
    maskField('feather', 0, 1, 0.01),
  ],
  colorKey: [
    maskField('hue', 0, 360, 1),
    maskField('hueRange', 0, 180, 1),
    maskField('sat', 0, 1, 0.01),
    maskField('satRange', 0, 1, 0.01),
    maskField('lum', 0, 1, 0.01),
    maskField('lumRange', 0, 1, 0.01),
    maskField('softness', 0, 1, 0.01),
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
  const t = useText('inspector');
  const setMaskShape = useAppStore((s) => s.setMaskShape);
  const colorKeyPicking = useAppStore((s) => s.colorKeyPicking);
  const setColorKeyPicking = useAppStore((s) => s.setColorKeyPicking);
  const mask = node.mask ?? defaultMaskParams();
  const shape = mask.shapes[0] ?? defaultMaskParams().shapes[0]!;

  const maskTypes = [
    { id: 'radial', label: t.maskTypes.radial, 'data-testid': 'mask-type-radial' },
    { id: 'linear', label: t.maskTypes.linear, 'data-testid': 'mask-type-linear' },
    { id: 'colorKey', label: t.maskTypes.colorKey, 'data-testid': 'mask-type-colorkey' },
  ];

  const commitDiscrete = (next: MaskShape) => {
    setMaskShape(node.id, next, null);
  };

  return (
    <>
      <div className="inspector-title">{t.mask}</div>
      <Section title={t.mask}>
        <div className="inspector-row">
          <Segmented
            aria-label={t.maskType}
            items={maskTypes}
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
              tip={t.maskEyedropperTip}
              onClick={() => setColorKeyPicking(!colorKeyPicking)}
            >
              {colorKeyPicking ? t.eyedropperPicking : t.eyedropper}
            </Button>
          </div>
        )}
        {MASK_FIELDS[shape.type].map(({ key, ...def }) => (
          <SessionParamRow
            key={`${shape.type}.${key}`}
            def={{ ...def, label: t.maskRows[key], default: maskNumber(FRESH_MASK_SHAPE[shape.type](), key) }}
            value={maskNumber(shape, key)}
            sessionKey={`mask:${node.id}:${key}`}
            commit={(v, coalesceKey) => setMaskShape(node.id, { ...shape, [key]: v }, coalesceKey)}
          />
        ))}
        <div className="inspector-row">
          <Checkbox data-testid="mask-invert" checked={shape.invert} onChange={(invert) => commitDiscrete({ ...shape, invert })}>
            {t.maskInvert}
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
  const t = useText('inspector');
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
      <div className="inspector-title">{t.spotRemoval}</div>
      <Section title={t.spots}>
        <div className="inspector-note" data-testid="spots-count">
          {t.spotCount(count, SPOTS_CAP)}
        </div>
        {showFields && (
          <>
            <div className="inspector-note" data-testid="spots-selected-index">
              {t.spotSelected(selectedSpotIndex! + 1, count)}
            </div>
            <SessionParamRow
              key={`radius-${selectedSpotIndex}`}
              title={t.spotRadiusTip}
              testId="spot-inspector-radius"
              def={{ label: t.spotRadius, min: 0.002, max: 0.15, step: 0.001 }}
              value={outputRadius}
              sessionKey={`spot-radius:${node.id}:${selectedSpotIndex}`}
              commit={commitRadius}
            />
            <SessionParamRow
              key={`feather-${selectedSpotIndex}`}
              testId="spot-inspector-feather"
              def={{ label: t.spotFeather, min: 0, max: 1, step: 0.01, default: DEFAULT_SPOT_FEATHER }}
              value={selected!.feather}
              sessionKey={`spot-feather:${node.id}:${selectedSpotIndex}`}
              commit={(feather, coalesceKey) => commit({ feather }, coalesceKey)}
            />
          </>
        )}
        <div className="inspector-row">
          <Button data-testid="spots-clear-all" disabled={count === 0} onClick={() => setSpots(node.id, [], null)}>
            {t.spotsClear}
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
  const t = useText('inspector');
  const repairSheets = useAppStore((s) => s.repairSheets);
  const saveRepairSheet = useAppStore((s) => s.saveRepairSheet);
  const applyRepairSheet = useAppStore((s) => s.applyRepairSheet);
  const deleteRepairSheet = useAppStore((s) => s.deleteRepairSheet);
  const image = useAppStore((s) => s.image);
  const [name, setName] = useState('');
  // A sheet needs a RAW frame carrying a readout window + at least one spot.
  const canSave = spotCount > 0 && !!image?.readoutOrigin && name.trim().length > 0;

  return (
    <Section title={t.dustSets}>
      <div className="inspector-row">
        <TextField
          aria-label={t.dustSetName}
          data-testid="repair-sheet-name"
          placeholder={t.dustSetName}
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
          {t.dustSetSave}
        </Button>
      </div>
      {!image?.readoutOrigin && <div className="inspector-note">{t.dustSetNeedsRaw}</div>}
      {repairSheets.map((sheet) => (
        <div key={sheet.slug} className="inspector-row" data-testid="repair-sheet-row" data-slug={sheet.slug}>
          <span className="inspector-file inspector-file--grow" title={sheet.name}>
            {sheet.name}
          </span>
          <Button data-testid="repair-sheet-apply" onClick={() => void applyRepairSheet(sheet.slug)}>
            {t.dustSetApply}
          </Button>
          <Button variant="danger" data-testid="repair-sheet-delete" onClick={() => void deleteRepairSheet(sheet.slug)}>
            {t.dustSetDelete}
          </Button>
        </div>
      ))}
    </Section>
  );
}

const EXPORT_METADATA = ['all', 'minimal', 'none'];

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
  const t = useText('inspector');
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
    <Section title={t.exportOverrides}>
      <OverrideRow
        name="quality"
        label={t.quality}
        enabled={'quality' in overrides}
        onToggle={(on) => toggle('quality', on, dialogDefaults.quality)}
      >
        {overrides.quality !== undefined && (
          <ParamField
            data-testid="export-override-quality"
            def={{ label: t.quality, min: 1, max: 100, step: 1, default: dialogDefaults.quality }}
            value={overrides.quality}
            onChange={(v) => commit({ ...overrides, quality: Math.round(v) }, 'quality')}
          />
        )}
      </OverrideRow>
      <OverrideRow
        name="maxdim"
        label={t.longEdge}
        enabled={'maxDim' in overrides}
        onToggle={(on) => toggle('maxDim', on, dialogDefaults.maxDim)}
      >
        {'maxDim' in overrides && (
          <TextField
            numeric
            aria-label={t.longEdge}
            placeholder={t.longEdgeFull}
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
        label={t.metadata}
        enabled={'metadata' in overrides}
        onToggle={(on) => toggle('metadata', on, dialogDefaults.metadata)}
      >
        {overrides.metadata !== undefined && (
          <Segmented
            aria-label={t.metadata}
            data-testid="export-override-metadata"
            items={EXPORT_METADATA.map((id) => ({ id, label: optionLabel(id) }))}
            value={overrides.metadata}
            onChange={(id) => pick('metadata', id as ExportOverrides['metadata'])}
          />
        )}
      </OverrideRow>
      <OverrideRow
        name="colorspace"
        label={t.colorSpace}
        enabled={'colorSpace' in overrides}
        onToggle={(on) => toggle('colorSpace', on, dialogDefaults.colorSpace)}
      >
        {overrides.colorSpace !== undefined && (
          // a Select, like Sharpen: the names do not fit side by side in the value column
          <Select
            aria-label={t.colorSpace}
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
        label={t.sharpen}
        enabled={'sharpen' in overrides}
        onToggle={(on) => toggle('sharpen', on, dialogDefaults.sharpen ?? 'none')}
      >
        {overrides.sharpen !== undefined && (
          // a Select: four words side by side do not fit the value column at the default panel width
          <Select
            aria-label={t.sharpen}
            data-testid="export-override-sharpen"
            value={overrides.sharpen}
            onChange={(ev) => pick('sharpen', ev.target.value as ExportOverrides['sharpen'])}
          >
            {EXPORT_SHARPEN_VALUES.map((v) => (
              <option key={v} value={v}>
                {optionLabel(v)}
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
  const t = useText('inspector');
  const renameOutput = useAppStore((s) => s.renameOutput);
  const sessionRef = useRef<number | null>(null);
  return (
    <>
      <div className="inspector-title" title={t.outputTip}>{t.output}</div>
      <Section title={t.output}>
        <Row label={t.outputName}>
          <TextField
            aria-label={t.outputName}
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
  const t = useText('inspector');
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
      <div className="inspector-title" title={t.imageTip}>{t.image}</div>
      <Section title={t.referencedFile}>
        <Row label={t.file}>
          <span className="inspector-file" title={path || t.noFile} data-testid="image-node-filename">
            {path ? imageBaseName(path) : t.noFile}
          </span>
        </Row>
        <div className="inspector-row">
          <Button data-testid="image-node-choose" onClick={() => void choose()}>
            {t.choose}
          </Button>
        </div>
        {missing && (
          <div className="inspector-notice" data-testid="image-node-missing-notice">
            {t.imageMissing}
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
  const t = useText('inspector');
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
      <div className="inspector-title" title={t.externalTip}>{t.external}</div>
      <Section title={t.command}>
        <div className="inspector-row">
          <TextField
            aria-label={t.command}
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
          {t.commandHint}
        </div>
        <div
          className="inspector-row"
          title={
            params.encoded
              ? t.encodedOnTip
              : t.encodedOffTip
          }
        >
          <Checkbox
            data-testid="external-node-encoded"
            checked={params.encoded}
            onChange={(on) => setExternalEncoded(node.id, on)}
          >
            {t.encoded}
          </Checkbox>
        </div>
      </Section>
      {needsConfirm && (
        <Section title={t.confirm}>
          <div className="inspector-notice" data-testid="external-node-confirm-notice">
            {t.confirmNotice}
          </div>
          {/* the whole command, wrapped: the button must never hide part of what it runs */}
          <code className="inspector-command">{needsConfirm}</code>
          <div className="inspector-row">
            <Button
              aria-label={t.runExternalName(needsConfirm)}
              data-testid="external-node-confirm"
              onClick={() => confirmExternalNode(node.id)}
            >
              {t.runExternal}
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
          {t.externalRunning}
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
          <span className="inspector-notice-text">{t.runFailed(error)}</span>
          <Button
            data-testid="external-node-error-copy"
            tip={t.copyErrorTip}
            onClick={() => {
              void navigator.clipboard.writeText(error);
            }}
          >
            {t.copy}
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
  const t = useText('inspector');
  const setDenoiseStrength = useAppStore((s) => s.setDenoiseStrength);
  const needsConsent = useAppStore((s) => s.denoiseNodeNeedsConsent[node.id]);
  const error = useAppStore((s) => s.denoiseNodeErrors[node.id]);
  const running = useAppStore((s) => s.denoiseNodeRunning[node.id]);
  const consentDenoiseModel = useAppStore((s) => s.consentDenoiseModel);
  const params = node.denoise ?? defaultDenoiseParams();
  return (
    <>
      <div className="inspector-title" title={t.denoiseTip}>{t.denoise}</div>
      <Section title={t.strength}>
        <SessionParamRow
          title={t.strengthTip}
          testId="denoise-node-strength"
          def={{ label: t.strength, min: 0, max: 100, step: 1, default: 0 }}
          value={params.strength}
          sessionKey={`denoise-strength:${node.id}`}
          commit={(v, key) => setDenoiseStrength(node.id, v, key)}
        />
      </Section>
      {needsConsent && (
        <Section title={t.model}>
          <div className="inspector-notice" data-testid="denoise-node-consent-notice">
            {t.modelNotice(denoiseModelSizeLabel())}
          </div>
          <div className="inspector-row">
            <Button data-testid="denoise-node-consent" onClick={() => void consentDenoiseModel(node.id)}>
              {t.modelDownload(denoiseModelSizeLabel())}
            </Button>
          </div>
        </Section>
      )}
      {running && (
        <div className="inspector-notice" data-testid="denoise-node-running-notice">
          {t.denoiseRunning}
        </div>
      )}
      {error && (
        <div className="inspector-notice inspector-notice--row" data-testid="denoise-node-error-notice" title={error}>
          <span className="inspector-notice-text">{t.runFailed(error)}</span>
          <Button
            data-testid="denoise-node-error-copy"
            tip={t.copyErrorTip}
            onClick={() => {
              void navigator.clipboard.writeText(error);
            }}
          >
            {t.copy}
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
 * "Choose…" button (native .cube picker) + input-space selector + amount
 * slider, plus a relink notice when the referenced file failed to load —
 * reuses the Image node's file-reference + relink UI pattern (ImageInspector
 * above).
 */
function LutInspector({ node }: { node: GraphNode }) {
  const t = useText('inspector');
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
      <div className="inspector-title" title={t.lutTip}>{t.lut}</div>
      <Section title={t.referencedFile}>
        <Row label={t.file}>
          <span className="inspector-file" title={lut.path || t.noFile} data-testid="lut-node-filename">
            {lut.path ? imageBaseName(lut.path) : t.noFile}
          </span>
        </Row>
        <div className="inspector-row">
          <Button data-testid="lut-node-choose" onClick={() => void choose()}>
            {t.choose}
          </Button>
        </div>
        {missing && (
          <div className="inspector-notice" data-testid="lut-node-missing-notice">
            {t.lutMissing}
          </div>
        )}
      </Section>
      <Section title={t.inputSpace}>
        <Row label={t.inputSpace}>
          <Segmented
            aria-label={t.inputSpace}
            data-testid="lut-node-input-space"
            items={LUT_INPUT_SPACES}
            value={lut.inputSpace}
            // pressing the current one is not an edit
            onChange={(id) => id !== lut.inputSpace && setLutInputSpace(node.id, id === 'rec709' ? 'rec709' : 'srgb')}
          />
        </Row>
      </Section>
      <Section title={t.amount}>
        <SessionParamRow
          testId="lut-node-amount"
          def={{ label: t.amount, min: 0, max: 1, step: 0.01, default: 1 }}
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
  const t = useText('inspector');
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
      <div className="inspector-title" title={t.localToneTip}>
        {t.localTone}
      </div>
      <Section title={t.shadowsHighlights}>
        {row('shadows', { label: t.shadows, min: 0, max: 100, step: 1, default: 0 }, t.localShadowsTip)}
        {row('highlights', { label: t.highlights, min: -100, max: 0, step: 1, default: 0 }, t.localHighlightsTip)}
      </Section>
      <Section title={t.advanced}>
        {row('sigmaR', { label: t.localRadius, unit: 'px', min: 1, max: 8, step: 0.1, default: LOCALTONE_SIGMA_R_DEFAULT })}
        {row('amount', { label: t.amount, min: 0, max: 1, step: 0.01, default: 1 }, t.localAmountTip)}
      </Section>
    </>
  );
}

/** Blend node inspector: one Row per setting. */
function BlendInspector({ node }: { node: GraphNode }) {
  const t = useText('inspector');
  const setBlendMode = useAppStore((s) => s.setBlendMode);
  const mode = nodeBlendMode(node) ?? 'normal';
  return (
    <>
      <div className="inspector-title">{t.blend}</div>
      <Row label={t.blendMode} changed={mode !== 'normal'}>
        <Select
          aria-label={t.blendModeName}
          data-testid="blend-mode"
          title={t.blendModeTip}
          value={mode}
          onChange={(ev) => isBlendMode(ev.target.value) && setBlendMode(node.id, ev.target.value)}
        >
          {BLEND_MODES.map((m) => (
            <option key={m} value={m}>
              {t.blendModes[m]}
            </option>
          ))}
          {/* a mode from a newer version: kept in the file, rendered as normal */}
          {!isBlendMode(mode) && (
            <option value={mode} disabled>
              {t.blendModeUnknown(mode)}
            </option>
          )}
        </Select>
      </Row>
      {BLEND_PARAM_DEFS.map((p) => (
        <NodeParamRow key={p.key} nodeId={node.id} def={{ ...p, label: t.blendParams[p.key] ?? p.label }} value={node.params?.[p.key] ?? p.default} />
      ))}
    </>
  );
}

function NodeContent({ node }: { node: GraphNode | undefined }) {
  const t = useText('inspector');
  const wbModel = useAppStore((s) => s.wbModel);
  if (!node) {
    return <div className="inspector-placeholder">{t.selectNode}</div>;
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
        <div className="inspector-title">{t.input}</div>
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
        <div className="inspector-title">{t.reroute}</div>
        <div className="inspector-placeholder">{t.rerouteHint}</div>
      </>
    );
  }
  if (!isOpKind(node.kind)) {
    return <div className="inspector-placeholder">{t.otherOutput}</div>;
  }
  const kind = node.kind;
  const paramNames = t.opParams[kind];
  // the WB atomic resets to the image's as-shot values, not a fixed default
  const dynamicDefault = (key: string): number | undefined => {
    if (kind !== 'whitebalance') return undefined;
    return key === 'temp' ? wbModel.asShot.temp : wbModel.asShot.tint;
  };
  return (
    <>
      <div className="inspector-title">{t.opTitles[kind]}</div>
      {kind === 'tonecurve' && <CurvePreview node={node} />}
      {OPS[kind].params.map((p) => (
        <NodeParamRow
          key={p.key}
          nodeId={node.id}
          def={{ ...p, label: paramNames[p.key] ?? p.label }}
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
