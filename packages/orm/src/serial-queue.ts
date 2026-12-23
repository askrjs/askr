/** Runs one at a time: the operations on a connection, or the sibling transactions of a level. */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private giveUp: (() => void) | undefined;

  /** A `signal` only ends the wait for a turn; a turn that can start at once ignores it. */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    let finish!: () => void;
    const next = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const previous = this.tail;
    this.tail = previous.then(() => next);
    const waits = this.pending > 0;
    this.pending += 1;
    this.giveUp?.();
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      this.pending -= 1;
      finish();
    };
    if (signal && waits) await turn(previous, signal, leave);
    else await previous;
    return () => {
      if (left) return;
      this.giveUp = undefined;
      leave();
    };
  }

  /** Asks the current holder to release as soon as another operation is waiting. */
  onWaiter(giveUp: () => void): void {
    this.giveUp = giveUp;
    if (this.pending > 1) giveUp();
  }

  async run<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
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

/**
 * Runs a transaction whose rejection is expected once `ended` aborts, even if nobody waits for
 * it. The listener goes as soon as the transaction settles, so it does not keep the result.
 */
export function expectedOnAbort<T>(ended: AbortSignal, operation: () => Promise<T>): Promise<T> {
  let handle: () => void = () => undefined;
  const result = (async () => {
    try {
      return await operation();
    } finally {
      // Not `result.then()`, which would hide a rejection that nobody handles.
      ended.removeEventListener("abort", handle);
    }
  })();
  handle = () => void result.catch(() => undefined);
  ended.addEventListener("abort", handle);
  return result;
}

/** Waits for `previous`, or leaves the queue and rejects when the signal aborts first. */
async function turn(previous: Promise<void>, signal: AbortSignal, leave: () => void) {
  let abort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    await Promise.race([previous, aborted]);
  } catch (error) {
    leave();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
