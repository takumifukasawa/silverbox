/** The table of reasons.ts against the code that writes the English sentences. */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { REASONS_JA, reasonJa } from './reasons';

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

/** The files that write a sentence of the table, from src/. A sentence that moves needs its new file here. */
const WRITERS = [
  'main/batchWriteGate.ts',
  'main/denoiseModel.ts',
  'main/externalTool.ts',
  'main/imageExport.ts',
  'main/noOverwrite.ts',
  'renderer/engine/color/dcp/tiffReader.ts',
  'renderer/engine/color/lutExport.ts',
  'renderer/engine/decoder/imageLoader.ts',
  'renderer/engine/decoder/librawDecoder.ts',
  'renderer/engine/gpu/graphRenderer.ts',
  'renderer/engine/graph/denoiseNode.ts',
  'renderer/engine/graph/externalNode.ts',
  'renderer/engine/graph/graphDoc.ts',
  'renderer/engine/graph/maskNode.ts',
  'renderer/engine/graph/projectDoc.ts',
  'renderer/engine/graph/snapshots.ts',
  'renderer/engine/graph/spotsNode.ts',
  'renderer/engine/shader/validateWgsl.ts',
  'renderer/store/batchExport.ts',
  'renderer/ui/CanvasView.tsx',
];

const parse = (file: string) =>
  ts.createSourceFile(file, readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);

/** What stands for a value inside a sentence: the develop parts a LUT leaves out are joined in place. */
const sample = (value: ts.Expression) => (value.getText().startsWith('parts') ? 'Detail (sharpen / noise reduction), Effects (clarity / texture)' : '1');

/** Every string and template under `node`, with a sample for each value. */
function sentences(node: ts.Node): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteralLike(n)) out.push(n.text);
    else if (ts.isTemplateExpression(n)) out.push(n.head.text + n.templateSpans.map((s) => sample(s.expression) + s.literal.text).join(''));
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}

/** The sentences a file throws. */
function thrown(file: string): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isThrowStatement(n) && ts.isNewExpression(n.expression)) out.push(...(n.expression.arguments ?? []).flatMap((a) => sentences(a).slice(0, 1)));
    ts.forEachChild(n, visit);
  };
  visit(parse(file));
  return out;
}

describe('the reasons written in English', () => {
  it('every row matches a sentence of the source', () => {
    const written = WRITERS.flatMap((file) => sentences(parse(file)));
    // a reworded sentence would silently stay English on the screen
    const unmatched = REASONS_JA.filter(([form]) => !written.some((s) => form.test(s))).map(([form]) => String(form));
    expect(unmatched, 'reword the row like the source, or add the file that writes it to WRITERS').toEqual([]);
  }, 30_000);

  it('no sentence is matched by two rows', () => {
    const written = [...new Set(WRITERS.flatMap((file) => sentences(parse(file))))];
    const twice = written.filter((s) => REASONS_JA.filter(([form]) => form.test(s)).length > 1);
    expect(twice).toEqual([]);
  }, 30_000);

  // what a broken sidecar or project, a RAW file and a stopped batch say on the screen
  it.each([
    'main/batchWriteGate.ts',
    'renderer/engine/decoder/librawDecoder.ts',
    'renderer/engine/graph/denoiseNode.ts',
    'renderer/engine/graph/externalNode.ts',
    'renderer/engine/graph/graphDoc.ts',
    'renderer/engine/graph/maskNode.ts',
    'renderer/engine/graph/projectDoc.ts',
    'renderer/engine/graph/spotsNode.ts',
  ])('everything %s throws has a row', (file) => {
    // buildPlan's evaluator on the CPU: a programming error, not something wrong with the file
    const list = thrown(file).filter((s) => !s.endsWith('has no CPU reference'));
    expect(list.length).toBeGreaterThan(0);
    expect(list.filter((s) => !JAPANESE.test(reasonJa(s) ?? ''))).toEqual([]);
  });

  it('everything the LUT export leaves out has a row', () => {
    const skipped = sentences(parse('renderer/engine/color/lutExport.ts')).filter((s) => s.startsWith('1: '));
    expect(skipped.length).toBeGreaterThan(8);
    expect(skipped.filter((s) => !JAPANESE.test(reasonJa(s) ?? ''))).toEqual([]);
    // the parts a sentence joins, each by its own name
    const code = readFileSync(new URL('../engine/color/lutExport.ts', import.meta.url), 'utf8');
    const parts = [...code.matchAll(/parts\.push\('([^']+)'\)/g)].map((m) => m[1]!);
    expect(parts.length).toBeGreaterThan(3);
    for (const part of parts) expect(reasonJa(`1: Effects (${part}) — position-dependent, not representable in a LUT`), part).not.toContain(part);
  });

  it('keeps the values, and leaves anything else alone', () => {
    expect(reasonJa('develop param basic.ev must be a finite number')).toBe('basic.ev が数値ではありません');
    expect(reasonJa('n1.export.metadata must be all|minimal|none')).toBe('n1.export.metadata は all、minimal、none のどれかである必要があります');
    expect(reasonJa('n1.export.colorSpace must be srgb|p3|adobergb')).toBe('n1.export.colorSpace は srgb、p3、adobergb のどれかである必要があります');
    expect(reasonJa("n1.mask.shapes[0].type must be 'radial', 'linear', or 'colorKey'")).toBe('n1.mask.shapes[0].type は radial、linear、colorKey のどれかである必要があります');
    expect(reasonJa('libraw: expected 3 color channels, got 4')).toContain('4');
    expect(reasonJa('the snapshot could not be read: unknown node kind glow')).toBe(
      'スナップショットを読み込めません: このバージョンのアプリにない種類のノードがあります（glow）'
    );
    expect(reasonJa('EACCES: permission denied')).toBeNull();
    expect(reasonJa('Unexpected token } in JSON at position 3')).toBeNull();
  });

  it('the develop parts left out of a LUT', () => {
    expect(reasonJa('dev-1: Effects (grain, vignette) — position-dependent, not representable in a LUT')).toBe('dev-1: 効果（粒子、周辺光量補正）— 画素の位置で変わる処理');
    expect(reasonJa('dev-1: Detail (sharpen / noise reduction), Effects (clarity / texture)')).toBe('dev-1: ディテール（シャープ / ノイズ軽減）、効果（明瞭度 / テクスチャ）');
  });
});
