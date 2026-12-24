/**
 * Saves of the project manifests, one queue per project directory. What is to
 * be written belongs to the directory it was made for, so opening another
 * project never redirects or drops it. The writes to one directory run one at
 * a time and always write the newest list; changes that follow each other
 * within the debounce make one write.
 *
 * A list that could not be written stays pending: the next change, or the
 * next `flush`, tries again. Only `discard` gives it up.
 */

export const PROJECT_SAVE_DEBOUNCE_MS = 300;

/**
 * The one spelling of a project directory: "/p/" and "/p" are the same
 * project. Every directory that comes from outside goes through here before it
 * becomes `project.dir`, which look paths and the queues below are keyed by.
 */
export function projectDirOf(path: string): string {
  return path.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
}

export interface ProjectSaveFailure {
  dir: string;
  error: unknown;
}

interface PendingSave {
  text: () => string;
  /**
   * False for the rewrite that follows opening a project: the disk already
   * has that list, so nothing waits for it, and its failure costs nothing.
   */
  changed: boolean;
}

interface Queue {
  next: PendingSave | null;
  timer: ReturnType<typeof setTimeout> | null;
  writing: Promise<void> | null;
}

export class ProjectSaves {
  private readonly queues = new Map<string, Queue>();

  constructor(
    private readonly write: (dir: string, text: string) => Promise<void>,
    /** A debounced save failed. The failures of `flush` go to its caller instead. */
    private readonly onFailure: (failure: ProjectSaveFailure) => void,
    /** `hasChanges` may have another answer now. */
    private readonly onChange: () => void
  ) {}

  /** True while a changed list is not on disk yet, or anything is being written. */
  hasChanges(): boolean {
    return [...this.queues.values()].some((q) => q.writing !== null || q.next?.changed === true);
  }

  /** The changed list of `dir` that is not on disk, or null when the disk has the newest one. */
  unsaved(dir: string): string | null {
    const next = this.queues.get(dir)?.next;
    return next?.changed ? next.text() : null;
  }

  /** Write `text()` to `dir` once no newer list has come for the debounce time. */
  put(dir: string, text: () => string, changed = true): void {
    let queue = this.queues.get(dir);
    if (!queue) this.queues.set(dir, (queue = { next: null, timer: null, writing: null }));
    const q = queue;
    q.next = { text, changed: changed || q.next?.changed === true };
    if (q.timer !== null) clearTimeout(q.timer);
    q.timer = setTimeout(() => {
      q.timer = null;
      this.writeNext(dir, q).catch((error: unknown) => this.onFailure({ dir, error }));
    }, PROJECT_SAVE_DEBOUNCE_MS);
    this.onChange();
  }

  /**
   * Resolves once the disk has every change made to `dir` (default: to any
   * project) so far; returns those it could not write.
   */
  async flush(dir?: string): Promise<ProjectSaveFailure[]> {
    const dirs = dir === undefined ? [...this.queues.keys()] : [dir];
    const results = await Promise.all(
      dirs.map(async (d): Promise<ProjectSaveFailure | null> => {
        const q = this.queues.get(d);
        try {
          while (q && (q.writing || q.next?.changed)) await this.writeNext(d, q, true);
          return null;
        } catch (error) {
          return { dir: d, error };
        }
      })
    );
    return results.filter((r) => r !== null);
  }

  /** Give up what is still to be written to `dir`. A write already sent is not stopped. */
  discard(dir: string): void {
    const q = this.queues.get(dir);
    if (!q) return;
    if (q.timer !== null) clearTimeout(q.timer);
    q.timer = null;
    q.next = null;
    this.forgetIfDone(dir, q);
    this.onChange();
  }

  /** Write the newest list after the write under way. `changesOnly`: leave an only-opened project's rewrite to its timer. */
  private async writeNext(dir: string, q: Queue, changesOnly = false): Promise<void> {
    while (q.writing) await q.writing.catch(() => undefined);
    const save = q.next;
    if (!save || (changesOnly && !save.changed)) return;
    if (q.timer !== null) clearTimeout(q.timer);
    q.timer = null;
    q.writing = this.write(dir, save.text());
    try {
      await q.writing;
      if (q.next === save) q.next = null;
    } catch (error) {
      if (save.changed) throw error;
      console.warn(`the manifest of ${dir}, opened but not changed, could not be rewritten:`, error);
      if (q.next === save) q.next = null;
    } finally {
      q.writing = null;
      this.forgetIfDone(dir, q);
      this.onChange();
    }
  }

  private forgetIfDone(dir: string, q: Queue): void {
    if (!q.next && !q.writing && q.timer === null && this.queues.get(dir) === q) this.queues.delete(dir);
  }
}
