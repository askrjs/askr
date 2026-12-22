import type { PoolClient, QueryResult } from "pg";
import { DatabaseError, normalizeDatabaseError } from "./errors";

export class CheckedOutClient {
  private failure: DatabaseError | undefined;
  private statementFailure: DatabaseError | undefined;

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

  startStream<T>(query: T): T {
    this.assertHealthy();
    return this.client.query(query as never) as T;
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
