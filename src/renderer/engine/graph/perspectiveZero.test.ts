/**
 * Zero perspective is invisible (docs/spec/perspective.md item 2): a document
 * whose perspective values are both 0 must compile to the same plan object
 * and serialize to the same bytes (minus `updatedAt`) as before the feature
 * existed — even with crop, straighten, 90°, flip, lens, masks and spots
 * active. The expected values in __fixtures__/perspective-zero.json were
 * captured from the commit before perspective entered the document (dd77f99)
 * by running this file with SILVERBOX_UPDATE_PERSPECTIVE_FIXTURE=1; never
 * regenerate them from a build that has perspective.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildPlan,
  defaultGeometryParams,
  defaultGraphDoc,
  defaultLensParams,
  DEVELOP_KIND,
  parseGraphDoc,
  serializeGraphDoc,
  type GraphDoc,
} from './graphDoc';
import { defaultDevelopParams } from './developNode';
import { MASK_KIND } from './maskNode';
import { SPOTS_KIND } from './spotsNode';
import { BLEND_KIND } from './ops';

const FIXTURE = join(__dirname, '__fixtures__', 'perspective-zero.json');
const SRC = { width: 6000, height: 4000 };
const CREATED = '2026-01-01T00:00:00.000Z';

/** Every geometry feature but perspective, plus lens, a mask and spots. */
function busyDoc(): GraphDoc {
  const develop = defaultDevelopParams();
  develop.basic.ev = 0.4;
  return {
    version: 1,
    nodes: [
      {
        id: 'in',
        kind: 'input',
        position: { x: 0, y: 0 },
        geometry: {
          ...defaultGeometryParams(),
          crop: { x: 0.1, y: 0.05, w: 0.7, h: 0.8 },
          angle: 6.5,
          orientation: { quarterTurns: 1, flipH: true },
        },
        lens: { ...defaultLensParams(), distortion: 12, vignette: 20 },
      },
      { id: 'dev', kind: DEVELOP_KIND, position: { x: 100, y: 0 }, develop },
      {
        id: 'spots',
        kind: SPOTS_KIND,
        position: { x: 150, y: 0 },
        spots: { spots: [{ dx: 0.3, dy: 0.4, sx: 0.35, sy: 0.45, radius: 0.03, feather: 0.4 }] },
      },
      {
        id: 'mask',
        kind: MASK_KIND,
        position: { x: 100, y: 100 },
        mask: { shapes: [{ type: 'radial', mode: 'add', cx: 0.6, cy: 0.4, radius: 0.2, feather: 0.5, invert: false }] },
      },
      { id: 'blend', kind: BLEND_KIND, position: { x: 200, y: 0 }, params: { amount: 1 } },
      { id: 'out', kind: 'output', position: { x: 400, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'in', target: 'dev' },
      { id: 'e2', source: 'dev', target: 'spots' },
      { id: 'e3', source: 'in', target: 'blend', targetHandle: 'a' },
      { id: 'e4', source: 'spots', target: 'blend', targetHandle: 'b' },
      { id: 'e5', source: 'in', target: 'mask' },
      { id: 'e6', source: 'mask', target: 'blend', targetHandle: 'mask' },
      { id: 'e7', source: 'blend', target: 'out' },
    ],
  };
}

/** Orientation-only and angle-only variants (each alone is non-identity geometry). */
function turnedDoc(): GraphDoc {
  const d = defaultGraphDoc();
  d.nodes[0] = { ...d.nodes[0]!, geometry: { ...defaultGeometryParams(), orientation: { quarterTurns: 3, flipH: false } } };
  return d;
}

function stripUpdatedAt(text: string): string {
  return text.replace(/"updatedAt": "[^"]*"/, '"updatedAt": "-"');
}

/** Plain-data view of a plan (CPU closures drop out; typed arrays become index maps). */
function planJson(plan: unknown): unknown {
  return JSON.parse(JSON.stringify(plan));
}

function snapshot(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const cases: [string, GraphDoc][] = [
    ['default', defaultGraphDoc()],
    ['busy', busyDoc()],
    ['turned', turnedDoc()],
  ];
  for (const [name, doc] of cases) {
    const text = stripUpdatedAt(serializeGraphDoc(doc, null, CREATED));
    const parsed = parseGraphDoc(text, SRC);
    out[name] = {
      text,
      reserialized: stripUpdatedAt(serializeGraphDoc(parsed.graph, null, CREATED)),
      plan: planJson(buildPlan(doc)),
      planWithDims: planJson(buildPlan(parsed.graph, { srcWidth: SRC.width, srcHeight: SRC.height })),
    };
  }
  return out;
}

describe('zero perspective changes nothing (spec item 2)', () => {
  it('matches the plans and bytes captured before perspective existed', () => {
    const now = snapshot();
    if (process.env.SILVERBOX_UPDATE_PERSPECTIVE_FIXTURE === '1') {
      writeFileSync(FIXTURE, JSON.stringify(now, null, 2) + '\n');
    }
    const expected = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
    expect(now).toEqual(expected);
  });
});
