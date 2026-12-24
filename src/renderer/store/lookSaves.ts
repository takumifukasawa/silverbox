/// <reference lib="esnext.disposable" />
/**
 * One writer at a time per look file. Everything the store writes to a look
 * runs in that look's turn, in the order it was asked for: a save of the
 * open document (queueLookSave), and an action that reads a look, changes it
 * and writes it back (lookTurn, held over all three steps — a save landing
 * between the read and the write would be undone by it).
 *
 * Never save or open a look inside its own turn: both wait for the turn to
 * end, so neither would.
 */

const lookSaves = new Map<string, Promise<unknown>>();
let onChange = (): void => {};

/** `callback` runs when a save or turn begins or ends: `anyLookBeingSaved` may have another answer then. */
export function onLookSavesChange(callback: () => void): void {
  onChange = callback;
}

/** Run `save` after every save and turn of `lookPath` asked for so far, whether they worked or not. */
export function queueLookSave<T>(lookPath: string, save: () => Promise<T>): Promise<T> {
  const previous = lookSaves.get(lookPath);
  const run = previous ? previous.then(save, save) : save();
  lookSaves.set(lookPath, run);
  onChange();
  const done = (): void => {
    if (lookSaves.get(lookPath) !== run) return;
    lookSaves.delete(lookPath);
    onChange();
  };
  run.then(done, done);
  return run;
}

/**
 * Wait for the turn of every look in `lookPaths` and keep it to the end of
 * the caller's block: `using _turn = await lookTurn(lookPath);`. They are all
 * asked for in one step, so two callers with overlapping looks cannot each
 * hold what the other waits for.
 */
export async function lookTurn(...lookPaths: string[]): Promise<Disposable> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await Promise.all(
    [...new Set(lookPaths)].map(
      (lookPath) =>
        new Promise<void>((started) => {
          void queueLookSave(lookPath, () => {
            started();
            return released;
          });
        })
    )
  );
  return { [Symbol.dispose]: release };
}

/** Resolves once nothing is being written to `lookPath`: a read that starts then has the latest text. */
export async function lookSavesSettled(lookPath: string): Promise<void> {
  while (lookSaves.has(lookPath)) await lookSaves.get(lookPath)!.catch(() => undefined);
}

/**
 * Resolves once no look is being written, or about to be: an action that
 * writes several looks asks for the next one when it has the one before.
 * Returns why, for each look whose last save failed meanwhile.
 */
export async function allLookSavesSettled(): Promise<Map<string, unknown>> {
  const failed = new Map<string, unknown>();
  while (lookSaves.size > 0) {
    await Promise.all(
      [...lookSaves].map(([lookPath, run]) =>
        run.then(
          () => void failed.delete(lookPath),
          (err: unknown) => void failed.set(lookPath, err)
        )
      )
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return failed;
}

export function anyLookBeingSaved(): boolean {
  return lookSaves.size > 0;
}

export function isLookBeingSaved(lookPath: string): boolean {
  return lookSaves.has(lookPath);
}
