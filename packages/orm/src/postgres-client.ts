import type { Readable } from "node:stream";
import type { Pool, PoolClient, QueryResult } from "pg";
import { BufferedStream } from "./buffered-stream";
import { DatabaseError, normalizeDatabaseError } from "./errors";
import { SerialQueue } from "./serial-queue";

/** The first error of each pooled connection that has failed. */
const lost = new WeakMap<PoolClient, Error>();

/**
 * Listens to every client from its creation to its end. The pool hands a new connection over a
 * microtask before its caller can listen, and an `error` event with no listener ends the process.
 */
export function watchClients(pool: Pool): void {
  pool.on("connect", (client) => {
    client.on("error", (error) => {
      if (!lost.has(client)) lost.set(client, error);
    });
  });
}

export class CheckedOutClient {
  private failure: DatabaseError | undefined;
  private statementFailure: DatabaseError | undefined;
  /** Every query and cursor takes a turn, so none is submitted while another is running. */
  private readonly turns = new SerialQueue();
  private stream: BufferedStream<unknown> | undefined;
  private streamEnded: AbortSignal | undefined;

  private readonly onError = (error: Error): void => {
    this.failure ??= normalizeDatabaseError(error);
    // The cursor of a lost connection never answers, and everything else waits for it.
    this.stream?.fail(this.failure);
  };

  constructor(
    private readonly client: PoolClient,
    private readonly pool: Pool,
  ) {
    // A connection can fail before its caller gets it; the caller still receives that error.
    const error = lost.get(client);
    if (error) this.failure = normalizeDatabaseError(error);
    client.on("error", this.onError);
  }

  assertHealthy(): void {
    if (this.failure) throw this.failure;
  }

  /**
   * The only way onto the connection. A cursor holds it until read to its end, so an open stream
   * is buffered first; otherwise the operation would never run.
   */
  private async turn<T>(operation: () => T | Promise<T>): Promise<T> {
    const release = await this.turns.acquire();
    try {
      await this.stream?.drain();
      this.assertHealthy();
      return await operation();
    } finally {
      release();
    }
  }

  /** Runs a statement. Aborting `signal` cancels it on the server. */
  query(config: unknown, signal?: AbortSignal): Promise<QueryResult> {
    return this.turn(async () => {
      signal?.throwIfAborted();
      let cancelling: Promise<void> | undefined;
      const cancel = () => {
        cancelling = this.cancel();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const result = await this.client.query(config as never);
        this.assertHealthy();
        return result;
      } catch (error) {
        const failure = this.recordStatementFailure(error);
        // A statement that finished first has its own outcome, which may be a committed write.
        throw cancelling && failure.code === "57014" ? signal!.reason : failure;
      } finally {
        signal?.removeEventListener("abort", cancel);
        // The connection is not reused while a cancel request may still reach it.
        await cancelling;
      }
    });
  }

  /** Asks the server, on a connection outside the pool, to stop what this one is running. */
  private async cancel(): Promise<void> {
    const { Client, options } = this.pool as unknown as {
      Client: new (
        options: unknown,
      ) => PoolClient & { connect(): Promise<void>; end(): Promise<void> };
      options: unknown;
    };
    const canceller = new Client(options);
    canceller.on("error", () => undefined);
    try {
      await canceller.connect();
      const { processID } = this.client as unknown as { processID: number };
      await canceller.query("SELECT pg_cancel_backend($1)", [processID]);
    } catch {
      // The statement then runs to its end and reports its own outcome.
    } finally {
      await canceller.end().catch(() => undefined);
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

  /**
   * Starts a cursor. `onEnd` runs once, when the cursor no longer needs the connection. `ended`
   * aborts when the transaction level that owns the stream is abandoned.
   */
  openStream<Row>(
    cursor: Readable,
    onEnd: () => void,
    ended?: AbortSignal,
  ): Promise<BufferedStream<Row>> {
    return this.turn(() => {
      ended?.throwIfAborted();
      this.client.query(cursor as never);
      const stream: BufferedStream<Row> = new BufferedStream<Row>(this.read<Row>(cursor), () => {
        if (this.stream === stream) this.stream = undefined;
        cursor.destroy();
        onEnd();
      });
      this.stream = stream;
      this.streamEnded = ended;
      return stream;
    });
  }

  /** Ends an open stream whose transaction level has been abandoned, without reading it out. */
  stopAbandonedStream(): void {
    if (this.streamEnded?.aborted) this.stream?.stop(this.streamEnded.reason);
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
