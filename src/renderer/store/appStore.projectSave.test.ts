/**
 * The project manifest reaches the disk whatever comes next: another project,
 * New project, the Quick project's move, a close of the window. Manifest
 * writes are held and released by hand, so the order is fixed; the 300 ms
 * debounce is real time.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreparedImage } from '../engine/decoder/decodeWorker';
import { DEFAULT_SETTINGS } from '../../../shared/ipc';
import { defaultGraphDoc, DEVELOP_KIND, parseGraphDoc, serializeGraphDoc } from '../engine/graph/graphDoc';
import { emptyUndoStackState } from './undoStack';

vi.mock('../engine/decoder/imageLoader', () => ({
  loadImage: async (): Promise<PreparedImage> =>
    ({ data: new Float32Array(4), width: 1, height: 1, fullWidth: 1, fullHeight: 1, flip: 0, decodeMs: 0, capture: { cameraModel: 'CAM' } }) as unknown as PreparedImage,
}));

const files = new Map<string, string>();
const manifests = new Map<string, string>();
/** Every manifest write in the order it was asked for. */
const writes: { dir: string; photos: string[] }[] = [];
/** Paths and directories that cannot be written. */
const failWrites = new Set<string>();
/** `holdFirst(key)`: the first write of `key` waits for `release(key)`, later ones do not. */
const held = new Map<string, { taken: boolean; go: () => void; wait: Promise<void> }>();
const holdFirst = (key: string): void => {
  let go!: () => void;
  const wait = new Promise<void>((r) => (go = r));
  held.set(key, { taken: false, go, wait });
};
const release = (key: string): void => held.get(key)?.go();
const gate = async (key: string): Promise<void> => {
  const h = held.get(key);
  if (!h || h.taken) return;
  h.taken = true;
  await h.wait;
};
const names = (text: string): string[] => (JSON.parse(text) as { photos: { path: string }[] }).photos.map((p) => p.path.split('/').pop()!);

/** What main was told: would a close have something to save? */
const reports: boolean[] = [];
/** Looks that moveProjectFiles leaves where they are. */
const failMoves = new Set<string>();

/** One file for every spelling of its path, as on a disk. */
const samePath = (p: string): string => p.replace(/\/+/g, '/').replace(/\/$/, '');

let projectDirOverride = '/p1';
(globalThis as unknown as { window: unknown }).window = {
  silverbox: new Proxy(
    {
      testFlags: {
        isTest: true,
        lensProfileAutoDefault: false,
        baseCurveDefault: false,
        forceDefaults: false,
        get projectDirOverride() {
          return projectDirOverride;
        },
      },
      settingsGet: async () => DEFAULT_SETTINGS,
      readFile: async () => new ArrayBuffer(8),
      readSidecar: async (p: string) => files.get(samePath(p)) ?? null,
      writeSidecar: async (p: string, content: string) => {
        await gate(p);
        if (failWrites.has(p)) throw new Error('disk full');
        files.set(samePath(p), content);
      },
      readProjectManifest: async (dir: string) => manifests.get(samePath(dir)) ?? null,
      writeProjectManifest: async (dir: string, content: string) => {
        writes.push({ dir, photos: names(content) });
        await gate(dir);
        if (failWrites.has(dir)) throw new Error('no such volume');
        manifests.set(samePath(dir), content);
      },
      projectPhotosStatus: async (_dir: string, photos: { path: string }[]) => photos.map((p) => ({ ...p, missing: false })),
      fingerprintFile: async (p: string) => `fp:${p}`,
      moveProjectFiles: async (src: string, dest: string, looks: string[]) => {
        await gate('move');
        const moved = looks.filter((name) => !failMoves.has(name));
        for (const name of moved) {
          const text = files.get(`${src}/looks/${name}`);
          files.delete(`${src}/looks/${name}`);
          if (text !== undefined) files.set(`${dest}/looks/${name}`, text);
        }
        return { moved: moved.length, missingLook: 0, failed: [...failMoves].map((name) => ({ name, message: 'busy' })) };
      },
      reportUnsavedWork: (unsaved: boolean) => void reports.push(unsaved),
      sharedLooksList: async () => [],
      repairSheetsList: async () => [],
      presetsList: async () => [],
    } as Record<string, unknown>,
    { get: (t, k: string) => (k in t ? t[k] : async () => undefined) }
  ),
};
(globalThis as unknown as { Worker: unknown }).Worker = class {
  postMessage(): void {}
};

// imported after the stubs: the module reads window.silverbox when it loads
const { useAppStore } = await import('./appStore');
const firstReport = reports[0];

const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((n) => `/photos/${n}.jpg`) as [string, string, string, string];
const row = (p: string) => ({ path: p, look: `${p.split('/').pop()}.json` });
const look = (p: string, dir = '/p1'): string => `${dir}/looks/${row(p).look}`;
const manifest = (name: string, photos: string[]): string => JSON.stringify({ schemaVersion: 1, name, photos: photos.map(row) });
const lookText = (p: string): string =>
  serializeGraphDoc(defaultGraphDoc(), { fileName: p.split('/').pop()!, cameraModel: 'CAM', kind: 'jpg' }, '2026-12-24T00:00:00.000Z', undefined, 0, p, `fp:${p}`);
const st = () => useAppStore.getState();
const onDisk = (dir: string) => names(manifests.get(dir)!);
const inMemory = () => st().project?.photos.map((p) => p.path.split('/').pop());
const notice = () => st().projectNotice;
const setEv = (ev: number) => st().updateNodeParam('dev', 'basic.ev', ev);
const openEvIs = (ev: number) => st().graph.nodes.some((n) => n.kind === DEVELOP_KIND && n.develop?.basic.ev === ev);
const diskEv = (p: string, dir = '/p1') =>
  parseGraphDoc(files.get(look(p, dir))!).graph.nodes.find((n) => n.kind === DEVELOP_KIND)?.develop?.basic.ev;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await sleep(0);
};
/** Longer than the manifest's 300 ms debounce. */
const debounce = () => sleep(360);

beforeEach(async () => {
  failWrites.clear();
  failMoves.clear();
  for (const key of held.keys()) release(key);
  held.clear();
  projectDirOverride = '/quick';
  await settle();
  await st().newProject();
  await debounce();
  files.clear();
  manifests.clear();
  manifests.set('/p1', manifest('P1', [A, B, C]));
  manifests.set('/p2', manifest('P2', [D]));
  for (const p of [A, B, C]) files.set(look(p), lookText(p));
  files.set(look(D, '/p2'), lookText(D));
  useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, autosaveSidecar: true }, undoStack: emptyUndoStackState() });
  await st().openProjectByPath('/p1');
  await debounce();
  writes.length = 0;
  useAppStore.setState({ projectNotice: null });
});

describe('a playlist change is saved whatever comes within its debounce', () => {
  it('opening another project', async () => {
    await st().removeFromProject([B]);
    await st().openProjectByPath('/p2');
    expect(onDisk('/p1')).toEqual(['a.jpg', 'c.jpg']);
    await debounce();
    expect(onDisk('/p1')).toEqual(['a.jpg', 'c.jpg']);
    expect(onDisk('/p2')).toEqual(['d.jpg']);
  });

  it('New project', async () => {
    await st().removeFromProject([B]);
    await st().newProject();
    expect(onDisk('/p1')).toEqual(['a.jpg', 'c.jpg']);
  });

  it('opening the same project again, also while its write is on the way', async () => {
    await st().removeFromProject([B]);
    await st().openProjectByPath('/p1');
    expect(inMemory()).toEqual(['a.jpg', 'c.jpg']);

    holdFirst('/p1');
    await st().removeFromProject([C]);
    await debounce(); // the write is under way
    const reopening = st().openProjectByPath('/p1');
    await settle();
    release('/p1');
    await reopening;
    expect(inMemory()).toEqual(['a.jpg']);
    await debounce();
    expect(onDisk('/p1')).toEqual(['a.jpg']);
  });

  it('the same directory, spelled with a slash at its end', async () => {
    await st().openProjectByPath('/p1/');
    expect(st().project?.dir).toBe('/p1');
    await st().removeFromProject([B]);
    await st().openProjectByPath('/p1');
    expect(inMemory()).toEqual(['a.jpg', 'c.jpg']);
    await st().removeFromProject([C]);
    await st().openProjectByPath('/p1//');
    await debounce();
    expect(onDisk('/p1')).toEqual(['a.jpg']);
  });
});

describe('the writes to one manifest', () => {
  it('run in order: the newest list is the one that stays', async () => {
    holdFirst('/p1');
    await st().removeFromProject([B]);
    await debounce();
    await st().removeFromProject([C]);
    await debounce();
    release('/p1');
    await settle();
    expect(onDisk('/p1')).toEqual(['a.jpg']);
  });

  it('several changes within the debounce make one write', async () => {
    await st().removeFromProject([B]);
    await st().removeFromProject([C]);
    await debounce();
    expect(writes).toEqual([{ dir: '/p1', photos: ['a.jpg'] }]);
  });

  it('an ordinary look save makes none', async () => {
    setEv(2);
    await st().saveGraph();
    await st().openImageByPath(B, { keepFolderContext: true });
    await debounce();
    expect(writes).toEqual([]);
  });

  it('opening a project makes one, after the debounce, and none once it was left', async () => {
    await st().openProjectByPath('/p2');
    expect(writes).toEqual([]);
    await debounce();
    expect(writes).toEqual([{ dir: '/p2', photos: ['d.jpg'] }]);
    await st().openProjectByPath('/p1');
    await st().openProjectByPath('/p2');
    await st().newProject();
    await debounce();
    expect(writes).toHaveLength(1);
  });
});

describe('saving the Quick project somewhere else', () => {
  beforeEach(() => {
    projectDirOverride = '/p1'; // the open project is the Quick one
  });

  it("a write already sent to the Quick project's manifest does not bring the photos back", async () => {
    holdFirst('/p1');
    await st().removeFromProject([B]);
    await debounce(); // the write is under way
    const moving = st().saveQuickProjectAs('/dest');
    await settle();
    release('/p1');
    expect(await moving).toEqual({ ok: true });
    await debounce();
    expect(onDisk('/p1')).toEqual([]);
    expect(onDisk('/dest')).toEqual(['a.jpg', 'c.jpg']);
  });

  it('says so when a manifest could not be written after the move', async () => {
    failWrites.add('/dest');
    await st().saveQuickProjectAs('/dest');
    expect(notice()).toMatchObject({ kind: 'error', message: expect.stringMatching(/dest.*no such volume/) });
    failWrites.clear();
    await st().newProject();
    expect(onDisk('/dest')).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
  });

  it('the photos that stayed behind are not lost when the Quick manifest could not be written', async () => {
    failWrites.add('/p1');
    failMoves.add(row(B).look);
    await st().saveQuickProjectAs('/dest');
    expect(onDisk('/dest')).toEqual(['a.jpg', 'c.jpg']);
    await st().openProjectByPath('/p1');
    expect(inMemory()).toEqual(['b.jpg']);
    failWrites.clear();
    await st().openProjectByPath('/p2'); // still counts as a change: leaving writes it
    expect(onDisk('/p1')).toEqual(['b.jpg']);
  });

  it('a photo added while the files move stays in the Quick project, with its look; one removed is in neither', async () => {
    holdFirst('move');
    const moving = st().saveQuickProjectAs('/dest');
    await settle();
    await st().openImageByPath(D);
    await st().removeFromProject([C]);
    setEv(3);
    release('move');
    await moving;
    await debounce();
    expect(onDisk('/dest')).toEqual(['a.jpg', 'b.jpg']);
    expect(onDisk('/p1')).toEqual(['d.jpg']);
    await st().saveGraph();
    expect(diskEv(D)).toBe(3);
    expect(files.has(look(D, '/dest'))).toBe(false);
  });
});

describe('a manifest that cannot be written', () => {
  beforeEach(() => {
    failWrites.add('/p1');
  });

  it('is reported, and written with the next change', async () => {
    await st().removeFromProject([B]);
    await debounce();
    expect(notice()).toMatchObject({ kind: 'error', message: expect.stringMatching(/P1.*no such volume/) });
    failWrites.clear();
    await st().removeFromProject([C]);
    await debounce();
    expect(onDisk('/p1')).toEqual(['a.jpg']);
  });

  it.each([
    ['New project', () => st().newProject()],
    ['opening another project', () => st().openProjectByPath('/p2')],
  ])('%s stays and says why; done again, it leaves', async (_name, act) => {
    await st().removeFromProject([B]);
    await act();
    expect(st().project?.dir).toBe('/p1');
    expect(inMemory()).toEqual(['a.jpg', 'c.jpg']);
    expect(st().imageStatus).toBe('ready');
    expect(notice()).toMatchObject({ kind: 'error', message: expect.stringMatching(/P1.*no such volume/) });
    await act();
    expect(st().project?.dir).not.toBe('/p1');
    // given up for good: nothing writes the list later
    failWrites.clear();
    writes.length = 0;
    await debounce();
    expect(writes.filter((w) => w.dir === '/p1')).toEqual([]);
  });

  it('a change made after the refusal is refused once more before it is given up', async () => {
    await st().removeFromProject([B]);
    await st().newProject();
    await st().removeFromProject([C]);
    await st().newProject();
    expect(st().project?.dir).toBe('/p1');
    await st().newProject();
    expect(st().project).toBeNull();
  });

  it('asking twice before the first answer is one try', async () => {
    await st().removeFromProject([B]);
    await Promise.all([st().newProject(), st().newProject()]);
    expect(st().project?.dir).toBe('/p1');
    await st().newProject();
    expect(st().project).toBeNull();
  });

  it('with the look of the open photo unwritable too: both are named, and the second try leaves', async () => {
    await st().removeFromProject([B]);
    setEv(5);
    failWrites.add(look(A));
    await st().newProject();
    expect(st().project?.dir).toBe('/p1');
    expect(notice()?.message).toMatch(/a\.jpg.*disk full/);
    expect(notice()?.message).toMatch(/P1.*no such volume/);
    await st().newProject();
    expect(st().project).toBeNull();
    expect(st().imageStatus).toBe('idle');
  });

  it('a project that was only opened does not hold anyone back', async () => {
    await st().openProjectByPath('/p1');
    await debounce();
    expect(notice()).toBeNull();
    await st().openProjectByPath('/p2');
    expect(st().project?.dir).toBe('/p2');
  });
});

describe('closing the window', () => {
  const close = () => st().saveBeforeClose();

  it('saves an edit, a rating, a flag and a snapshot made within the debounce, and the playlist', async () => {
    setEv(4);
    await st().setRating(3);
    await st().setFlag(look(A), 'pick');
    expect(st().saveSnapshot('S')).toEqual({ ok: true });
    await st().removeFromProject([B]);
    expect(await close()).toBe(true);
    const doc = parseGraphDoc(files.get(look(A))!);
    expect(diskEv(A)).toBe(4);
    expect(doc).toMatchObject({ rating: 3, flag: 'pick' });
    expect(files.get(look(A))).toContain('"S"');
    expect(onDisk('/p1')).toEqual(['a.jpg', 'c.jpg']);
    expect(st().graphDirty).toBe(false);
  });

  it('waits for saves under way: the open look, an edit made meanwhile, and other looks', async () => {
    holdFirst(look(A));
    setEv(4);
    void st().saveGraph();
    await settle();
    setEv(5);
    holdFirst(look(C));
    void st().setRating(2, look(C));
    let answer: boolean | null = null;
    const closing = close().then((saved) => (answer = saved));
    await settle();
    release(look(A));
    await settle();
    expect(answer).toBeNull();
    release(look(C));
    await closing;
    expect(answer).toBe(true);
    expect(diskEv(A)).toBe(5);
    expect(parseGraphDoc(files.get(look(C))!).rating).toBe(2);
  });

  it('autosave off: the edit is not written, and nothing is asked', async () => {
    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, autosaveSidecar: false } });
    setEv(4);
    expect(await close()).toBe(true);
    expect(diskEv(A)).toBe(0);
    expect(notice()).toBeNull();
  });

  it('does not write a project that was only opened', async () => {
    await st().openProjectByPath('/p2');
    expect(await close()).toBe(true);
    expect(writes).toEqual([]);
  });

  it('what cannot be saved keeps the window and is named; the next close goes through', async () => {
    failWrites.add(look(A)).add('/p1');
    setEv(4);
    await st().removeFromProject([B]);
    expect(await close()).toBe(false);
    expect(notice()).toMatchObject({ kind: 'error', message: expect.stringMatching(/^not saved: a\.jpg, the list of "P1" — close again.*a\.jpg.*disk full.*P1.*no such volume/) });
    expect(openEvIs(4)).toBe(true);
    expect(await close()).toBe(true);
  });

  it('counts a photo left just before, whose save fails while the window closes', async () => {
    holdFirst(look(A));
    failWrites.add(look(A));
    setEv(4);
    await st().openImageByPath(B, { keepFolderContext: true });
    const closing = close();
    await settle();
    release(look(A));
    expect(await closing).toBe(false);
    expect(notice()?.message).toMatch(/^not saved: a\.jpg — close again.*disk full/);
  });

  it('an edit made while the manifest is written is saved too', async () => {
    holdFirst('/p1');
    await st().removeFromProject([B]);
    const closing = close();
    await settle();
    setEv(6);
    release('/p1');
    expect(await closing).toBe(true);
    expect(diskEv(A)).toBe(6);
  });

  it('a rating given while the look is written is saved too', async () => {
    holdFirst(look(A));
    setEv(6);
    const closing = close();
    await settle();
    await st().setRating(4);
    release(look(A));
    expect(await closing).toBe(true);
    expect(parseGraphDoc(files.get(look(A))!).rating).toBe(4);
  });

  it('other unsaved work than the last refusal named is refused again', async () => {
    failWrites.add(look(A));
    setEv(4);
    expect(await close()).toBe(false);
    setEv(5);
    expect(await close()).toBe(false);
    expect(await close()).toBe(true);
  });

  it('a save since the refusal ends it, also when the edit ends up the same', async () => {
    failWrites.add(look(A));
    await st().setRating(3);
    expect(await close()).toBe(false);
    failWrites.clear();
    await st().setRating(4);
    await st().saveGraph();
    failWrites.add(look(A));
    await st().setRating(3);
    expect(await close()).toBe(false);
    expect(await close()).toBe(true);
  });

  it('so does a close that saved everything', async () => {
    failWrites.add('/p1');
    await st().removeFromProject([B]);
    expect(await close()).toBe(false);
    failWrites.clear();
    expect(await close()).toBe(true);
    expect(onDisk('/p1')).toEqual(['a.jpg', 'c.jpg']);
  });
});

describe('main knows whether a close has something to save', () => {
  const last = () => reports.at(-1);
  beforeEach(async () => {
    await settle();
    reports.length = 0;
  });

  it('starts with nothing', () => {
    expect(firstReport).toBe(false);
  });

  it('an edit: told once, and once more when it is saved', async () => {
    setEv(1);
    setEv(2);
    expect(reports).toEqual([true]);
    await st().saveGraph();
    await settle();
    expect(reports).toEqual([true, false]);
  });

  it('an edit that could not be saved still counts', async () => {
    failWrites.add(look(A));
    setEv(1);
    await st().saveGraph().catch(() => {});
    await settle();
    expect(reports).toEqual([true]);
  });

  it('autosave off: a value edit does not count, until autosave is turned on', async () => {
    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, autosaveSidecar: false } });
    setEv(1);
    await settle();
    expect(reports).toEqual([]);
    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, autosaveSidecar: true } });
    expect(reports).toEqual([true]);
  });

  it("another photo's look while it is written", async () => {
    holdFirst(look(C));
    const rating = st().setRating(2, look(C));
    expect(last()).toBe(true);
    release(look(C));
    await rating;
    await settle();
    expect(reports).toEqual([true, false]);
  });

  it('a playlist change, until the manifest is on disk; not a project that was only opened', async () => {
    await st().openProjectByPath('/p2');
    await settle();
    expect(last()).not.toBe(true);
    failWrites.add('/p2');
    await st().removeFromProject([D]);
    expect(last()).toBe(true);
    await debounce();
    expect(last()).toBe(true);
    failWrites.clear();
    expect(await st().saveBeforeClose()).toBe(true);
    await settle();
    expect(last()).toBe(false);
  });

  it('the move of the Quick project, from its start to both manifests', async () => {
    projectDirOverride = '/p1';
    holdFirst('move');
    const moving = st().saveQuickProjectAs('/dest');
    await settle();
    expect(last()).toBe(true);
    release('move');
    await moving;
    await settle();
    expect(reports).toEqual([true, false]);
  });
});
