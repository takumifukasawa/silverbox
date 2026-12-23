/** The store's own texts in both languages (docs/spec/i18n.md L2-L4): undo labels, notices, reasons. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultGraphDoc, DEVELOP_KIND, serializeGraphDoc } from '../engine/graph/graphDoc';
import { defaultDevelopParams, HSL_BANDS } from '../engine/graph/developNode';
import { OPS, type OpKind } from '../engine/graph/ops';
import { ALL_FAMILY_IDS } from '../engine/graph/presetFamilies';
import { MAX_SNAPSHOTS } from '../engine/graph/snapshots';
import { setLanguageSetting, text } from '../i18n';
import { labels as labelTexts } from '../i18n/labels';
import { NODE_NAMES_JA } from '../i18n/nodes';
import { notices } from '../i18n/notices';
import { lookWasIgnored, useAppStore } from './appStore';
import { graphError } from './nodeEdits';
import { errorText, reasonText } from './reasonText';
import { emptyUndoStackState } from './undoStack';

const st = () => useAppStore.getState();
const labels = () => st().undoStack.undo.map((e) => e.label);
const devId = () => st().graph.nodes.find((n) => n.kind === DEVELOP_KIND)!.id;

beforeEach(() => {
  useAppStore.setState({ graph: defaultGraphDoc(), imagePath: '/p/a.JPG', fileName: 'a.JPG', imageStatus: 'ready', undoStack: emptyUndoStackState(), connectNotice: null });
});
afterEach(() => setLanguageSetting('system'));

describe('undo labels', () => {
  it('one drag stays one entry when the language changes in the middle', () => {
    st().updateNodeParam(devId(), 'basic.ev', 0.1);
    setLanguageSetting('ja');
    st().updateNodeParam(devId(), 'basic.ev', 0.2);
    expect(labels()).toEqual(['Adjust ev']); // kept as it was made
    st().updateNodeParam(devId(), 'basic.contrast', 5);
    setLanguageSetting('en');
    st().updateNodeParam(devId(), 'basic.contrast', 6);
    expect(labels()).toEqual(['Adjust ev', 'コントラストを調整']);
  });

  it('name nodes and parameters by their Japanese names', () => {
    setLanguageSetting('ja');
    const t = text('notices').undo;
    expect(t.adjustParam('amount', 'saturation')).toBe('彩度を調整');
    expect(t.adjustParam('hsl.red.h', DEVELOP_KIND)).toBe('レッドの色相を調整');
    expect(t.adjustParam('grading.midtones.lum', DEVELOP_KIND)).toBe('中間調の輝度を調整');
    expect(HSL_BANDS.map((_, i) => t.adjustParam(`bw.mix.${i}`, DEVELOP_KIND))).toEqual(
      HSL_BANDS.map((band) => t.adjustParam(`hsl.${band}.h`, DEVELOP_KIND).replace(/^(.*)の色相/, '白黒ミックスの$1'))
    );
    expect(t.removeNode('reroute')).toBe('中継点のノードを削除');
    expect(t.adjustParam('toneCurve.parametric.lights', DEVELOP_KIND)).toBe('トーンカーブのライトを調整');
    expect(t.removeNode(DEVELOP_KIND)).toBe('現像のノードを削除');
    expect(t.resetToSharedLook).toBe(text('inspector').linkedLookReset); // the button that does it
  });

  // a name that is missing from a table shows its id
  it('no node kind, parameter, curve or family is named by its id in Japanese', () => {
    setLanguageSetting('ja');
    const t = text('notices').undo;
    const kinds = [...Object.keys(labelTexts.ja.kinds), ...Object.keys(NODE_NAMES_JA)];
    const names = kinds.flatMap((kind) => [t.addNode(kind), t.removeNode(kind)]);
    for (const kind of Object.keys(OPS) as OpKind[]) names.push(...OPS[kind].params.map((p) => t.adjustParam(p.key, kind)));
    /** The path of every number of the develop settings, as updateNodeParam takes it. */
    const paths = (value: unknown, path: string[]): string[] =>
      typeof value === 'number' ? [path.join('.')] : value && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => paths(v, [...path, k])) : [];
    const { toneCurve, ...rest } = defaultDevelopParams();
    const develop = paths({ ...rest, toneCurve: { parametric: toneCurve.parametric } }, []);
    expect(develop.length).toBeGreaterThan(70);
    names.push(...develop.map((key) => t.adjustParam(key, DEVELOP_KIND)));
    names.push(...Object.keys(toneCurve).filter((c) => c !== 'parametric').map((c) => t.editToneCurve(c)));
    names.push(...ALL_FAMILY_IDS.map((family) => t.revertFamily(family)));
    // the names Japanese writes in Latin letters
    expect(names.filter((name) => /[A-Za-z]/.test(name.replace(/LUT|HSL|RGB/, '')))).toEqual([]);
  });

  it('do not reach the saved document', () => {
    const save = () => {
      useAppStore.setState({ graph: defaultGraphDoc() });
      st().duplicateOutput();
      st().updateNodeParam(devId(), 'basic.ev', 0.3);
      return serializeGraphDoc(st().graph, null, '2026-01-01T00:00:00.000Z').replace(/"updatedAt": "[^"]*"/, '');
    };
    const english = save();
    setLanguageSetting('ja');
    expect(save()).toBe(english);
  });
});

describe('notices', () => {
  it('a refused connection says why in the language shown now', () => {
    const [output, dev] = [st().graph.nodes.find((n) => n.kind === 'output')!.id, devId()];
    st().addOpNode('exposure');
    const exposure = st().graph.nodes.find((n) => n.kind === 'exposure')!.id;
    st().connectEdge(exposure, dev);
    expect(st().connectNotice).toBe('graph contains a cycle');
    setLanguageSetting('ja');
    st().connectEdge(exposure, dev);
    expect(st().connectNotice).toBe('ノードのつながりが循環しています');
    const cut = { ...st().graph, edges: st().graph.edges.filter((e) => e.target !== output) };
    expect(graphError(cut)).toBe(`ノード ${output} の入力は 1 つだけ必要です（現在 0 つ）`);
  });

  it('an ignored sidecar is recognised in either language', () => {
    for (const t of [notices.en, notices.ja]) expect(lookWasIgnored(t.sidecarIgnored('bad JSON'))).toBe(true);
    expect(lookWasIgnored(notices.ja.legacyUnreadable('bad JSON'))).toBe(false);
    expect(lookWasIgnored(null)).toBe(false);
  });
});

describe('snapshots', () => {
  const reason = (r: { ok: true } | { ok: false; reason: string }) => (r.ok ? null : r.reason);

  it('name the applied snapshot in the undo label', () => {
    useAppStore.setState({ sidecarUnknownFields: null, sidecarUnreadable: false, currentLookPath: '/p/looks/a.JPG.json', fileName: 'a.JPG' });
    st().saveSnapshot('Warm');
    st().applySnapshot(0);
    setLanguageSetting('ja');
    st().applySnapshot(0);
    expect(labels()).toEqual(['Apply snapshot "Warm"', 'スナップショット「Warm」を適用']);
  });

  it('say why an action was refused in the language shown now', () => {
    const broken = { name: 'F', createdAt: '', graph: { nodes: [{ id: 'a', type: 'nope', position: { x: 0, y: 0 } }], edges: [] } };
    useAppStore.setState({ sidecarUnknownFields: { snapshots: [broken] }, sidecarUnreadable: false, currentLookPath: '/p/looks/a.JPG.json', fileName: 'a.JPG' });
    const refusals = () => {
      const list = [st().saveSnapshot(' '), st().renameSnapshot(0, ''), st().deleteSnapshot(7), st().applySnapshot(7), st().applySnapshot(0)].map(reason);
      useAppStore.setState({ imageStatus: 'idle' });
      list.push(reason(st().saveSnapshot('A')));
      useAppStore.setState({ imageStatus: 'ready' });
      return list;
    };
    expect(refusals()).toEqual([
      'a snapshot needs a name',
      'a snapshot needs a name',
      'that snapshot does not exist',
      'that snapshot does not exist',
      'the snapshot could not be read: unknown node kind nope',
      'no photo is open',
    ]);
    setLanguageSetting('ja');
    expect(refusals()).toEqual([
      'スナップショットの名前を入力してください',
      'スナップショットの名前を入力してください',
      'そのスナップショットは見つかりません',
      'そのスナップショットは見つかりません',
      'スナップショットを読み込めません: このバージョンのアプリにない種類のノードがあります（nope）',
      '写真を開いていません',
    ]);
  });
});

describe('reasons the engine and main write in English', () => {
  /** [the sentence, a part of its Japanese]; that the source still says so: i18n/reasons.test.ts */
  const SAMPLES: [string, string][] = [
    ['empty command', 'コマンドが空です'],
    ['external tool timed out after 300s', '300 秒'],
    ['external tool failed: line 1\nline 2', '外部コマンドが失敗しました: line 1\nline 2'],
    ['external tool produced no readable output: x', '読み込めません: x'],
    ['external tool changed the image dimensions (1x2, expected 3x4) — the hook node requires the same resolution back', '必要な大きさは 3x4'],
    ['external tool wrote a float TIFF — this build', 'float の TIFF'],
    ['denoise model download failed: HTTP 404 Not Found', 'HTTP 404 Not Found'],
    ['downloaded denoise model failed hash verification (expected a, got b)', '正しいファイルではない'],
    ['denoise model not downloaded — consent required', 'ダウンロードしていません'],
    ['could not find a free file name for /a b.jpg', '/a b.jpg に使えるファイル名'],
    ['reproduction info was not embedded: x', '埋め込めませんでした: x'],
    ['no WebGPU adapter found', 'GPU が見つかりません'],
    ['WebGPU is not available in this environment', 'WebGPU を使えません'],
    ['file "a.dcp" is not a DCP: bad byte-order mark', 'DCP ファイルではありません "a.dcp"'],
    ['file "a.dcp" is too small to be a DCP (3 bytes)', '3 バイト'],
    ['unsupported sidecar schemaVersion 99', 'schemaVersion 99'],
    ['unsupported project schemaVersion 99', 'schemaVersion 99'],
    ['a snapshot needs a name', '名前を入力してください'],
    ['that snapshot does not exist', '見つかりません'],
    ['the look file holds a "snapshots" value this version cannot read', '読めないスナップショット'],
    [`a photo can hold ${MAX_SNAPSHOTS} snapshots — delete one first`, `${MAX_SNAPSHOTS} 個まで`],
    ['the snapshot could not be read: unexpected token', '読み込めません: unexpected token'],
    ['unknown node kind glow', '（glow）'],
  ];

  it.each(SAMPLES)('%s', (sentence, japanese) => {
    expect(reasonText(sentence)).toBe(sentence);
    setLanguageSetting('ja');
    expect(reasonText(sentence)).toContain(japanese);
  });

  it('anything else is shown as it came', () => {
    setLanguageSetting('ja');
    expect(errorText(new Error("EACCES: permission denied, open '/a'"))).toBe("EACCES: permission denied, open '/a'");
    expect(errorText(new Error("Error invoking remote method 'x': Error: could not find a free file name for /a.jpg"))).toBe(
      '/a.jpg に使えるファイル名が見つかりません'
    );
  });
});
