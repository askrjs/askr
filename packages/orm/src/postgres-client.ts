import type { Readable } from "node:stream";
import type { PoolClient, QueryResult } from "pg";
import { BufferedStream } from "./buffered-stream";
import { DatabaseError, normalizeDatabaseError } from "./errors";

export class CheckedOutClient {
  private failure: DatabaseError | undefined;
  private statementFailure: DatabaseError | undefined;
  private stream: BufferedStream<unknown> | undefined;

  private readonly onError = (error: Error): void => {
    this.failure ??= normalizeDatabaseError(error);
  };

  constructor(private readonly client: PoolClient) {
    client.on("error", this.onError);
  }

  assertHealthy(): void {
    if (this.failure) throw this.failure;
  }

  async query(config: unknown): Promise<QueryResult> {
    // A cursor holds the connection, so a query behind an unread stream would never run.
    await this.freeConnection();
    this.assertHealthy();
    try {
      const result = await this.client.query(config as never);
      this.assertHealthy();
      return result;
    } catch (error) {
      throw this.recordStatementFailure(error);
    }
  }

  /** Remembers the failure that aborted a transaction, not the 25P02 errors that follow it. */
  recordStatementFailure(error: unknown): DatabaseError {
    const failure = normalizeDatabaseError(error);
    if (failure.code !== "25P02") this.statementFailure = failure;
    return failure;
  }

  /** Commits, rejecting when PostgreSQL answers `COMMIT` on an aborted transaction by rolling back. */
  async commit(): Promise<void> {
    const result = await this.query("COMMIT");
    if (result.command !== "ROLLBACK") return;
    const cause = this.statementFailure;
    throw new DatabaseError(
      "PostgreSQL rolled back the transaction because one of its statements failed.",
      {
        category: cause?.category ?? "unknown",
        cause,
        ...(cause?.code === undefined ? {} : { code: cause.code }),
      },
    );
  }

  /** Submits a query object that reports through its own callbacks. */
  startStream<T>(query: T): T {
    this.assertHealthy();
    return this.client.query(query as never) as T;
  }

  /** Starts a cursor. `onEnd` runs once, when the cursor no longer needs the connection. */
  async openStream<Row>(cursor: Readable, onEnd: () => void): Promise<BufferedStream<Row>> {
    await this.freeConnection();
    this.assertHealthy();
    this.client.query(cursor as never);
    const stream: BufferedStream<Row> = new BufferedStream<Row>(this.read<Row>(cursor), () => {
      if (this.stream === stream) this.stream = undefined;
      cursor.destroy();
      onEnd();
    });
    this.stream = stream;
    return stream;
  }

  private async freeConnection(): Promise<void> {
    // Each pass forgets the stream it waited for, so this cannot spin on one.
    while (this.stream) {
      const stream = this.stream;
      await stream.drain();
      if (this.stream === stream) this.stream = undefined;
    }
  }

  private async *read<Row>(cursor: Readable): AsyncGenerator<Row> {
    try {
      for await (const row of cursor) yield row as Row;
      this.assertHealthy();
    } catch (error) {
      this.recordStatementFailure(error);
      throw error;
    }
  }

  async cleanup(statement: string): Promise<void> {
    try {
      await this.query(statement);
    } catch (error) {
      // A failed rollback/unlock cannot leave a reusable pooled connection.
      this.failure ??= normalizeDatabaseError(error);
    }
  }

  release(error?: unknown): void {
    if (error !== undefined) this.failure ??= normalizeDatabaseError(error);
    this.client.off("error", this.onError);
    this.client.release(this.failure);
  }
}
