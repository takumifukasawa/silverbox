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
const failWrites = new Set<string>();
const sharedLooks = new Map<string, string>();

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
        if (failWrites.has(p)) throw new Error('disk full');
        files.set(p, content);
      },
      readProjectManifest: async (dir: string) => manifests.get(dir) ?? null,
      projectPhotosStatus: async (_dir: string, photos: { path: string }[]) => {
        await gate('playlist');
        return photos.map((p) => ({ ...p, missing: false }));
      },
      fingerprintFile: async (p: string) => `fp:${p}`,
      moveProjectFiles: async (src: string, dest: string, names: string[]) => {
        for (const name of names) {
          const text = files.get(`${src}/looks/${name}`);
          files.delete(`${src}/looks/${name}`);
          if (text !== undefined) files.set(`${dest}/looks/${name}`, text);
        }
        await gate('move'); // the files are moved, the answer is still on its way
        return { moved: names.length, missingLook: 0, failed: [] };
      },
      sharedLooksList: async () => [],
      sharedLookRead: async (_dir: string, slug: string) => {
        await gate('shared');
        return sharedLooks.get(slug) ?? null;
      },
      sharedLookWrite: async (_dir: string, slug: string, content: string) => {
        await gate('shared-write');
        sharedLooks.set(slug, content);
      },
      sharedLookDelete: async (_dir: string, slug: string) => void sharedLooks.delete(slug),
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
const { externalCommandDocKey, useAppStore } = await import('./appStore');
const { confirmExternalCommand, isExternalConfirmed } = await import('../engine/graph/externalNodeRunner');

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
  failWrites.clear();
  for (const key of [...held.keys()]) release(key);
  await settle();
  await st().newProject();
  await settle();
  files.clear();
  manifests.clear();
  broken.clear();
  sharedLooks.clear();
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

/** Start opening `p` and leave it loading; `finish` lets the load end. */
const openHeld = async (p: string): Promise<{ finish: () => Promise<void> }> => {
  hold(`photo:${p}`);
  const opening = open(p);
  await settle();
  expect(st().imageStatus).toBe('loading');
  return {
    finish: async () => {
      release(`photo:${p}`);
      await opening;
      await settle();
    },
  };
};
const playlist = () => st().project?.photos.map((p) => p.path);

describe('a pending edit that cannot be written', () => {
  const expectBackOnA = (): void => {
    expect(st()).toMatchObject({ imageStatus: 'ready', imagePath: A, fileName: 'a.jpg', graphDirty: true });
    expect(st().project?.dir).toBe('/p1');
    expect(openEv()).toBe(5);
    expect(st().projectNotice).toMatchObject({ kind: 'error', message: expect.stringMatching(/a\.jpg.*disk full/) });
  };

  it.each([
    ['New project', () => st().newProject()],
    ['opening another project', () => st().openProjectByPath('/p2')],
  ])('%s while B loads: the project stays, with A and its edit open again', async (_name, act) => {
    manifests.set('/p2', JSON.stringify({ schemaVersion: 1, name: 'P2', photos: [] }));
    const b = await openHeld(B);
    setEv(5);
    failWrites.add(look(A));
    await act();
    await b.finish();
    expectBackOnA();
    // and it goes through once the file can be written
    failWrites.clear();
    await act();
    await settle();
    expect(diskEv(A)).toBe(5);
    expect(st().project?.dir).not.toBe('/p1');
  });

  it('removing every photo keeps the unsaved one open', async () => {
    setEv(5);
    failWrites.add(look(A));
    await st().removeFromProject([A, B, C]);
    expectBackOnA();
  });

  it('a photo switch says so, and later saves of that look still run', async () => {
    setEv(5);
    failWrites.add(look(A));
    await open(B);
    await settle();
    expect(st().imagePath).toBe(B);
    expect(st().projectNotice).toMatchObject({ kind: 'error', message: expect.stringMatching(/a\.jpg.*disk full/) });
    failWrites.clear();
    await st().setRating(3, look(A));
    expect(disk(A).rating).toBe(3);
  });

  it('a failed save does not stop the one queued behind it', async () => {
    failWrites.add(look(A));
    hold(`write:${look(A)}`);
    setEv(5);
    const first = st().saveGraph().catch((err: Error) => err.message);
    await settle();
    setEv(6);
    const second = st().saveGraph();
    release(`write:${look(A)}`);
    // the first write has failed by the time the second one starts
    void first.then(() => failWrites.clear());
    expect(await first).toBe('disk full');
    await second.catch(() => undefined);
    await st().saveGraph();
    expect(diskEv(A)).toBe(6);
    expect(st().graphDirty).toBe(false);
  });
});

describe('photos taken off the list while one loads', () => {
  it('all of them: the load does not finish later or put its photo back', async () => {
    const b = await openHeld(B);
    await st().removeFromProject([A, B, C]);
    expect(st().imageStatus).toBe('idle');
    await b.finish();
    expect(st()).toMatchObject({ imageStatus: 'idle', imagePath: null });
    expect(playlist()).toEqual([]);
  });

  it('all of them, by redo', async () => {
    await st().removeFromProject([A, B, C]);
    await st().undo();
    await settle();
    const b = await openHeld(B);
    await st().redo();
    await b.finish();
    expect(st()).toMatchObject({ imageStatus: 'idle', imagePath: null });
    expect(playlist()).toEqual([]);
  });

  it('only the loading one: a neighbour opens and it stays off', async () => {
    await st().refreshPlaylistStatus();
    const b = await openHeld(B);
    await st().removeFromProject([B]);
    await b.finish();
    expect(st()).toMatchObject({ imageStatus: 'ready', imagePath: C });
    expect(playlist()).toEqual([A, C]);
  });

  it('another one, after the loading photo looked the list up: it stays off', async () => {
    hold(`look:${look(B)}`);
    const opening = open(B);
    await settle();
    await st().removeFromProject([C]);
    release(`look:${look(B)}`);
    await opening;
    await settle();
    expect(st().imagePath).toBe(B);
    expect(playlist()).toEqual([A, B]);
  });
});

describe('direct look-file writes take their turn with the saves', () => {
  /** A and C follow the shared look 's', which leaves their exposure alone. */
  const linkBoth = async (): Promise<void> => {
    sharedLooks.set('s', serializePreset('S', graphWithEv(0), '2026-12-24T00:00:00.000Z', undefined, ['curves']));
    for (const [p, ev] of [[A, 1], [C, 3]] as const) {
      const g = graphWithEv(ev);
      g.nodes.find((n) => n.kind === DEVELOP_KIND)!.link = { look: 's', follows: ['curves'], materializedFrom: 'old' };
      files.set(look(p), serializeGraphDoc(g, null, null, undefined, 0, p, `fp:${p}`));
    }
    await open(A);
    await settle();
  };
  const linkOf = (p: string) => disk(p).graph.nodes.find((n) => n.kind === DEVELOP_KIND)?.link;

  it.each([
    ['publish', () => st().publishToSharedLook(['curves'])],
    ['delete', () => st().deleteSharedLook('s')],
  ] as const)('%s across a switch keeps the edit the switch is still writing', async (name, act) => {
    await linkBoth();
    const linked = linkOf(A)?.materializedFrom;
    hold('shared'); // the action waits for the shared look until B is open
    const acting = act();
    const b = await openHeld(B);
    setEv(4);
    hold(`write:${look(A)}`);
    await b.finish(); // A's edit is being written now
    release('shared');
    await settle();
    release(`write:${look(A)}`);
    await acting;
    await settle();
    expect(diskEv(A)).toBe(4);
    if (name === 'publish') expect(linkOf(A)?.materializedFrom).not.toBe(linked);
    else expect([A, C].map(linkOf)).toEqual([undefined, undefined]);
  });

  it('publish and delete with the photo open finish (no save waits for itself)', async () => {
    await linkBoth();
    await st().publishToSharedLook(['curves']);
    expect(linkOf(A)?.materializedFrom).toBe(linkOf(C)?.materializedFrom);
    await st().deleteSharedLook('s');
    await st().undo();
    await settle();
    expect([A, C].map((p) => linkOf(p)?.look)).toEqual(['s', 's']);
    expect([A, C].map((p) => diskEv(p))).toEqual([1, 3]);
  });

  it('a rating and a flag given together both land', async () => {
    await Promise.all([st().setRating(4, look(C)), st().setFlag(look(C), 'pick')]);
    expect(disk(C)).toMatchObject({ rating: 4, flag: 'pick' });
  });

  it('a preset for a selection keeps a rating still being written', async () => {
    useAppStore.setState({ filmstripSelection: [B, C] });
    hold(`write:${look(C)}`);
    const rating = st().setRating(4, look(C));
    const applying = st().applyPresetToSelection('p');
    await settle();
    release(`write:${look(C)}`);
    await Promise.all([rating, applying]);
    expect({ rating: disk(C).rating, ev: diskEv(C) }).toEqual({ rating: 4, ev: 7 });
    // its undo, over all three files, too
    hold(`write:${look(C)}`);
    const flag = st().setFlag(look(C), 'pick');
    const undoing = st().undo();
    await settle();
    release(`write:${look(C)}`);
    await Promise.all([flag, undoing]);
    expect({ flag: disk(C).flag, ev: diskEv(C) }).toEqual({ flag: 'pick', ev: 3 });
  });
});

describe('profile status and shared looks when an action is cut short', () => {
  const loadDcp = (): void => {
    const g = graphWithEv(1);
    Object.assign(g.nodes.find((n) => n.kind === DEVELOP_KIND)!.develop!.profile, { source: 'dcp', dcpPath: '/a.dcp' });
    useAppStore.setState({ graph: g });
    hold('photo:/a.dcp');
    broken.add('/a.dcp');
    void st().refreshDcpProfile();
    expect(st().dcpProfileStatus).toBe('loading');
  };

  it('closing the photo resets both statuses', async () => {
    loadDcp();
    useAppStore.setState({ acrLookStatus: 'loading' });
    await st().newProject();
    release('photo:/a.dcp');
    await settle();
    expect(st()).toMatchObject({ dcpProfileStatus: 'idle', acrLookStatus: 'idle' });
  });

  it('a new home for the same look takes the result in', async () => {
    loadDcp();
    await st().saveQuickProjectAs('/dest');
    release('photo:/a.dcp');
    await settle();
    expect(st()).toMatchObject({ currentLookPath: look(A, '/dest'), dcpProfileStatus: 'error', dcpProfileError: 'cannot read' });
  });

  it('createSharedLook says when its photo was left behind', async () => {
    hold('shared-write');
    const creating = st().createSharedLook('Mine', ['basic-tone']);
    await settle();
    await open(B);
    release('shared-write');
    await creating;
    expect(sharedLooks.size).toBe(1);
    expect(st().projectNotice).toMatchObject({ kind: 'error', message: expect.stringMatching(/"Mine".*not linked/) });
    expect(st().graph.nodes.some((n) => n.link)).toBe(false);
  });

  it('a confirmed external command is recorded for the photo whose graph holds it', async () => {
    const b = await openHeld(B);
    useAppStore.setState({ renderer: {} as never, externalNodeNeedsConfirm: { ext: 'tool {in} {out}' } });
    st().confirmExternalNode('ext');
    useAppStore.setState({ renderer: null });
    await b.finish();
    expect([A, B].map((p) => isExternalConfirmed(p, 'tool {in} {out}'))).toEqual([true, false]);
  });

  it('a command confirmed for the loading photo does not run for the graph still open', async () => {
    confirmExternalCommand(B, 'only-b');
    const b = await openHeld(B);
    expect(isExternalConfirmed(externalCommandDocKey(st()), 'only-b')).toBe(false);
    await b.finish();
    expect(isExternalConfirmed(externalCommandDocKey(st()), 'only-b')).toBe(true);
  });
});

describe('batch undo / redo while another photo loads', () => {
  it('the open document follows its own file, and its unsaved state does not bring the old look back', async () => {
    useAppStore.setState({ filmstripSelection: [C] });
    await st().applyPresetToSelection('p');
    await settle();
    expect([A, B, C].map((p) => diskEv(p))).toEqual([7, 2, 7]);
    let b = await openHeld(B);
    useAppStore.setState({ graphDirty: true });
    await st().undo();
    expect(openEv()).toBe(1);
    await b.finish();
    expect(st().imagePath).toBe(B);
    expect([A, B, C].map((p) => diskEv(p))).toEqual([1, 2, 3]);

    await open(A);
    b = await openHeld(B);
    useAppStore.setState({ graphDirty: true });
    await st().redo();
    expect(openEv()).toBe(7);
    await b.finish();
    expect([A, B, C].map((p) => diskEv(p))).toEqual([7, 2, 7]);
  });
});

describe('saving the Quick project somewhere else', () => {
  it('writes the pending edit first, and waits for a save under way', async () => {
    hold(`write:${look(A)}`);
    setEv(4);
    const saving = st().saveGraph();
    setEv(5);
    const moving = st().saveQuickProjectAs('/dest');
    await settle();
    expect(files.has(look(A, '/dest'))).toBe(false);
    release(`write:${look(A)}`);
    await Promise.all([saving, moving]);
    expect(diskEv(A, '/dest')).toBe(5);
    expect(files.has(look(A))).toBe(false);
    expect(st().graphDirty).toBe(false);
  });

  it('an edit saved during the move lands in the new place', async () => {
    hold('move');
    const moving = st().saveQuickProjectAs('/dest');
    await settle();
    setEv(5);
    const saving = st().saveGraph();
    await settle();
    release('move');
    await Promise.all([moving, saving]);
    expect(diskEv(A, '/dest')).toBe(5);
    expect(files.has(look(A))).toBe(false);
  });

  it('does not move anything when the edit cannot be written', async () => {
    setEv(5);
    failWrites.add(look(A));
    expect(await st().saveQuickProjectAs('/dest')).toMatchObject({ ok: false, message: expect.stringContaining('disk full') });
    expect(st().project?.dir).toBe('/p1');
    expect(files.has(look(B))).toBe(true);
    failWrites.clear();
    await st().saveGraph(); // saves are not held any more
    expect(diskEv(A)).toBe(5);
  });

  it('a photo loading meanwhile opens from the new place', async () => {
    hold(`look:${look(B)}`);
    const opening = open(B);
    await settle();
    await st().saveQuickProjectAs('/dest');
    release(`look:${look(B)}`);
    await opening;
    await settle();
    expect(st()).toMatchObject({ imageStatus: 'ready', imagePath: B, currentLookPath: look(B, '/dest') });
    expect(st().project?.dir).toBe('/dest');
    expect(openEv()).toBe(2);
  });
});

describe('what a switch does not save', () => {
  it('autosave off: edits made before and during the load are discarded', async () => {
    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, autosaveSidecar: false } });
    setEv(4);
    const b = await openHeld(B);
    setEv(5);
    await b.finish();
    expect([A, B].map((p) => diskEv(p))).toEqual([1, 2]);
    expect(openEv()).toBe(2);
  });

  it('an unsupported file leaves the photo and its edits savable under its own name', async () => {
    await open('/photos/x.txt');
    expect(st().imageStatus).toBe('error');
    setEv(4);
    await st().saveGraph();
    expect({ ev: diskEv(A), photo: disk(A).photo }).toEqual({ ev: 4, photo: A });
    expect(files.has(look('/photos/x.txt'))).toBe(false);
  });
});

describe('a project switch overtaken by a change of its own list', () => {
  it('does not leave the photo it stopped loading for ever', async () => {
    const D = '/photos/d.jpg';
    manifests.set('/p2', JSON.stringify({ schemaVersion: 1, name: 'P2', photos: [{ path: A, look: 'a.jpg.json' }, { path: D, look: 'd.jpg.json' }] }));
    const b = await openHeld(B);
    hold('playlist');
    const switching = st().openProjectByPath('/p2');
    await settle();
    const removing = st().removeFromProject([D]);
    release('playlist');
    await Promise.all([switching, removing]);
    await b.finish();
    expect(st().imageStatus).not.toBe('loading');
    expect(playlist()).toEqual([A]);
  });
});

// docs/spec/i18n.md L3
describe('what these say in Japanese', () => {
  // the language follows the settings (the outer beforeEach puts them back)
  beforeEach(() => useAppStore.setState((s) => ({ settings: { ...s.settings, language: 'ja' as const } })));
  const notice = () => st().projectNotice?.message;

  it('an edit that could not be saved at a switch', async () => {
    setEv(5);
    failWrites.add(look(A));
    await open(B);
    await settle();
    expect(notice()).toBe('a.jpg の編集を保存できませんでした: disk full');
  });

  it('an open that was stopped with no photo to go back to', async () => {
    broken.add(B);
    await open(B);
    const c = await openHeld(C);
    setEv(5);
    failWrites.add(look(A));
    // the failed photo left no picture: only the edit of A is still in memory
    useAppStore.setState({ image: null });
    await st().newProject();
    await c.finish();
    expect(st()).toMatchObject({ imageStatus: 'error', imageError: 'この写真を開く処理が途中で止まりました' });
  });

  it('a project that was not moved', async () => {
    setEv(5);
    failWrites.add(look(A));
    expect(await st().saveQuickProjectAs('/dest')).toEqual({
      ok: false,
      message: '開いている写真の編集を保存できないため、プロジェクトを保存していません: disk full',
    });
  });

  it('a shared look its photo is not linked to', async () => {
    hold('shared-write');
    const creating = st().createSharedLook('Mine', ['basic-tone']);
    await settle();
    await open(B);
    release('shared-write');
    await creating;
    expect(notice()).toBe('共通ルック「Mine」を作成しましたが、途中で別の写真が開かれたため、a.jpg はリンクしていません');

    const { graph } = st();
    const [input, output] = ['input', 'output'].map((kind) => graph.nodes.find((n) => n.kind === kind)!);
    useAppStore.setState({ graph: { ...graph, nodes: [input!, output!], edges: [{ id: 'e', source: input!.id, target: output!.id }] } });
    await st().createSharedLook('Other', ['basic-tone']);
    expect(notice()).toBe('共通ルック「Other」を作成しましたが、アクティブな出力に現像のノードがないため、この写真はリンクしていません');
  });
});
