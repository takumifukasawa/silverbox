/**
 * Photo switches with work in flight: an edit, a save or a look-file change
 * that belongs to one photo must never land in another one. While a photo
 * loads, `imagePath` already names it but the open document (graph, look
 * path, sidecar fields) is still the previous photo's. Every load and every
 * look read here is held and released by hand, so the order is fixed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreparedImage } from '../engine/decoder/decodeWorker';
import { DEFAULT_SETTINGS } from '../../../shared/ipc';
import { defaultGraphDoc, DEVELOP_KIND, parseGraphDoc, serializeGraphDoc, type GraphDoc } from '../engine/graph/graphDoc';
import { serializePreset } from '../engine/graph/presetDoc';
import { listSnapshots } from '../engine/graph/snapshots';
import { emptyUndoStackState } from './undoStack';

/** Held loads/reads by path; a path that is not held resolves at once. */
const held = new Map<string, Array<() => void>>();
const hold = (key: string): void => void held.set(key, []);
/** Let everything waiting on `key` go on, and stop holding it. */
const release = (key: string): void => {
  const waiting = held.get(key) ?? [];
  held.delete(key);
  for (const go of waiting) go();
};
const gate = (key: string): Promise<void> => {
  const waiting = held.get(key);
  return waiting ? new Promise((go) => waiting.push(go)) : Promise.resolve();
};

vi.mock('../engine/decoder/imageLoader', () => ({
  loadImage: async (): Promise<PreparedImage> =>
    ({ data: new Float32Array(4), width: 1, height: 1, fullWidth: 1, fullHeight: 1, flip: 0, decodeMs: 0, capture: { cameraModel: 'CAM' } }) as unknown as PreparedImage,
}));

const files = new Map<string, string>();
const manifests = new Map<string, string>();
const broken = new Set<string>();

(globalThis as unknown as { window: unknown }).window = {
  silverbox: new Proxy(
    {
      testFlags: { isTest: true, lensProfileAutoDefault: false, baseCurveDefault: false, forceDefaults: false, projectDirOverride: '/p1' },
      settingsGet: async () => DEFAULT_SETTINGS,
      readFile: async (p: string) => {
        await gate(`photo:${p}`);
        if (broken.has(p)) throw new Error('cannot read');
        return new ArrayBuffer(8);
      },
      // the content is what the file held when the read STARTED
      readSidecar: async (p: string) => {
        const text = files.get(p) ?? null;
        await gate(`look:${p}`);
        return text;
      },
      writeSidecar: async (p: string, content: string) => {
        await gate(`write:${p}`);
        files.set(p, content);
      },
      readProjectManifest: async (dir: string) => manifests.get(dir) ?? null,
      projectPhotosStatus: async (_dir: string, photos: { path: string }[]) => {
        await gate('playlist');
        return photos.map((p) => ({ ...p, missing: false }));
      },
      fingerprintFile: async (p: string) => `fp:${p}`,
      sharedLooksList: async () => [],
      repairSheetsList: async () => [],
      presetsList: async () => [],
      presetRead: async () => {
        await gate('preset');
        return presetText;
      },
    } as Record<string, unknown>,
    { get: (t, k: string) => (k in t ? t[k] : async () => undefined) }
  ),
};

// the render worker's stand-in: opening a photo mirrors its shader/profile state there
(globalThis as unknown as { Worker: unknown }).Worker = class {
  postMessage(): void {}
};

// imported after the stubs: the module reads window.silverbox when it loads
const { useAppStore } = await import('./appStore');

const A = '/photos/a.jpg';
const B = '/photos/b.jpg';
const C = '/photos/c.jpg';
const look = (p: string, dir = '/p1'): string => `${dir}/looks/${p.split('/').pop()}.json`;
const st = () => useAppStore.getState();
const graphWithEv = (ev: number) => {
  const g = structuredClone(defaultGraphDoc());
  g.nodes.find((n) => n.kind === DEVELOP_KIND)!.develop!.basic.ev = ev;
  return g;
};
const presetText: string = serializePreset('P', graphWithEv(7), '2026-12-24T00:00:00.000Z', undefined, ['basic-tone']);
const lookText = (p: string, ev: number): string =>
  serializeGraphDoc(graphWithEv(ev), { fileName: p.split('/').pop()!, cameraModel: 'CAM', kind: 'jpg' }, '2026-12-24T00:00:00.000Z', undefined, 0, p, `fp:${p}`);
const evOf = (g: GraphDoc) => g.nodes.find((n) => n.kind === DEVELOP_KIND)?.develop?.basic.ev;
const openEv = () => evOf(st().graph);
const disk = (p: string, dir = '/p1') => parseGraphDoc(files.get(look(p, dir))!);
const diskEv = (p: string, dir = '/p1') => evOf(disk(p, dir).graph);
const setEv = (ev: number) => st().updateNodeParam('dev', 'basic.ev', ev);
/** Let every promise that is not held run to its end. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const open = (p: string) => st().openImageByPath(p, { keepFolderContext: true });

beforeEach(async () => {
  for (const key of [...held.keys()]) release(key);
  await settle();
  await st().newProject();
  await settle();
  files.clear();
  manifests.clear();
  broken.clear();
  for (const [i, p] of [A, B, C].entries()) files.set(look(p), lookText(p, i + 1)); // ev: A 1, B 2, C 3
  useAppStore.setState({
    settings: { ...DEFAULT_SETTINGS, autosaveSidecar: true },
    project: { dir: '/p1', name: 'P1', photos: [A, B, C].map((p) => ({ path: p, look: `${p.split('/').pop()}.json` })), unknown: null },
    folderDir: '/p1',
    undoStack: emptyUndoStackState(),
  });
  await open(A);
  await settle();
  expect(openEv()).toBe(1);
});

describe('look-file change notices around a photo switch', () => {
  it("(a) A's notice arriving while B loads never puts A into B, even when its read ends after B opened", async () => {
    hold(`photo:${B}`);
    const opening = open(B);
    files.set(look(A), lookText(A, 9)); // any text other than the one last read
    hold(`look:${look(A)}`);
    const notice = st().handleExternalSidecarChange();
    await settle();
    release(`photo:${B}`);
    await opening;
    release(`look:${look(A)}`);
    await notice;
    await settle();
    expect(st().imagePath).toBe(B);
    expect(openEv()).toBe(2);
    expect(diskEv(B)).toBe(2);
    expect(st().undoStack.undo).toHaveLength(0);
  });

  it('(a) the same holds for the Reload button and Show diff', async () => {
    hold(`photo:${B}`);
    const opening = open(B);
    hold(`look:${look(A)}`);
    const pending = [st().reloadSidecarNow(), st().showSidecarDiff()];
    await settle();
    release(`photo:${B}`);
    await opening;
    release(`look:${look(A)}`);
    await Promise.all(pending);
    expect(openEv()).toBe(2);
    expect(st().sidecarDiffDialog).toBeNull();
  });

  it('(d) a real outside change of the open photo is taken in', async () => {
    files.set(look(A), lookText(A, 5));
    await st().handleExternalSidecarChange();
    expect(openEv()).toBe(5);
    expect(st().undoStack.undo).toHaveLength(1);
  });

  it('(d) also when it arrives while the same photo is being read again', async () => {
    hold(`look:${look(A)}`);
    const reopening = open(A); // reads the old text
    await settle();
    files.set(look(A), lookText(A, 5));
    const notice = st().handleExternalSidecarChange();
    await settle();
    release(`look:${look(A)}`);
    await Promise.all([reopening, notice]);
    await settle();
    expect(openEv()).toBe(5);
  });

  it('a read that started before our own save does not bring the old text back', async () => {
    hold(`look:${look(A)}`);
    files.set(look(A), lookText(A, 5));
    const notice = st().handleExternalSidecarChange(); // reads ev 5
    await settle();
    setEv(6);
    await st().saveGraph();
    release(`look:${look(A)}`);
    await notice;
    expect(openEv()).toBe(6);
    expect(diskEv(A)).toBe(6);
  });
});

describe('unsaved edits across a photo switch', () => {
  const expectOwn = (p: string, ev: number): void => {
    const doc = disk(p);
    expect({ ev: evOf(doc.graph), photo: doc.photo, fp: doc.fingerprint, source: doc.source }).toEqual({
      ev,
      photo: p,
      fp: `fp:${p}`,
      source: { fileName: p.split('/').pop(), cameraModel: 'CAM', kind: 'jpg' },
    });
  };

  it('(b) A → B → C right after an edit: the edit is in A, under its own name, and nowhere else', async () => {
    setEv(4);
    hold(`photo:${B}`);
    const openingB = open(B);
    const openingC = open(C);
    release(`photo:${B}`);
    await Promise.all([openingB, openingC]);
    await settle();
    expect(st().imagePath).toBe(C);
    expectOwn(A, 4);
    expectOwn(B, 2);
    expectOwn(C, 3);
  });

  it('(b) an edit made while B loads is saved to A when B opens, and its undo goes to A', async () => {
    hold(`photo:${B}`);
    const opening = open(B);
    setEv(4);
    release(`photo:${B}`);
    await opening;
    await settle();
    expectOwn(A, 4);
    expectOwn(B, 2);
    expect(openEv()).toBe(2);
    expect(st().graphDirty).toBe(false);
    await st().undo();
    await settle();
    expect(st().imagePath).toBe(A);
    expect(openEv()).toBe(1);
  });

  it("A → B → A while A's save is still being written shows the edit", async () => {
    setEv(4);
    hold(`write:${look(A)}`);
    void open(B);
    const back = open(A);
    await settle();
    release(`write:${look(A)}`);
    await back;
    await settle();
    expect(openEv()).toBe(4);
    expectOwn(A, 4);
  });

  it('(c) a save after B failed to load writes A, under its own name', async () => {
    broken.add(B);
    await open(B);
    expect(st().imageStatus).toBe('error');
    setEv(4);
    await st().saveGraph();
    expectOwn(A, 4);
    expectOwn(B, 2);
    // and an edit left unsaved there survives a second try at B
    setEv(6);
    broken.delete(B);
    await open(B);
    await settle();
    expectOwn(A, 6);
    expect(openEv()).toBe(2);
  });

  it('reopening the same photo still discards its unsaved edit', async () => {
    setEv(4);
    await open(A);
    await settle();
    expect(openEv()).toBe(1);
    expectOwn(A, 1);
  });

  it('a preset whose file is read across the switch is not applied to the next photo', async () => {
    hold('preset');
    const applying = st().applyPreset('p');
    await open(B);
    release('preset');
    await applying;
    expect(openEv()).toBe(2);
  });

  it('nor is the open-photo part of a preset applied to a selection', async () => {
    useAppStore.setState({ filmstripSelection: [C] });
    hold('preset');
    const applying = st().applyPresetToSelection('p');
    await open(B);
    release('preset');
    await applying;
    await settle();
    expect(openEv()).toBe(2);
    expect([A, B, C].map((p) => diskEv(p))).toEqual([1, 2, 7]);
    expect(st().undoStack.undo.at(-1)).toMatchObject({ kind: 'sync', targets: [C] });
  });

  it('a snapshot saved right before A → B → C is in A only; none can be saved while a photo loads', async () => {
    expect(st().saveSnapshot('mine')).toEqual({ ok: true });
    hold(`photo:${B}`);
    const openingB = open(B);
    expect(st().saveSnapshot('late').ok).toBe(false);
    const openingC = open(C);
    release(`photo:${B}`);
    await Promise.all([openingB, openingC]);
    await settle();
    const names = (p: string) => listSnapshots(disk(p).unknown).map((snap) => snap.name);
    expect([names(A), names(B), names(C)]).toEqual([['mine'], [], []]);
    expect(listSnapshots(st().sidecarUnknownFields)).toEqual([]);
  });

  it("the profile file a snapshot of A names, read across the switch, does not touch B's profile state", async () => {
    const g = graphWithEv(1);
    Object.assign(g.nodes.find((n) => n.kind === DEVELOP_KIND)!.develop!.profile, { source: 'dcp', dcpPath: '/a.dcp' });
    useAppStore.setState({ graph: g });
    st().saveSnapshot('dcp');
    useAppStore.setState({ graph: graphWithEv(1) });
    hold('photo:/a.dcp');
    broken.add('/a.dcp');
    expect(st().applySnapshot(0)).toEqual({ ok: true });
    expect(st().dcpProfileStatus).toBe('loading');
    await open(B);
    release('photo:/a.dcp');
    await settle();
    expect(st().imagePath).toBe(B);
    expect(st().dcpProfileStatus).toBe('idle');
  });
});

describe('project switch', () => {
  const D = '/photos/d.jpg';
  beforeEach(() => {
    const photos = [
      { path: A, look: 'a.jpg.json' },
      { path: D, look: 'd.jpg.json' },
    ];
    manifests.set('/p2', JSON.stringify({ schemaVersion: 1, name: 'P2', photos }));
    files.set(look(A, '/p2'), lookText(A, 21));
    files.set(look(D, '/p2'), lookText(D, 24));
  });

  it("an edit made after the project changed but before its photo opens stays in the old project's look", async () => {
    hold('playlist');
    const switching = st().openProjectByPath('/p2');
    await settle();
    expect(st().project?.dir).toBe('/p2');
    setEv(4);
    release('playlist');
    await switching;
    await settle();
    expect(diskEv(A)).toBe(4);
    expect(diskEv(A, '/p2')).toBe(21);
    expect(openEv()).toBe(21);
    expect(st().currentLookPath).toBe(look(A, '/p2'));
  });

  it('a photo still loading when the project changes neither opens nor joins the new playlist', async () => {
    hold(`photo:${B}`);
    const openingB = open(B);
    hold('playlist');
    const switching = st().openProjectByPath('/p2');
    await settle();
    release(`photo:${B}`);
    await settle();
    release('playlist');
    await Promise.all([openingB, switching]);
    await settle();
    expect(st().project?.dir).toBe('/p2');
    expect(st().project?.photos.map((p) => p.path)).toEqual([A, D]);
    expect(openEv()).toBe(21);
  });
});
