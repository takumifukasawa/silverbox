import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BatchWriteGate } from './batchWriteGate';
import { CLOSE_SAVE_TIMEOUT_MS, CloseGate, PendingWrites, askToSave, type SavePort } from './closeGate';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('CloseGate', () => {
  const setup = () => {
    const batch = new BatchWriteGate();
    const answers: ((saved: boolean) => void)[] = [];
    const save = vi.fn(() => new Promise<boolean>((r) => answers.push(r)));
    const redo = vi.fn();
    const refused = vi.fn();
    let clean = false;
    const gate = new CloseGate({ batch, nothingToSave: () => clean, save, redo, refused });
    return { batch, answers, save, redo, refused, gate, setClean: (c: boolean) => (clean = c) };
  };

  // a cancelled close cancels the shutdown or logout it belongs to
  it('lets the first close through when nothing is unsaved', async () => {
    const { gate, batch, save, redo, setClean } = setup();
    setClean(true);
    expect(gate.request(true)).toBe(true);
    await settle();
    expect(save).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
    expect(() => batch.begin()).toThrow(/closing/);
    gate.closed();
    expect(() => batch.begin()).not.toThrow();
  });

  it('holds it all the same while a batch file is written', async () => {
    const { gate, batch, answers, redo, setClean } = setup();
    setClean(true);
    batch.begin();
    expect(gate.request(false)).toBe(false);
    batch.end();
    await settle();
    answers[0]!(true);
    await settle();
    expect(redo).toHaveBeenCalledTimes(1);
  });

  it('holds the close until the edits are saved, then redoes it and lets it through', async () => {
    const { gate, answers, save, redo } = setup();
    expect(gate.request(false)).toBe(false);
    expect(gate.request(false)).toBe(false); // an impatient second close asks nothing more
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    answers[0]!(true);
    await settle();
    expect(redo.mock.calls).toEqual([[false]]);
    expect(gate.request(false)).toBe(true);
  });

  it('a quit stays a quit, also one that arrives while a plain close is held', async () => {
    const { gate, answers, redo } = setup();
    gate.request(false);
    gate.request(true);
    await settle();
    answers[0]!(true);
    await settle();
    expect(redo.mock.calls).toEqual([[true]]);
  });

  it('a failed save keeps the window; the next close asks again, and is not a quit any more', async () => {
    const { gate, batch, answers, redo, refused } = setup();
    gate.request(true);
    await settle();
    answers[0]!(false);
    await settle();
    expect(redo).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(() => batch.begin()).not.toThrow(); // the app goes on as before
    batch.end();
    expect(gate.request(false)).toBe(false);
    await settle();
    answers[1]!(true);
    await settle();
    expect(redo.mock.calls).toEqual([[false]]);
  });

  it('waits for the batch file being written, and starts no other one', async () => {
    const { gate, batch, answers, save, redo } = setup();
    batch.begin();
    gate.request(false);
    await settle();
    expect(save).not.toHaveBeenCalled();
    batch.end();
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect(() => batch.begin()).toThrow(/closing/);
    answers[0]!(true);
    await settle();
    expect(redo).toHaveBeenCalledTimes(1);
    gate.closed();
    expect(() => batch.begin()).not.toThrow(); // the next window's batch
  });

  it('a save that throws does not keep the window open', async () => {
    const batch = new BatchWriteGate();
    const redo = vi.fn();
    const gate = new CloseGate({ batch, nothingToSave: () => false, save: () => Promise.reject(new Error('x')), redo, refused: () => {} });
    gate.request(false);
    await settle();
    expect(redo).toHaveBeenCalledTimes(1);
  });
});

describe('askToSave', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const port = (over: Partial<SavePort> = {}) => {
    let answer!: (saved: boolean) => void;
    let gone!: () => void;
    const unsubscribe = vi.fn();
    const p: SavePort = {
      canAnswer: () => true,
      send: vi.fn(),
      onAnswer: (cb) => ((answer = cb), unsubscribe),
      onGone: (cb) => ((gone = cb), unsubscribe),
      ...over,
    };
    return { p, unsubscribe, answer: (s: boolean) => answer(s), gone: () => gone() };
  };

  it('passes the answer on and stops listening', async () => {
    for (const saved of [true, false]) {
      const { p, answer, unsubscribe } = port();
      const asked = askToSave(p, new PendingWrites());
      answer(saved);
      expect(await asked).toBe(saved);
      expect(unsubscribe).toHaveBeenCalledTimes(2);
    }
  });

  it('closes when there is no one to ask', async () => {
    const { p } = port({ canAnswer: () => false });
    expect(await askToSave(p, new PendingWrites())).toBe(true);
    expect(p.send).not.toHaveBeenCalled();
  });

  it('closes when the renderer dies or does not answer in time', async () => {
    const dying = port();
    const asked = askToSave(dying.p, new PendingWrites());
    dying.gone();
    expect(await asked).toBe(true);

    let done = false;
    void askToSave(port().p, new PendingWrites()).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(CLOSE_SAVE_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it('waits for the writes main still has in hand, but not longer than that time', async () => {
    const writes = new PendingWrites();
    let finish!: () => void;
    void writes.track(new Promise<void>((r) => (finish = r)));
    expect(writes.idle).toBe(false);
    const first = port();
    let done = false;
    void askToSave(first.p, writes).then(() => (done = true));
    first.answer(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(writes.idle).toBe(true);

    writes.track(Promise.reject(new Error('disk full'))).catch(() => {});
    void writes.track(new Promise<void>(() => {}));
    const second = port();
    done = false;
    void askToSave(second.p, writes).then(() => (done = true));
    second.answer(true);
    await vi.advanceTimersByTimeAsync(CLOSE_SAVE_TIMEOUT_MS);
    expect(done).toBe(true);
  });
});
