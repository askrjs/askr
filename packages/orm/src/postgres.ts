import { AsyncLocalStorage } from "node:async_hooks";
import { setMaxListeners } from "node:events";
import type { Pool as PoolType, PoolConfig, QueryResult } from "pg";
import type {
  DatabaseAdapter,
  DatabaseDriver,
  ExecutionResult,
  MigrationLockHolder,
  MigrationLockOptions,
  QueryOptions,
  TransactionOptions,
} from "./adapter";
import type { SqlQuery } from "./sql";
import type { BufferedStream } from "./buffered-stream";
import { CheckedOutClient, watchClients } from "./postgres-client";
import { createPostgresTooling } from "./postgres-tooling";
import { assertLockTimeout } from "./migration-options";
import { waitForMigrationLock } from "./migration-lock";
import { expectedOnAbort, SerialQueue } from "./serial-queue";
import { LARGE_INTEGER_FIELDS, DateTimeValue, type DecodedQueryOptions } from "./column-values";
export { jsonb, postgresEnum, postgresType, timestampTz, bytea } from "./schema";

const MIGRATION_LOCK_KEY = "4707438161740729";

/** Options accepted by {@link postgres}. */
export interface PostgresOptions {
  readonly url?: string | (() => string);
  readonly shadowUrl?: string | (() => string);
  readonly pool?: Omit<PoolConfig, "connectionString">;
}

/** The type ids of `date`, `timestamp` and `timestamptz`. */
const DATE_TIME_TYPES = new Set([1082, 1114, 1184]);

type TypeParsers = typeof import("pg").types;
/** The loaded `pg`, whose parsers serve a pool that configures none. */
let pg: typeof import("pg");

/** The pool's type parsers, keeping the text of each date and time beside what they read. */
function withDateTimeText(pool: PoolType): Pick<TypeParsers, "getTypeParser"> {
  const types = (pool as unknown as { options: { types?: TypeParsers } }).options.types ?? pg.types;
  return {
    getTypeParser: ((id: number, format?: "text") => {
      const parse = types.getTypeParser(id, format);
      if (!DATE_TIME_TYPES.has(id) || format === ("binary" as string)) return parse;
      return (text: string) => new DateTimeValue(text, parse(text));
    }) as TypeParsers["getTypeParser"],
  };
}

const URLS = {
  DATABASE_URL: { option: "url", use: "the application database" },
  DATABASE_SHADOW_URL: {
    option: "shadowUrl",
    use: "a disposable database that generate, validate and migration create erase and rebuild",
  },
} as const;

function lazy(value: string | (() => string) | undefined, environment: keyof typeof URLS): string {
  const result = typeof value === "function" ? value() : (value ?? process.env[environment]);
  if (!result) {
    const { option, use } = URLS[environment];
    throw new Error(`PostgreSQL requires ${environment} or the ${option} option: ${use}.`);
  }
  return result;
}

/** One level of a pinned connection: the session itself, a transaction, or a savepoint. */
interface Scope {
  readonly queue: SerialQueue;
  readonly parent?: Scope | undefined;
  readonly inTransaction: boolean;
  active: boolean;
  /** Aborted when this level or an enclosing one is abandoned: its callback failed. */
  readonly ended: AbortSignal;
  readonly end: AbortController;
}
const context = new AsyncLocalStorage<Scope>();

function createScope(inTransaction: boolean, parent?: Scope): Scope {
  const end = new AbortController();
  const ended = parent ? AbortSignal.any([parent.ended, end.signal]) : end.signal;
  // Every queued sibling listens, so the default limit would warn about a busy transaction.
  setMaxListeners(0, ended);
  return { queue: new SerialQueue(), parent, inTransaction, active: true, ended, end };
}

class PgAdapter implements DatabaseAdapter {
  readonly dialect = "postgres";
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

  private typesFor(options: DecodedQueryOptions) {
    const pool = this.pool ?? this.client?.pool;
    return options[LARGE_INTEGER_FIELDS] && pool ? { types: withDateTimeText(pool) } : {};
  }

  async execute<Row>(query: SqlQuery, options: QueryOptions = {}): Promise<ExecutionResult<Row>> {
    if (options.signal?.aborted) throw options.signal.reason;
    this.scope.ended.throwIfAborted();
    const result = await this.send(
      {
        text: query.text,
        values: query.values,
        ...(options.preparedName ? { name: options.preparedName } : {}),
        ...this.typesFor(options),
        ...(options.timeoutMs ? { query_timeout: options.timeoutMs } : {}),
      },
      options.signal,
    );
    return { rows: result.rows as Row[], rowCount: result.rowCount ?? result.rows.length };
  }

  async executeScript(sql: string, options: QueryOptions = {}): Promise<void> {
    if (options.signal?.aborted) throw options.signal.reason;
    this.scope.ended.throwIfAborted();
    await this.send(
      { text: sql, ...(options.timeoutMs ? { query_timeout: options.timeoutMs } : {}) },
      options.signal,
    );
  }

  private async send(config: unknown, signal: AbortSignal | undefined): Promise<QueryResult> {
    if (this.client) return this.request(this.client.query(config, signal));
    if (!signal) return this.request(this.executor.query(config));
    // Cancelling takes knowing which connection runs the statement.
    const client = await this.connect(signal);
    let abandoned: unknown;
    try {
      return await client.query(config, signal);
    } catch (error) {
      // `pg` gives up on a `query_timeout` while the server still runs the statement.
      if ((error as Error).message === "Query read timeout") abandoned = error;
      throw error;
    } finally {
      client.release(abandoned);
    }
  }

  /** Checks a connection out of the pool, giving up the wait when `signal` aborts. */
  private async connect(signal?: AbortSignal): Promise<CheckedOutClient> {
    const pool = this.pool!;
    const pending = this.request(pool.connect());
    if (!signal) return new CheckedOutClient(await pending, pool);
    let abort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return new CheckedOutClient(await Promise.race([pending, aborted]), pool);
    } catch (error) {
      void pending.then(
        (client) => client.release(),
        () => undefined,
      );
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  async *stream<Row>(query: SqlQuery, options: QueryOptions = {}): AsyncIterable<Row> {
    if (options.signal?.aborted) throw options.signal.reason;
    this.scope.ended.throwIfAborted();
    if (!this.client && !this.pool) throw new Error("PostgreSQL streaming requires a pool.");
    const owned = this.client ? undefined : await this.connect();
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
      cursor = new QueryStream(query.text, [...query.values], this.typesFor(options));
      rows = await client.openStream<Row>(cursor, end, this.scope.ended);
    } catch (error) {
      owned?.release();
      throw error;
    }
    try {
      if (owned) {
        this.streams.add(rows);
        this.relieve();
      }
      abort = () => rows.stop(options.signal?.reason);
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted) abort();
      while (true) {
        this.scope.ended.throwIfAborted();
        const part = await rows.next();
        if (part.done) return;
        this.scope.ended.throwIfAborted();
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

  transaction<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    // Not `async`: the caller must get the promise that `queued` can mark as handled.
    if (this.client) return this.queued(this.client, callback, options);
    return this.pooled(callback, options);
  }

  private async pooled<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options: TransactionOptions,
  ): Promise<T> {
    if (!this.pool) throw new Error("PostgreSQL transactions require a pool.");
    const owned = await this.connect();
    try {
      return await this.begin(owned, undefined, callback, options);
    } finally {
      owned.release();
    }
  }

  /**
   * Runs a transaction on the pinned connection after its siblings: they share it, so each must
   * finish before the next one starts. Statements do not queue: they belong to whichever
   * savepoint is open.
   */
  private queued<T>(
    client: CheckedOutClient,
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options: TransactionOptions,
  ): Promise<T> {
    const parent = this.currentScope();
    const signal = options.signal ? AbortSignal.any([options.signal, parent.ended]) : parent.ended;
    return expectedOnAbort(parent.ended, () =>
      parent.queue.run(async () => {
        parent.ended.throwIfAborted();
        return parent.inTransaction
          ? this.savepoint(client, parent, callback, options)
          : this.begin(client, parent, callback, options);
      }, signal),
    );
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
    options: TransactionOptions,
  ): Promise<T> {
    const savepoint = `askr_${Math.random().toString(36).slice(2)}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      // PostgreSQL restores the setting when the savepoint ends.
      if (options.readOnly) await client.query("SET LOCAL transaction_read_only = on");
      parent.ended.throwIfAborted();
      const value = await this.level(client, parent, callback);
      parent.ended.throwIfAborted();
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      return value;
    } catch (error) {
      // An abandoned level is rolled back by its parent, and the connection may be reused.
      if (!parent.ended.aborted) {
        await client.cleanup(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        await client.cleanup(`RELEASE SAVEPOINT ${savepoint}`);
      }
      throw error;
    }
  }

  /**
   * Runs a transaction callback. A successful one returns only once the nested transactions it
   * started have finished, so their writes stay inside. A failed one abandons them instead.
   */
  private async level<T>(
    client: CheckedOutClient,
    parent: Scope | undefined,
    callback: (adapter: DatabaseAdapter) => Promise<T>,
  ): Promise<T> {
    const scope = createScope(true, parent);
    const adapter = new PgAdapter(client, this.identity, undefined, client, scope);
    try {
      const value = await context.run(scope, () => callback(adapter));
      await scope.queue.drained();
      return value;
    } catch (error) {
      scope.end.abort(new Error("The transaction has ended because its callback failed."));
      client.stopAbandonedStream();
      throw error;
    } finally {
      scope.active = false;
    }
  }

  session<T>(callback: (adapter: PgAdapter) => Promise<T>): Promise<T> {
    return this.pinned(callback);
  }

  /** With `discard`, the connection is closed afterwards instead of returning to the pool. */
  private async pinned<T>(
    callback: (adapter: PgAdapter) => Promise<T>,
    discard?: Error,
  ): Promise<T> {
    if (this.client) return callback(this);
    if (!this.pool) throw new Error("PostgreSQL sessions require a pool.");
    const client = await this.connect();
    const adapter = new PgAdapter(client, this.identity, undefined, client);
    try {
      const value = await callback(adapter);
      client.assertHealthy();
      return value;
    } finally {
      await adapter.scope.queue.drained();
      client.release(discard);
    }
  }

  async migrationLock<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options: MigrationLockOptions = {},
  ): Promise<T> {
    assertLockTimeout(options.lockTimeoutMs);
    // A migration may `SET` anything, and resetting it would also undo what a pool hook set.
    const discard = new Error("A migration's connection is not reused.");
    return this.pinned(async (session) => {
      await session.acquireMigrationLock(options);
      try {
        options.signal?.throwIfAborted();
        return await callback(session);
      } finally {
        await session.client!.cleanup(`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`);
      }
    }, discard);
  }

  /**
   * Asks for the lock until it is free. A statement that blocks on it would hold a snapshot, and
   * `CREATE INDEX CONCURRENTLY` in the runner that has the lock waits for every older snapshot:
   * PostgreSQL would end the deadlock by failing one of the two, often the index build.
   */
  async acquireMigrationLock(options: MigrationLockOptions): Promise<void> {
    await waitForMigrationLock(
      async () => {
        const { rows } = await this.execute<{ locked: boolean }>({
          text: `SELECT pg_try_advisory_lock(${MIGRATION_LOCK_KEY}) AS locked`,
          values: [],
        });
        return Boolean(rows[0]?.locked);
      },
      options,
      () => this.migrationLockHolder(),
    );
  }

  private async migrationLockHolder(): Promise<MigrationLockHolder | undefined> {
    const { rows } = await this.execute<{ processId: number; applicationName: string | null }>({
      text: `SELECT l.pid AS "processId", a.application_name AS "applicationName"
FROM pg_locks l LEFT JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
  AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND ((l.classid::bigint << 32) | l.objid::bigint) = ${MIGRATION_LOCK_KEY}`,
      values: [],
    });
    const [holder] = rows;
    if (!holder) return undefined;
    const { processId, applicationName } = holder;
    return { processId, ...(applicationName ? { applicationName } : {}) };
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
  pg = module;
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
  watchClients(pool);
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
