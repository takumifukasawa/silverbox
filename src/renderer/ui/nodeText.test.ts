import { afterEach, describe, expect, it } from 'vitest';
import { describeExportOverridesRaw, nodeLabel, type ExportOverrides, type GraphNode } from '../engine/graph/graphDoc';
import { setLanguageSetting } from '../i18n';
import { nodeName, overridesBadge } from './nodeText';

afterEach(() => setLanguageSetting('system'));

const node = (over: Partial<GraphNode>): GraphNode => ({ id: 'n', kind: 'exposure', position: { x: 0, y: 0 }, ...over });
const NODES: [GraphNode, string][] = [
  [node({ kind: 'input' }), '入力 — a.ARW'],
  [node({ kind: 'output', name: 'Web' }), '出力（sRGB）— Web'],
  [node({ kind: 'output' }), '出力（sRGB）— main'],
  [node({ kind: 'Develop' }), '現像'],
  [node({ kind: 'reroute' }), '中継点'],
  [node({ kind: 'whitebalance' }), 'ホワイトバランス'],
  [node({ kind: 'image', image: { path: '/x/sky.png' } as GraphNode['image'] }), '画像 — sky.png'],
  [node({ kind: 'image' }), '画像'],
  [node({ kind: 'lut', lut: { path: 'film.cube' } as GraphNode['lut'] }), 'LUT — film.cube'],
];
const OVERRIDES: [ExportOverrides | undefined, string | null][] = [
  [undefined, null],
  [{}, null],
  [{ quality: 80, maxDim: 2048 }, '画質 80 · 2048 px'],
  [{ maxDim: null, metadata: 'minimal', colorSpace: 'p3', sharpen: 'low' }, '元のサイズ · メタデータ: 最小限 · Display P3 · シャープ: 弱'],
];

describe('nodeText', () => {
  it("is the engine's wording in English", () => {
    for (const [n] of NODES) expect(nodeName(n, 'a.ARW')).toBe(nodeLabel(n, 'a.ARW'));
    for (const [e] of OVERRIDES) expect(overridesBadge(e)).toBe(describeExportOverridesRaw(e));
  });

  it('names nodes and overrides in Japanese, and leaves given names alone', () => {
    setLanguageSetting('ja');
    for (const [n, name] of NODES) expect(nodeName(n, 'a.ARW')).toBe(name);
    for (const [e, badge] of OVERRIDES) expect(overridesBadge(e)).toBe(badge);
  });
});
