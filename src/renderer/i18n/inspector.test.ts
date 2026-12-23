import { expect, it } from 'vitest';
import { BASE_TONE_LABELS } from '../engine/color/baseTone';
import { BLEND_PARAM_DEFS, OPS, type OpKind } from '../engine/graph/ops';
import { inspector } from './inspector';

const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff]/;
const { en, ja } = inspector;

it('every parameter of every op has its name in both languages, the English one as the engine has it', () => {
  for (const kind of Object.keys(OPS) as OpKind[]) {
    const { label, params } = OPS[kind];
    expect(en.opTitles[kind]).toBe(label);
    expect(ja.opTitles[kind]).toMatch(JAPANESE);
    expect(en.opParams[kind]).toEqual(Object.fromEntries(params.map((p) => [p.key, p.label])));
    for (const { key } of params) expect(ja.opParams[kind][key], `${kind}.${key}`).toMatch(JAPANESE);
  }
  expect(en.blendParams).toEqual(Object.fromEntries(BLEND_PARAM_DEFS.map((p) => [p.key, p.label])));
  for (const { key } of BLEND_PARAM_DEFS) expect(ja.blendParams[key], `blend.${key}`).toMatch(JAPANESE);
});

it('the base tones keep the names the engine gives them', () => {
  expect(en.baseTones).toEqual(BASE_TONE_LABELS);
});
