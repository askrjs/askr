/**
 * Reads a cursor at its consumer's pace until the connection is needed elsewhere. {@link drain}
 * then reads the remaining rows into memory, which frees the connection while the consumer is
 * still iterating.
 *
 * The cursor is destroyed only once no read is outstanding, because `pg-query-stream` leaves the
 * connection unusable when it is destroyed before `pg` has submitted it. A lost connection is the
 * exception: its cursor never answers, so {@link fail} does not wait for it.
 */
export class BufferedStream<Row> {
  private rows: Row[] = [];
  private position = 0;
  private ended = false;
  private closing: Promise<void> | undefined;
  private failure: { readonly error: unknown } | undefined;
  private pulling: Promise<void> | undefined;
  private wake: (() => void) | undefined;
  private markEnded!: () => void;
  private readonly whenEnded = new Promise<void>((resolve) => {
    this.markEnded = resolve;
  });

  constructor(
    private readonly source: AsyncIterator<Row>,
    private readonly onEnd: () => void,
  ) {}

  async next(): Promise<IteratorResult<Row, undefined>> {
    if (this.position === this.rows.length) {
      this.rows = [];
      this.position = 0;
    }
    while (this.position === this.rows.length && !this.ended && !this.closing) await this.pull();
    if (this.position < this.rows.length)
      return { done: false, value: this.rows[this.position++]! };
    if (this.failure) throw this.failure.error;
    return { done: true, value: undefined };
  }

  /**
   * Resolves once the source no longer needs the connection, whether it was read to its end,
   * closed or failed. Never rejects: a read failure is kept for the consumer.
   */
  async drain(): Promise<void> {
    while (!this.ended && !this.closing) await this.pull();
    await this.whenEnded;
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve(this.pulling).then(() => this.finish());
    return this.whenEnded;
  }

  /** Ends the stream with `reason`, after the read that makes it safe to destroy the cursor. */
  stop(reason: unknown): void {
    this.failure ??= { error: reason };
    this.closing ??= this.pull().then(() => this.finish());
  }

  /** Ends the stream with `error` at once: the source will not answer again. */
  fail(error: unknown): void {
    this.failure ??= { error };
    this.finish();
  }

  private pull(): Promise<void> {
    if (this.ended) return this.whenEnded;
    this.pulling ??= new Promise<void>((resolve) => {
      const settle = () => {
        this.pulling = undefined;
        this.wake = undefined;
        resolve();
      };
      this.wake = settle;
      this.source.next().then(
        (part) => {
          if (this.ended) return;
          if (part.done) this.finish();
          else this.rows.push(part.value);
          settle();
        },
        (error: unknown) => {
          if (this.ended) return;
          this.fail(error);
        },
      );
    });
    return this.pulling;
  }

  private finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.onEnd();
    this.wake?.();
    this.markEnded();
  }
}
