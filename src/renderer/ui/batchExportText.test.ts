import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguageSetting } from '../i18n';
import { exportDialogs, REASONS_JA } from '../i18n/exportDialogs';
import { notices } from '../i18n/notices';
import { resolveBatchPrecondition, resolveBatchTargets, summarizeBatchResults, type BatchPreconditionInput, type BatchExportPhotoResult } from '../store/batchExport';
import { reasonText, resultRows, sentence, startProblem, summaryCounts } from './batchExportText';

afterEach(() => setLanguageSetting('system'));

const result = (input: string, over: Partial<BatchExportPhotoResult> = {}): BatchExportPhotoResult => ({
  input,
  status: 'ok',
  outputs: [],
  warnings: [],
  error: null,
  ...over,
});

describe('startProblem', () => {
  it('lists every unwritable folder with its error, without the probe file', () => {
    const p = startProblem({
      kind: 'destination-unwritable',
      reason: 'cannot write to 2 folders: /a, /b',
      dirs: [
        { dir: '/a', error: "EACCES: permission denied, open '/a/.write-check.silverbox-tmp-1-0123456789ab'" },
        { dir: '/b', error: 'the disk is gone' },
      ],
    });
    expect(p.dirs).toEqual([
      { dir: '/a', error: 'EACCES: permission denied' },
      { dir: '/b', error: 'the disk is gone' },
    ]);
    expect(p.help).toContain('another destination');
  });

  it('knows a refusal that already says to try again, in either language', () => {
    for (const n of [notices.en, notices.ja]) {
      for (const reason of [n.selectionKeptChanging, n.editedWhileSaving]) {
        expect(startProblem({ kind: 'cannot-save', reason }).help).toBe(exportDialogs.en.editsKept);
      }
    }
  });

  it('says what to do for every other refusal', () => {
    expect(startProblem({ kind: 'cannot-save', reason: 'it was edited — try again' }).reason).toBe('It was edited — try again');
    for (const kind of ['cannot-save', 'blocked'] as const) {
      expect(startProblem({ kind, reason: 'x' }).help).toMatch(/Export again/);
    }
  });
});

describe('sentence', () => {
  it("drops Electron's prefix, also in the middle", () => {
    expect(sentence("Error invoking remote method 'file:read': Error: ENOENT: no such file")).toBe('ENOENT: no such file');
    expect(sentence("could not reopen /a: Error invoking remote method 'file:read': Error: ENOENT")).toBe('Could not reopen /a: ENOENT');
  });
});

describe('results', () => {
  const results = [
    result('/a/P1.JPG', { outputs: ['/out/P1.jpg'] }),
    result('/b/P1.JPG', { status: 'skipped' }),
    result('/a/夕景.ARW', { status: 'warning', warnings: ['one', 'two'], outputs: ['/out/夕景.jpg'] }),
    result('/a/P2.JPG', { status: 'failed', error: 'no output named "web"', warnings: ['three'] }),
  ];

  it('puts failures and warnings first, with every reason', () => {
    const rows = resultRows(results);
    expect(rows.map((r) => r.status)).toEqual(['failed', 'warning', 'ok', 'skipped']);
    expect(rows[0]!.reasons).toEqual(['No output named "web"', 'Three']);
    expect(rows[1]).toMatchObject({ name: '夕景.ARW', reasons: ['One', 'Two'], files: ['夕景.jpg'], folder: null });
  });

  it('names the folder only for photos with the same name', () => {
    expect(resultRows(results).map((r) => r.folder)).toEqual([null, null, '/a', '/b']);
  });

  it('counts only what happened', () => {
    expect(summaryCounts(summarizeBatchResults(results, true, null)).map((c) => c.text)).toEqual([
      '1 exported',
      '1 exported with warnings',
      '1 failed',
      '1 not exported',
    ]);
    expect(summaryCounts(summarizeBatchResults([result('/a')], false, null))).toHaveLength(1);
  });
});

describe('in Japanese', () => {
  const ready: BatchPreconditionInput = {
    running: false,
    photoCount: 2,
    imageLoading: false,
    exportBusy: false,
    hasRenderer: true,
    graphDirty: false,
    saveBlockedReason: null,
    autosave: true,
  };

  it('translates every reason a run is refused for', () => {
    setLanguageSetting('ja');
    for (const over of [{ running: true }, { photoCount: 1 }, { imageLoading: true }, { exportBusy: true }, { hasRenderer: false }]) {
      const p = resolveBatchPrecondition({ ...ready, ...over });
      if (p.kind !== 'blocked') throw new Error(p.kind);
      expect(startProblem(p).reason).not.toMatch(/[a-z]/i);
    }
  });

  it('translates why a photo failed, keeping the name the user gave', () => {
    setLanguageSetting('ja');
    const failed = resolveBatchTargets([{ id: 'o', name: 'main' }], { kind: 'name', name: 'web' });
    expect(reasonText('error' in failed ? failed.error : '')).toBe('「web」という名前の出力がありません');
    const none = resolveBatchTargets([], { kind: 'all' });
    expect(reasonText('error' in none ? none.error : '')).toBe('出力のノードがありません');
    expect(reasonText('EACCES: permission denied')).toBe('EACCES: permission denied');
  });

  it("each form still matches a text of the engine's or the store's source", () => {
    const source = ['../engine/color/lutExport.ts', '../store/batchExport.ts'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('');
    // every string literal, with a sample for each value; the lists of develop parts are joined there
    const literals = [...source.matchAll(/'((?:[^'\\\n]|\\.)+)'|`([^`]+)`/g)].map((m) =>
      (m[1] ?? m[2]!).replace(/\$\{parts[^}]*\}/g, 'Detail (sharpen / noise reduction), Effects (clarity / texture)').replace(/\$\{[^}]*\}/g, 'x')
    );
    for (const [form] of REASONS_JA) expect(literals.filter((l) => form.test(l)), String(form)).not.toHaveLength(0);
    // and the other way: nothing the LUT export leaves out is untranslated
    setLanguageSetting('ja');
    const skipped = [...source.matchAll(/skipped\.push\(`([^`]+)`\)/g)].map((m) => m[1]!.replace(/\$\{parts[^}]*\}/g, 'grain, vignette').replace(/\$\{[^}]*\}/g, 'x'));
    expect(skipped.length).toBeGreaterThan(8);
    for (const s of skipped.filter((s) => s !== 'x: grain, vignette')) expect(reasonText(s), s).not.toBe(s);
  });

  it('the develop parts left out of a LUT', () => {
    setLanguageSetting('ja');
    expect(reasonText('dev-1: Effects (grain, vignette) — position-dependent, not representable in a LUT')).toBe('dev-1: 効果（粒子、周辺光量補正）— 画素の位置で変わる処理');
    expect(reasonText('dev-1: Detail (sharpen / noise reduction), Effects (clarity / texture)')).toBe('dev-1: ディテール（シャープ / ノイズ軽減）、効果（明瞭度 / テクスチャ）');
  });
});
