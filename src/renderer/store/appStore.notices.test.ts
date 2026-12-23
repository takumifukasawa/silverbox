/** The store's own texts in both languages (docs/spec/i18n.md L2-L4): undo labels, notices, reasons. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultGraphDoc, DEVELOP_KIND, serializeGraphDoc } from '../engine/graph/graphDoc';
import { HSL_BANDS, PARAMETRIC_REGIONS, PARAMETRIC_SPLITS } from '../engine/graph/developNode';
import { MAX_SNAPSHOTS } from '../engine/graph/snapshots';
import { setLanguageSetting, text } from '../i18n';
import { notices } from '../i18n/notices';
import { lookWasIgnored, useAppStore } from './appStore';
import { graphError } from './nodeEdits';
import { errorText, reasonText } from './reasonText';
import { emptyUndoStackState } from './undoStack';

const st = () => useAppStore.getState();
const labels = () => st().undoStack.undo.map((e) => e.label);
const devId = () => st().graph.nodes.find((n) => n.kind === DEVELOP_KIND)!.id;

beforeEach(() => {
  useAppStore.setState({ graph: defaultGraphDoc(), imagePath: '/p/a.JPG', imageStatus: 'ready', undoStack: emptyUndoStackState(), connectNotice: null });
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
    expect(t.adjustParam('hsl.red.h', 'develop')).toBe('レッドの色相を調整');
    expect(t.adjustParam('grading.midtones.lum', 'develop')).toBe('中間調の輝度を調整');
    expect(HSL_BANDS.map((_, i) => t.adjustParam(`bw.mix.${i}`, 'develop'))).toEqual(
      HSL_BANDS.map((band) => t.adjustParam(`hsl.${band}.h`, 'develop').replace(/^(.*)の色相/, '白黒ミックスの$1'))
    );
    expect(t.removeNode('reroute')).toBe('中継点のノードを削除');
    expect(t.adjustParam('toneCurve.parametric.lights', 'develop')).toBe('トーンカーブのライトを調整');
    // a parameter without a name would show its key
    for (const key of [...PARAMETRIC_REGIONS, ...PARAMETRIC_SPLITS]) expect(t.adjustParam(`toneCurve.parametric.${key}`, 'develop')).not.toMatch(/[A-Za-z]/);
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
  /** [file that writes it, a fixed part of its source, the sentence, its Japanese] */
  const SAMPLES: [string, string, string, string][] = [
    ['main/externalTool.ts', "'empty command'", 'empty command', 'コマンドが空です'],
    ['main/externalTool.ts', 'external tool timed out after ${', 'external tool timed out after 300s', '300 秒'],
    ['main/externalTool.ts', 'external tool failed: ${', 'external tool failed: line 1\nline 2', '外部コマンドが失敗しました: line 1\nline 2'],
    ['main/externalTool.ts', 'external tool produced no readable output: ${', 'external tool produced no readable output: x', '読み込めません: x'],
    ['main/externalTool.ts', 'external tool changed the image dimensions (${', 'external tool changed the image dimensions (1x2, expected 3x4) — the hook node requires the same resolution back', '必要な大きさは 3x4'],
    ['main/externalTool.ts', 'external tool wrote a ${depth} TIFF', 'external tool wrote a float TIFF — this build', 'float の TIFF'],
    ['main/denoiseModel.ts', 'denoise model download failed: HTTP ${', 'denoise model download failed: HTTP 404 Not Found', 'HTTP 404 Not Found'],
    ['main/denoiseModel.ts', 'downloaded denoise model failed hash verification (', 'downloaded denoise model failed hash verification (expected a, got b)', '正しいファイルではない'],
    ['main/denoiseModel.ts', "'denoise model not downloaded", 'denoise model not downloaded — consent required', 'ダウンロードしていません'],
    ['main/noOverwrite.ts', 'could not find a free file name for ${', 'could not find a free file name for /a b.jpg', '/a b.jpg に使えるファイル名'],
    ['main/imageExport.ts', 'reproduction info was not embedded: ${', 'reproduction info was not embedded: x', '埋め込めませんでした: x'],
    ['renderer/engine/gpu/graphRenderer.ts', "'no WebGPU adapter found'", 'no WebGPU adapter found', 'GPU が見つかりません'],
    ['renderer/engine/gpu/graphRenderer.ts', "'WebGPU is not available in this environment'", 'WebGPU is not available in this environment', 'WebGPU を使えません'],
    ['renderer/engine/color/dcp/tiffReader.ts', 'is not a DCP: bad byte-order mark', 'file "a.dcp" is not a DCP: bad byte-order mark', 'DCP ファイルではありません "a.dcp"'],
    ['renderer/engine/color/dcp/tiffReader.ts', 'is too small to be a DCP (${', 'file "a.dcp" is too small to be a DCP (3 bytes)', '3 バイト'],
    ['renderer/engine/graph/graphDoc.ts', 'unsupported sidecar schemaVersion ${', 'unsupported sidecar schemaVersion 99', 'schemaVersion 99'],
    ['renderer/engine/graph/projectDoc.ts', 'unsupported project schemaVersion ${', 'unsupported project schemaVersion 99', 'schemaVersion 99'],
    ['renderer/engine/graph/snapshots.ts', "'a snapshot needs a name'", 'a snapshot needs a name', '名前を入力してください'],
    ['renderer/engine/graph/snapshots.ts', "'that snapshot does not exist'", 'that snapshot does not exist', '見つかりません'],
    ['renderer/engine/graph/snapshots.ts', '\'the look file holds a "snapshots" value this version cannot read\'', 'the look file holds a "snapshots" value this version cannot read', '読めないスナップショット'],
    ['renderer/engine/graph/snapshots.ts', 'a photo can hold ${MAX_SNAPSHOTS} snapshots — delete one first', `a photo can hold ${MAX_SNAPSHOTS} snapshots — delete one first`, `${MAX_SNAPSHOTS} 個まで`],
    ['renderer/engine/graph/snapshots.ts', 'the snapshot could not be read: ${', 'the snapshot could not be read: unexpected token', '読み込めません: unexpected token'],
    ['renderer/engine/graph/graphDoc.ts', 'unknown node kind ${', 'unknown node kind glow', '（glow）'],
  ];

  it.each(SAMPLES)('%s: %s', (file, source, sentence, japanese) => {
    expect(reasonText(sentence)).toBe(sentence);
    setLanguageSetting('ja');
    expect(reasonText(sentence)).toContain(japanese);
    // a reworded sentence would silently stay English on the screen
    expect(readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8')).toContain(source);
  });

  it('anything else is shown as it came', () => {
    setLanguageSetting('ja');
    expect(errorText(new Error("EACCES: permission denied, open '/a'"))).toBe("EACCES: permission denied, open '/a'");
    expect(errorText(new Error("Error invoking remote method 'x': Error: could not find a free file name for /a.jpg"))).toBe(
      '/a.jpg に使えるファイル名が見つかりません'
    );
  });
});
