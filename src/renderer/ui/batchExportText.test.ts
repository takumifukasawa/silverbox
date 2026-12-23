import { describe, expect, it } from 'vitest';
import { summarizeBatchResults, type BatchExportPhotoResult } from '../store/batchExport';
import { resultRows, sentence, startProblem, summaryCounts } from './batchExportText';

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
