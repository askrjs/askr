import { AsyncLocalStorage } from "node:async_hooks";
import { setMaxListeners } from "node:events";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import type {
  DatabaseAdapter,
  DatabaseDriver,
  ExecutionResult,
  QueryOptions,
  TransactionOptions,
} from "./adapter";
import type { DatabaseToolingAdapter } from "./definition";
import type { SqlQuery } from "./sql";
import { rewritePlaceholders, sqliteSql } from "./placeholders";
import { expectedOnAbort, SerialQueue } from "./serial-queue";

/** Options accepted by {@link sqlite}. */
export interface SqliteOptions {
  readonly filename?: string | (() => string);
}

interface QueueContext {
  active: boolean;
  /** Aborted when this level or an enclosing one is abandoned: its callback failed. */
  readonly ended: AbortSignal;
  readonly end: AbortController;
  readonly parent?: QueueContext | undefined;
  readonly adapter: SqliteAdapter;
  readonly nestedQueue: SerialQueue;
}
const context = new AsyncLocalStorage<QueueContext>();

const sharedQueues = new Map<string, { queue: SerialQueue; users: number }>();

function sqliteQuery(query: SqlQuery): SqlQuery {
  return rewritePlaceholders(query.text, query.values, { sqlite: true });
}

/** Leads with empty named parameters so `node:sqlite` never reads an object value as them. */
function bindings(query: SqlQuery): never[] {
  return [{}, ...query.values] as never[];
}

class SqliteAdapter implements DatabaseAdapter {
  readonly dialect = "sqlite";
  readonly identity: string;
  private readonly queue: SerialQueue;
  private savepoint = 0;
  private closed = false;
  private databaseClosed = false;
  /** Each entry reads one open stream to its end. */
  private readonly streams = new Set<() => void>();

  constructor(
    private readonly database: DatabaseSync,
    identity: string,
    queue = new SerialQueue(),
    private readonly releaseQueue = () => undefined,
  ) {
    this.identity = identity;
    this.queue = queue;
    database.exec("PRAGMA foreign_keys = ON");
  }

  /**
   * The reason to refuse a call from a callback that is still running although its transaction
   * was abandoned. Work left behind by a finished callback still runs on its own.
   */
  private abandoned(): { readonly reason: unknown } | undefined {
    const owner = context.getStore();
    if (owner?.adapter !== this || !owner.active || !owner.ended.aborted) return undefined;
    return { reason: owner.ended.reason };
  }

  private assertNotAbandoned(): void {
    const abandoned = this.abandoned();
    if (abandoned) throw abandoned.reason;
  }

  private currentOwner(): QueueContext | undefined {
    const owner = context.getStore();
    if (owner?.adapter !== this) return undefined;
    for (let scope: QueueContext | undefined = owner; scope; scope = scope.parent) {
      if (!scope.active) return undefined;
    }
    return owner;
  }

  private withOwner<T>(operation: () => Promise<T>, sharedQueue?: SerialQueue): Promise<T> {
    const nestedQueue = sharedQueue ?? new SerialQueue();
    const parent = this.currentOwner();
    const end = new AbortController();
    const ended = parent ? AbortSignal.any([parent.ended, end.signal]) : end.signal;
    setMaxListeners(0, ended);
    const owner = { adapter: this, nestedQueue, active: true, parent, ended, end };
    return context.run(owner, async () => {
      try {
        const result = await operation();
        // A started savepoint must finish before its parent releases the connection.
        if (!sharedQueue) await nestedQueue.drained();
        return result;
      } catch (error) {
        // A failed callback does not wait: whatever it started is refused from here on.
        if (!sharedQueue)
          end.abort(new Error("The transaction has ended because its callback failed."));
        throw error;
      } finally {
        this.settleStreams();
        owner.active = false;
      }
    });
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("SQLite database is closed.");
  }

  /**
   * Reads every open stream into memory before the connection is used again. SQLite leaves the
   * rows of a query undefined when the same connection writes while it is being read.
   */
  private settleStreams(): void {
    for (const settle of this.streams) settle();
  }

  private closeDatabase(): void {
    if (this.databaseClosed) return;
    this.settleStreams();
    this.database.close();
    this.databaseClosed = true;
    this.releaseQueue();
  }

  private bestEffortExec(sql: string): void {
    if (this.closed) return;
    try {
      this.database.exec(sql);
    } catch {
      // Quarantine an unrolled-back connection while preserving the operation
      // error. Closing rolls back its remaining writes and releases file locks.
      this.closed = true;
      try {
        this.closeDatabase();
      } catch {
        // Preserve the operation error; explicit close can retry this cleanup.
      }
    }
  }

  private perform<Row>(query: SqlQuery): ExecutionResult<Row> {
    this.assertOpen();
    this.settleStreams();
    const compiled = sqliteQuery(query);
    const statement = this.database.prepare(compiled.text);
    if (statement.columns().length > 0) {
      const rows = statement.all(...bindings(compiled)) as Row[];
      return { rows, rowCount: rows.length };
    }
    const result = statement.run(...bindings(compiled));
    return { rows: [], rowCount: Number(result.changes) };
  }

  execute<Row>(query: SqlQuery, options: QueryOptions = {}): Promise<ExecutionResult<Row>> {
    if (options.signal?.aborted) return Promise.reject(options.signal.reason);
    const abandoned = this.abandoned();
    if (abandoned) return Promise.reject(abandoned.reason);
    if (this.currentOwner()) return Promise.resolve(this.perform<Row>(query));
    return this.queue.run(async () => {
      if (options.signal?.aborted) throw options.signal.reason;
      return this.perform<Row>(query);
    });
  }

  async executeScript(sql: string, options: QueryOptions = {}): Promise<void> {
    this.assertNotAbandoned();
    const perform = () => {
      this.assertOpen();
      if (options.signal?.aborted) throw options.signal.reason;
      this.settleStreams();
      this.database.exec(sqliteSql(sql));
    };
    if (this.currentOwner()) perform();
    else await this.queue.run(async () => perform());
  }

  async *stream<Row>(query: SqlQuery, options: QueryOptions = {}): AsyncIterable<Row> {
    this.assertNotAbandoned();
    const owner = this.currentOwner();
    const release = owner ? undefined : await this.queue.acquire();
    let cursor: Iterator<unknown> | undefined;
    let rows: unknown[] = [];
    let position = 0;
    let ended = false;
    let failure: { readonly error: unknown } | undefined;
    const end = () => {
      ended = true;
      this.streams.delete(settle);
      release?.();
    };
    const pull = () => {
      try {
        const part = cursor!.next();
        if (part.done) end();
        else rows.push(part.value);
      } catch (error) {
        failure = { error };
        end();
      }
    };
    const settle = () => {
      while (!ended && !options.signal?.aborted) pull();
      if (ended) return;
      failure = { error: options.signal?.reason };
      cursor?.return?.();
      end();
    };
    try {
      this.assertOpen();
      const compiled = sqliteQuery(query);
      const statement = this.database.prepare(compiled.text);
      cursor = statement.iterate(...bindings(compiled));
      this.streams.add(settle);
      if (release) this.queue.onWaiter(settle);
      while (true) {
        if (position === rows.length) {
          rows = [];
          position = 0;
          if (!ended) pull();
        }
        if (position === rows.length) {
          if (failure) throw failure.error;
          return;
        }
        if (options.signal?.aborted) throw options.signal.reason;
        owner?.ended.throwIfAborted();
        yield rows[position++] as Row;
      }
    } finally {
      if (!ended) {
        cursor?.return?.();
        end();
      }
    }
  }

  transaction<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T> {
    const abandoned = this.abandoned();
    if (abandoned) return Promise.reject(abandoned.reason);
    const current = this.currentOwner();
    if (current) {
      const signal = options?.signal
        ? AbortSignal.any([options.signal, current.ended])
        : current.ended;
      return expectedOnAbort(current.ended, () =>
        current.nestedQueue
          .run(async () => {
            current.ended.throwIfAborted();
            return this.currentOwner() ? { result: await this.nested(callback) } : undefined;
          }, signal)
          .then((completed) => (completed ? completed.result : this.transaction(callback))),
      );
    }
    return this.queue.run(async () => {
      this.assertOpen();
      this.database.exec("BEGIN");
      try {
        const result = await this.withOwner(() => callback(this));
        this.assertOpen();
        this.database.exec("COMMIT");
        return result;
      } catch (error) {
        this.bestEffortExec("ROLLBACK");
        throw error;
      }
    });
  }

  async session<T>(callback: (adapter: DatabaseAdapter) => Promise<T>): Promise<T> {
    this.assertOpen();
    const current = this.currentOwner();
    if (current) return this.withOwner(() => callback(this), current.nestedQueue);
    return this.queue.run(() =>
      this.withOwner(() => {
        this.assertOpen();
        return callback(this);
      }),
    );
  }

  migrationLock<T>(callback: (adapter: DatabaseAdapter) => Promise<T>): Promise<T> {
    return this.session(callback);
  }

  private async nested<T>(callback: (adapter: DatabaseAdapter) => Promise<T>): Promise<T> {
    this.assertOpen();
    this.settleStreams();
    const name = `askr_${++this.savepoint}`;
    const parent = this.currentOwner();
    this.database.exec(`SAVEPOINT ${name}`);
    try {
      const result = await this.withOwner(() => callback(this));
      parent?.ended.throwIfAborted();
      this.database.exec(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      // An abandoned level was already rolled back with its parent.
      if (!parent?.ended.aborted) {
        this.bestEffortExec(`ROLLBACK TO SAVEPOINT ${name}`);
        this.bestEffortExec(`RELEASE SAVEPOINT ${name}`);
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.queue.run(async () => {
      this.closed = true;
      this.closeDatabase();
    });
  }
}

function tooling(filename: string): DatabaseToolingAdapter {
  let database = new DatabaseSync(filename);
  let closed = false;
  return {
    identity: filename,
    async reset() {
      if (!closed) database.close();
      database = new DatabaseSync(filename);
      closed = false;
    },
    async execute(sql) {
      database.exec(sqliteSql(sql));
    },
    async introspect() {
      const objects = database
        .prepare(
          "SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as Array<{ type: string; name: string; sql: string | null }>;
      const tables = objects
        .filter((entry) => entry.type === "table")
        .map((entry) => {
          const safeName = entry.name.replaceAll('"', '""');
          const columns = database.prepare(`PRAGMA table_info("${safeName}")`).all() as Array<{
            name: string;
            type: string;
            notnull: number;
            dflt_value: string | null;
            pk: number;
          }>;
          const indexes = database.prepare(`PRAGMA index_list("${safeName}")`).all() as Array<{
            name: string;
            unique: number;
            origin: string;
          }>;
          const uniqueColumns = new Set<string>();
          for (const index of indexes.filter((value) => value.unique && value.origin === "u")) {
            const safeIndex = index.name.replaceAll('"', '""');
            const indexed = database.prepare(`PRAGMA index_info("${safeIndex}")`).all() as Array<{
              name: string;
            }>;
            if (indexed.length === 1) uniqueColumns.add(indexed[0]!.name);
          }
          return {
            schema: "public",
            name: entry.name,
            columns: columns
              .map((column) => ({
                property: column.name,
                name: column.name,
                dataType: column.type.toLowerCase(),
                nullable: !column.notnull && !column.pk,
                primaryKey: Boolean(column.pk),
                unique: uniqueColumns.has(column.name),
                ...(column.dflt_value === null ? {} : { default: column.dflt_value }),
              }))
              .sort((left, right) => left.name.localeCompare(right.name)),
            constraints: [],
          };
        });
      const views = objects
        .filter((entry) => entry.type === "view")
        .map((entry) => ({
          kind: "view" as const,
          schema: "public",
          name: entry.name,
          query: entry.sql?.replace(/^CREATE\s+VIEW\s+[^\s]+\s+AS\s+/i, "") ?? "",
        }));
      return { version: 1, enums: [], tables, views };
    },
    async describe(sql, parameterNames) {
      const statement = database.prepare(
        rewritePlaceholders(sql, parameterNames, { sqlite: true }).text,
      );
      return {
        parameters: [...parameterNames],
        columns: statement.columns().map((column) => ({
          name: column.name,
          dataType: column.type ?? "unknown",
          nullable: true,
        })),
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      database.close();
    },
  };
}

/**
 * Creates a SQLite {@link DatabaseDriver} backed by `node:sqlite`. The filename defaults to
 * `DATABASE_PATH`; its in-memory shadow database is used for migration tooling. The filename is
 * read when it is first needed, so `open()` rejects, not this call, when none is configured.
 */
export function sqlite(options: SqliteOptions = {}): DatabaseDriver {
  const configured = options.filename ?? (() => process.env.DATABASE_PATH ?? "");
  const target = () => {
    const filename = typeof configured === "function" ? configured() : configured;
    if (!filename)
      throw new Error(
        "SQLite requires DATABASE_PATH or the filename option: the application database file.",
      );
    return { filename, identity: filename === ":memory:" ? filename : path.resolve(filename) };
  };
  return {
    dialect: "sqlite",
    get targetIdentity() {
      return target().identity;
    },
    shadowIdentity: ":memory:",
    async open() {
      const { filename, identity } = target();
      const database = new DatabaseSync(filename);
      if (identity === ":memory:") return new SqliteAdapter(database, identity);
      const shared = sharedQueues.get(identity) ?? { queue: new SerialQueue(), users: 0 };
      shared.users += 1;
      sharedQueues.set(identity, shared);
      let released = false;
      return new SqliteAdapter(database, identity, shared.queue, () => {
        if (released) return;
        released = true;
        shared.users -= 1;
        if (shared.users === 0 && sharedQueues.get(identity) === shared)
          sharedQueues.delete(identity);
      });
    },
    async shadow() {
      return tooling(":memory:");
    },
  };
}
