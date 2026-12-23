/**
 * The look-file guard (lookFileError, nodeEdits.ts) on the apply paths: an
 * apply whose result parseGraphDoc would reject must neither write that
 * photo's look file nor replace the open document; the photo is left
 * untouched, gets no undo entry and is counted in the notice. The case used
 * is the graft limitation graftStructuralFamily (presetFamilies.ts)
 * documents: a look that inserts a custom node right before the output,
 * applied to a photo that already has spots there (the output would get two
 * inputs).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from './appStore';
import { graphError, lookFileError } from './nodeEdits';
import { defaultGraphDoc, parseGraphDoc, serializeGraphDoc, type GraphDoc, type GraphNode } from '../engine/graph/graphDoc';
import { mergeScopedLook, ALL_FAMILY_IDS } from '../engine/graph/presetFamilies';
import { serializePreset } from '../engine/graph/presetDoc';
import { defaultSpotsParams, SPOTS_KIND } from '../engine/graph/spotsNode';
import type { PreparedImage } from '../engine/decoder/decodeWorker';
import { emptyUndoStackState } from './undoStack';

const pos = { x: 0, y: 0 };

/** default chain with `node` inserted between dev and out */
function withBeforeOut(node: GraphNode): GraphDoc {
  const g = defaultGraphDoc();
  return {
    ...g,
    nodes: [...g.nodes, node],
    edges: [
      { id: 'e0', source: 'in', target: 'dev' },
      { id: 'e1', source: 'dev', target: node.id },
      { id: 'e2', source: node.id, target: 'out' },
    ],
  };
}

const spotted = (): GraphDoc => withBeforeOut({ id: 'spots', kind: SPOTS_KIND, position: pos, spots: defaultSpotsParams() });
const LOOK = withBeforeOut({ id: 'x', kind: 'exposure', position: pos, params: { ev: 0.4 } });
const PRESET_TEXT = serializePreset('Lift', LOOK, '2026-12-23T00:00:00.000Z', undefined, ['basic-tone', 'custom-nodes']);

const files = new Map<string, string>();
const writes: string[] = [];

(globalThis as unknown as { window: unknown }).window = {
  silverbox: new Proxy(
    {
      testFlags: { isTest: false, lensProfileAutoDefault: false, baseCurveDefault: false, forceDefaults: false },
      presetRead: async () => PRESET_TEXT,
      readSidecar: async (p: string) => files.get(p) ?? null,
      writeSidecar: async (p: string, content: string) => {
        writes.push(p);
        files.set(p, content);
      },
      projectPhotosStatus: async () => [],
    } as Record<string, unknown>,
    { get: (t, k: string) => (k in t ? t[k] : async () => undefined) }
  ),
};

const fakeImage: PreparedImage = { data: new Float32Array(4), width: 1, height: 1, fullWidth: 1, fullHeight: 1, flip: 0, decodeMs: 0 };

describe('lookFileError', () => {
  it("rejects the graft limitation's result (a target with another node where the look's new node sat)", () => {
    const merged = mergeScopedLook(spotted(), LOOK, new Set(ALL_FAMILY_IDS.filter((f) => f !== 'geometry')));
    expect(lookFileError(merged)).toMatch(/needs exactly one input/);
    expect(lookFileError(defaultGraphDoc())).toBeNull();
  });

  it('checks every output, not only the first', () => {
    const g = defaultGraphDoc();
    const broken: GraphDoc = {
      ...g,
      nodes: [...g.nodes, { id: 'out2', kind: 'output', position: pos }, { id: 'x', kind: 'exposure', position: pos, params: { ev: 0 } }],
      edges: [...g.edges, { id: 'c1', source: 'x', target: 'x' }, { id: 'c2', source: 'x', target: 'out2' }],
    };
    expect(graphError(broken)).toBeNull(); // the first output is fine
    expect(lookFileError(broken)).not.toBeNull();
    expect(() => parseGraphDoc(serializeGraphDoc(broken, null, null))).toThrow();
  });
});

describe('applyPresetToSelection — a photo whose result would not open again is left untouched', () => {
  const dir = '/proj';
  beforeEach(() => {
    files.clear();
    writes.length = 0;
    files.set(`${dir}/looks/ok.json`, serializeGraphDoc(defaultGraphDoc(), null, null));
    files.set(`${dir}/looks/bad.json`, serializeGraphDoc(spotted(), null, null));
    useAppStore.setState({
      imageStatus: 'ready',
      image: fakeImage,
      fileName: 'p.jpg',
      imagePath: `${dir}/p.jpg`,
      currentLookPath: null,
      graph: spotted(),
      activeOutputId: null,
      undoStack: emptyUndoStackState(),
      graphDirty: false,
      projectNotice: null,
      project: {
        dir,
        name: 'p',
        photos: [
          { path: 'p.jpg', look: 'p.json' },
          { path: 'ok.jpg', look: 'ok.json' },
          { path: 'bad.jpg', look: 'bad.json' },
        ],
        unknown: null,
      } as never,
      filmstripSelection: [`${dir}/p.jpg`, `${dir}/ok.jpg`, `${dir}/bad.jpg`],
    });
  });

  it('writes only the photo that stays valid; the open photo and the bad one keep their graphs, no undo for them, counted as errors', async () => {
    const openBefore = useAppStore.getState().graph;
    const badBefore = files.get(`${dir}/looks/bad.json`);
    await useAppStore.getState().applyPresetToSelection('lift');
    const st = useAppStore.getState();
    expect(writes).toEqual([`${dir}/looks/ok.json`]);
    expect(files.get(`${dir}/looks/bad.json`)).toBe(badBefore);
    expect(parseGraphDoc(files.get(`${dir}/looks/ok.json`)!).graph.nodes.some((n) => n.id === 'x')).toBe(true);
    expect(st.graph).toBe(openBefore);
    const entry = st.undoStack.undo[st.undoStack.undo.length - 1] as { targets: string[] };
    expect(entry.targets).toEqual([`${dir}/ok.jpg`]);
    expect(st.projectNotice).toMatchObject({ kind: 'error' });
    expect((st.projectNotice as { message: string }).message).toMatch(/2 errors/);
  });

  it('the single-photo apply refuses the same result and keeps the open graph', async () => {
    useAppStore.setState({ filmstripSelection: [] });
    const openBefore = useAppStore.getState().graph;
    await useAppStore.getState().applyPresetToSelection('lift');
    const st = useAppStore.getState();
    expect(st.graph).toBe(openBefore);
    expect(st.undoStack.undo).toHaveLength(0);
    expect(st.projectNotice).toMatchObject({ kind: 'error' });
  });
});
