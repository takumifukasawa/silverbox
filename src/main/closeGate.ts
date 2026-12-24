/**
 * What happens between "close the window" (⌘W, the close button, ⌘Q, an
 * app.quit()) and the window going away: the batch file being written is
 * finished (batchWriteGate.ts), then the renderer saves what autosave had not
 * written yet. Pure bookkeeping; main/index.ts wires it to the window.
 *
 * With nothing unsaved the first close goes through as it is: cancelling it
 * would also cancel the shutdown or logout it may be part of.
 *
 * The app must always be closable: a renderer that is not there, has crashed
 * or does not answer in time is not waited for. Only an answer "could not
 * save" keeps the window, and the renderer gives it only once for the same
 * unsaved work.
 */
import type { BatchWriteGate } from './batchWriteGate';

export const CLOSE_SAVE_TIMEOUT_MS = 5000;

interface CloseGateParts {
  batch: BatchWriteGate;
  /** True only when it is known that `save` would find nothing to write or to wait for. */
  nothingToSave: () => boolean;
  /** Resolves true when the window can go, false when something could not be saved. */
  save: () => Promise<boolean>;
  /** Close again; `quit`: the held close was part of a quit, which was cancelled with it. */
  redo: (quit: boolean) => void;
  /** The window stays, because of what could not be saved. */
  refused: () => void;
}

export class CloseGate {
  private state: 'open' | 'closing' | 'ready' = 'open';
  private quit = false;

  constructor(private readonly parts: CloseGateParts) {}

  /** For the window's close event: false = cancel this close, `redo` comes when everything is saved. */
  request(fromQuit: boolean): boolean {
    if (this.state === 'ready') return true;
    if (this.state === 'open' && this.parts.batch.idle && this.parts.nothingToSave()) {
      this.parts.batch.hold(); // until `closed`
      return true;
    }
    this.quit ||= fromQuit;
    if (this.state === 'open') {
      this.state = 'closing';
      void this.finishWork();
    }
    return false;
  }

  /** The window is gone; the batch gate belongs to the next one. */
  closed(): void {
    this.parts.batch.release();
  }

  private async finishWork(): Promise<void> {
    const { batch, save, redo, refused } = this.parts;
    batch.hold();
    await new Promise<void>((idle) => {
      if (batch.requestClose(idle)) idle();
    });
    const saved = await save().catch((err: unknown) => {
      console.warn('asking the window to save before it closes failed:', err);
      return true;
    });
    const quit = this.quit;
    this.quit = false;
    this.state = saved ? 'ready' : 'open';
    if (saved) {
      redo(quit);
    } else {
      batch.release();
      refused();
    }
  }
}

/** File writes main has been asked for and has not finished: a quit would cut them. */
export class PendingWrites {
  private readonly pending = new Set<Promise<unknown>>();

  track<T>(write: Promise<T>): Promise<T> {
    this.pending.add(write);
    const done = (): void => void this.pending.delete(write);
    write.then(done, done);
    return write;
  }

  get idle(): boolean {
    return this.pending.size === 0;
  }

  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled(this.pending);
  }
}

/** The way to the renderer and back. The `on…` functions return what removes the listener. */
export interface SavePort {
  /** False when there is no renderer to ask: not loaded yet, or crashed. */
  canAnswer: () => boolean;
  send: () => void;
  onAnswer: (callback: (saved: boolean) => void) => () => void;
  onGone: (callback: () => void) => () => void;
}

/** Ask the renderer to save, then wait for the writes main has in hand; true = the window can go. */
export async function askToSave(port: SavePort, writes: PendingWrites): Promise<boolean> {
  if (!port.canAnswer()) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), CLOSE_SAVE_TIMEOUT_MS);
  });
  let stopListening = (): void => {};
  const answered = new Promise<boolean>((resolve) => {
    const offs = [port.onAnswer(resolve), port.onGone(() => resolve(true))];
    stopListening = () => offs.forEach((off) => off());
  });
  try {
    port.send();
    const answer = await Promise.race([answered, timedOut]);
    if (answer === false) return false;
    if (answer === 'late') console.warn('the window did not answer in time; closing without its last edits');
    else await Promise.race([writes.settled(), timedOut]);
    return true;
  } finally {
    stopListening();
    clearTimeout(timer);
  }
}
