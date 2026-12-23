/** Runs one operation at a time on a connection, or on one transaction level of it. */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private giveUp: (() => void) | undefined;

  get idle(): boolean {
    return this.pending === 0;
  }

  async acquire(): Promise<() => void> {
    let finish!: () => void;
    const next = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const previous = this.tail;
    this.tail = previous.then(() => next);
    this.pending += 1;
    this.giveUp?.();
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.giveUp = undefined;
      this.pending -= 1;
      finish();
    };
  }

  /** Asks the current holder to release as soon as another operation is waiting. */
  onWaiter(giveUp: () => void): void {
    this.giveUp = giveUp;
    if (this.pending > 1) giveUp();
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await operation();
    } finally {
      release();
    }
  }

  /** Waits until everything queued, including work queued while waiting, has finished. */
  async drained(): Promise<void> {
    let tail;
    do {
      tail = this.tail;
      await tail;
    } while (tail !== this.tail);
  }
}
