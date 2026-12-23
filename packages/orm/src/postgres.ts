import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool as PoolType, PoolConfig, QueryResult } from "pg";
import type {
  DatabaseAdapter,
  DatabaseDriver,
  ExecutionResult,
  QueryOptions,
  TransactionOptions,
} from "./adapter";
import type { SqlQuery } from "./sql";
import type { BufferedStream } from "./buffered-stream";
import { CheckedOutClient } from "./postgres-client";
import { createPostgresTooling } from "./postgres-tooling";
import { SerialQueue } from "./serial-queue";
export { jsonb, postgresEnum, postgresType, timestampTz, bytea } from "./schema";

const MIGRATION_LOCK_KEY = "4707438161740729";

/** Options accepted by {@link postgres}. */
export interface PostgresOptions {
  readonly url?: string | (() => string);
  readonly shadowUrl?: string | (() => string);
  readonly pool?: Omit<PoolConfig, "connectionString">;
}

function lazy(value: string | (() => string) | undefined, environment: string): string {
  const result = typeof value === "function" ? value() : (value ?? process.env[environment]);
  if (!result) throw new Error(`PostgreSQL requires ${environment} or an explicit lazy URL.`);
  return result;
}

/** One level of a pinned connection: the session itself, a transaction, or a savepoint. */
interface Scope {
  readonly queue: SerialQueue;
  readonly parent?: Scope | undefined;
  readonly inTransaction: boolean;
  active: boolean;
}
const context = new AsyncLocalStorage<Scope>();

function createScope(inTransaction: boolean, parent?: Scope): Scope {
  return { queue: new SerialQueue(), parent, inTransaction, active: true };
}

class PgAdapter implements DatabaseAdapter {
  readonly identity: string;
  private closed = false;
  /** Streams that each hold a connection of their own from the pool. */
  private readonly streams = new Set<BufferedStream<unknown>>();
  constructor(
    private readonly executor: { query(config: unknown): Promise<QueryResult> },
    identity: string,
    private readonly pool?: PoolType,
    private readonly client?: CheckedOutClient,
    private readonly scope = createScope(false),
  ) {
    this.identity = identity;
  }

  /** The innermost open level, within this adapter's, that the current call comes from. */
  private currentScope(): Scope {
    let nearest: Scope | undefined;
    for (let scope = context.getStore(); scope; scope = scope.parent) {
      if (!scope.active) nearest = undefined;
      else nearest ??= scope;
      if (scope === this.scope) return nearest ?? scope;
    }
    return this.scope;
  }

  /**
   * On a pinned connection, waits for the current level's open savepoint, whose rollback would
   * otherwise take this operation with it.
   */
  private ordered<T>(operation: () => Promise<T>): Promise<T> {
    return this.client ? this.currentScope().queue.run(operation) : this.request(operation());
  }

  async execute<Row>(query: SqlQuery, options: QueryOptions = {}): Promise<ExecutionResult<Row>> {
    if (options.signal?.aborted) throw options.signal.reason;
    const result = await this.ordered(async () => {
      if (options.signal?.aborted) throw options.signal.reason;
      return this.executor.query({
        text: query.text,
        values: query.values,
        ...(options.preparedName ? { name: options.preparedName } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.timeoutMs ? { query_timeout: options.timeoutMs } : {}),
      });
    });
    return { rows: result.rows as Row[], rowCount: result.rowCount ?? result.rows.length };
  }

  async executeScript(sql: string, options: QueryOptions = {}): Promise<void> {
    if (options.signal?.aborted) throw options.signal.reason;
    await this.ordered(async () => {
      if (options.signal?.aborted) throw options.signal.reason;
      return this.executor.query({
        text: sql,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.timeoutMs ? { query_timeout: options.timeoutMs } : {}),
      });
    });
  }

  async *stream<Row>(query: SqlQuery, options: QueryOptions = {}): AsyncIterable<Row> {
    if (options.signal?.aborted) throw options.signal.reason;
    if (!this.client && !this.pool) throw new Error("PostgreSQL streaming requires a pool.");
    const owned = this.client
      ? undefined
      : new CheckedOutClient(await this.request(this.pool!.connect()));
    const client = this.client ?? owned;
    if (!client) throw new Error("PostgreSQL streaming requires a pinned client.");
    let abort: (() => void) | undefined;
    let cursor: import("pg-query-stream");
    let rows: BufferedStream<Row> | undefined;
    const end = () => {
      if (abort) options.signal?.removeEventListener("abort", abort);
      if (rows) this.streams.delete(rows);
      owned?.release();
    };
    try {
      if (options.signal?.aborted) throw options.signal.reason;
      const { default: QueryStream } = await import("pg-query-stream");
      if (options.signal?.aborted) throw options.signal.reason;
      cursor = new QueryStream(query.text, [...query.values]);
      rows = await this.ordered(() => client.openStream<Row>(cursor, end));
    } catch (error) {
      owned?.release();
      throw error;
    }
    try {
      if (owned) {
        this.streams.add(rows);
        this.relieve();
      }
      abort = () => {
        cursor.destroy(options.signal?.reason);
        void rows.drain();
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted) abort();
      while (true) {
        const part = await rows.next();
        if (part.done) return;
        if (options.signal?.aborted) throw options.signal.reason;
        yield part.value;
      }
    } finally {
      await rows.close();
    }
  }

  /** Awaits a request that may queue for a pool connection which an open stream holds. */
  private request<T>(pending: Promise<T>): Promise<T> {
    this.relieve();
    return pending;
  }

  /** Finishes reading root streams while the exhausted pool has requests waiting. */
  private relieve(): void {
    const pool = this.pool;
    if (!pool || this.streams.size === 0 || pool.totalCount < pool.options.max) return;
    const waiting = pool.waitingCount - pool.idleCount;
    for (const stream of [...this.streams].slice(0, Math.max(waiting, 0))) void stream.drain();
  }

  async transaction<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    if (this.client) {
      const parent = this.currentScope();
      // Sibling calls share one connection, so each must finish before the next one starts.
      return parent.queue.run(() =>
        parent.inTransaction
          ? this.savepoint(this.client!, parent, callback)
          : this.begin(this.client!, parent, callback, options),
      );
    }
    if (!this.pool) throw new Error("PostgreSQL transactions require a pool.");
    const owned = new CheckedOutClient(await this.request(this.pool.connect()));
    try {
      return await this.begin(owned, undefined, callback, options);
    } finally {
      owned.release();
    }
  }

  private async begin<T>(
    client: CheckedOutClient,
    parent: Scope | undefined,
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options: TransactionOptions,
  ): Promise<T> {
    try {
      const clauses = [
        options.isolation && `ISOLATION LEVEL ${options.isolation.toUpperCase()}`,
        options.readOnly && "READ ONLY",
      ]
        .filter(Boolean)
        .join(" ");
      await client.query(`BEGIN${clauses ? ` ${clauses}` : ""}`);
      const value = await this.level(client, parent, callback);
      await client.commit();
      return value;
    } catch (error) {
      await client.cleanup("ROLLBACK");
      throw error;
    }
  }

  private async savepoint<T>(
    client: CheckedOutClient,
    parent: Scope,
    callback: (adapter: DatabaseAdapter) => Promise<T>,
  ): Promise<T> {
    const savepoint = `askr_${Math.random().toString(36).slice(2)}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      const value = await this.level(client, parent, callback);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      return value;
    } catch (error) {
      await client.cleanup(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.cleanup(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    }
  }

  /** Runs a transaction callback, and returns only once the work it started has finished. */
  private async level<T>(
    client: CheckedOutClient,
    parent: Scope | undefined,
    callback: (adapter: DatabaseAdapter) => Promise<T>,
  ): Promise<T> {
    const scope = createScope(true, parent);
    const adapter = new PgAdapter(client, this.identity, undefined, client, scope);
    try {
      return await context.run(scope, () => callback(adapter));
    } finally {
      await scope.queue.drained();
      scope.active = false;
    }
  }

  async session<T>(callback: (adapter: PgAdapter) => Promise<T>): Promise<T> {
    if (this.client) return callback(this);
    if (!this.pool) throw new Error("PostgreSQL sessions require a pool.");
    const client = new CheckedOutClient(await this.request(this.pool.connect()));
    const adapter = new PgAdapter(client, this.identity, undefined, client);
    try {
      const value = await callback(adapter);
      client.assertHealthy();
      return value;
    } finally {
      await adapter.scope.queue.drained();
      client.release();
    }
  }

  async migrationLock<T>(callback: (adapter: DatabaseAdapter) => Promise<T>): Promise<T> {
    return this.session(async (session) => {
      await session.execute({ text: `SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`, values: [] });
      try {
        return await callback(session);
      } finally {
        await session.client!.cleanup(`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`);
      }
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const stream of this.streams) void stream.drain();
    await this.pool?.end();
  }
}

async function createPool(
  url: string,
  options?: Omit<PoolConfig, "connectionString">,
): Promise<PoolType> {
  let module: typeof import("pg");
  try {
    module = await import("pg");
  } catch (error) {
    throw new Error("PostgreSQL support requires optional peers `pg` and `pg-query-stream`.", {
      cause: error,
    });
  }
  try {
    await import("pg-query-stream");
  } catch (error) {
    throw new Error("PostgreSQL support requires optional peer `pg-query-stream`.", {
      cause: error,
    });
  }
  const pool = new module.Pool({ ...options, connectionString: url });
  // The pool already discards an idle client that fails; an unhandled event would end the process.
  pool.on("error", () => undefined);
  return pool;
}

/**
 * Creates a PostgreSQL {@link DatabaseDriver} backed by `pg`, connecting to `options.url`
 * (defaulting to `DATABASE_URL`). Requires the optional peers `pg` and `pg-query-stream`; the
 * shadow database (for migration tooling) uses `options.shadowUrl`/`DATABASE_SHADOW_URL` and
 * must differ from the target.
 */
export function postgres(options: PostgresOptions = {}): DatabaseDriver {
  return {
    dialect: "postgres",
    get targetIdentity() {
      return lazy(options.url, "DATABASE_URL");
    },
    get shadowIdentity() {
      return lazy(options.shadowUrl, "DATABASE_SHADOW_URL");
    },
    async open() {
      const url = lazy(options.url, "DATABASE_URL");
      const pool = await createPool(url, options.pool);
      return new PgAdapter(pool as never, url, pool);
    },
    async shadow() {
      const target = lazy(options.url, "DATABASE_URL");
      const shadow = lazy(options.shadowUrl, "DATABASE_SHADOW_URL");
      if (target === shadow)
        throw new Error("PostgreSQL target and shadow database identities must differ.");
      return createPostgresTooling(
        shadow,
        () => createPool(shadow, options.pool),
        () => createPool(target, options.pool),
      );
    },
  };
}
