/**
 * Window-close gate for the batch export (docs/spec/features-next.md A13):
 * closing the window (or quitting) while a batch file is being encoded and
 * placed is held until that write finishes, so the close never cuts a file
 * in half. Only the write in flight is waited for — once a close is pending,
 * `begin()` refuses new writes, so the rest of the batch is not exported on
 * the way out. Pure bookkeeping; closeGate.ts asks it when the window closes,
 * main/index.ts wires it to the exportEncode handler.
 */
export class BatchWriteGate {
  private inFlight = 0;
  private waiters: (() => void)[] = [];
  private held = false;

  /** True when no batch file is being written. */
  get idle(): boolean {
    return this.inFlight === 0;
  }

  /** From here to `release()` no new write starts, whether or not one is in flight. */
  hold(): void {
    this.held = true;
  }

  release(): void {
    this.held = false;
  }

  /** Call before a batch write starts. Throws while a close is waiting. */
  begin(): void {
    if (this.held || this.waiters.length > 0) throw new Error('the window is closing — batch export stopped');
    this.inFlight++;
  }

  /** Call when a batch write settles (success or failure). */
  end(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    if (this.inFlight > 0 || this.waiters.length === 0) return;
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  /**
   * True when nothing is being written (the close may go ahead now).
   * Otherwise registers `onIdle` once (a repeated close request while
   * already waiting does not queue a second callback) and returns false —
   * the caller cancels this close and redoes it from `onIdle`.
   */
  requestClose(onIdle: () => void): boolean {
    if (this.inFlight === 0) return true;
    if (!this.waiters.includes(onIdle)) this.waiters.push(onIdle);
    return false;
  }
}
