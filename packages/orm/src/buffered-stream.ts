/**
 * Reads a cursor at its consumer's pace until the connection is needed elsewhere. {@link drain}
 * then reads the remaining rows into memory, which frees the connection while the consumer is
 * still iterating.
 */
export class BufferedStream<Row> {
  private rows: Row[] = [];
  private position = 0;
  private ended = false;
  private closing: Promise<void> | undefined;
  private failure: { readonly error: unknown } | undefined;
  private pulling: Promise<void> | undefined;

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
   * Resolves once the source no longer needs the connection, whether it was read to its end or
   * is being closed. Never rejects: a read failure is kept for the consumer.
   */
  async drain(): Promise<void> {
    while (!this.ended && !this.closing) await this.pull();
    await this.closing;
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve(this.pulling).then(() => this.finish());
    return this.closing;
  }

  private pull(): Promise<void> {
    this.pulling ??= this.source
      .next()
      .then(
        (part) => {
          if (part.done) this.finish();
          else this.rows.push(part.value);
        },
        (error: unknown) => {
          this.failure = { error };
          this.finish();
        },
      )
      .finally(() => {
        this.pulling = undefined;
      });
    return this.pulling;
  }

  private finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.onEnd();
  }
}
