import { AsyncLocalStorage } from "node:async_hooks";
import { setMaxListeners } from "node:events";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type {
  DatabaseAdapter,
  DatabaseDriver,
  ExecutionResult,
  MigrationLockOptions,
  QueryOptions,
  TransactionOptions,
} from "./adapter";
import type { DatabaseToolingAdapter } from "./definition";
import type { SqlQuery } from "./sql";
import { rewritePlaceholders, sqliteSql } from "./placeholders";
import { expectedOnAbort, SerialQueue } from "./serial-queue";
import { readSqliteSchema } from "./sqlite-structure";
import { assertLockTimeout, UNQUEUED_READ } from "./migration-options";
import { waitForMigrationLock } from "./migration-lock";
import { LARGE_INTEGER_FIELDS, type DecodedQueryOptions } from "./column-values";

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

/** How long a migration waits for another connection to finish writing. */
const MIGRATION_BUSY_TIMEOUT_MS = 5000;

/** How many prepared statements a connection keeps for reuse. */
const STATEMENT_CACHE_SIZE = 100;

/**
 * Takes the migration lock: an exclusive lock on a file of its own beside the database. It
 * outlasts transactions, which a non-transactional migration needs, and the operating system
 * releases it when its process ends.
 */
async function lockMigrations(
  database: string,
  options: MigrationLockOptions,
): Promise<() => void> {
  const file = `${database}.migration-lock`;
  // SQLite opens a file it cannot write as read-only, and then BEGIN EXCLUSIVE locks nothing.
  // Asked before opening: closing any other handle on the file would drop this process's lock.
  if (existsSync(file)) {
    if (!writable(file))
      throw new Error(
        `Cannot lock SQLite migrations: ${file} is not writable, so it would not keep other runners out. Make it writable by this user, or remove it while no runner is working.`,
      );
  } else if (!writable(path.dirname(file))) {
    throw unwritableDirectory(path.dirname(file));
  }
  const lock = new DatabaseSync(file);
  try {
    await waitForMigrationLock(() => {
      try {
        lock.exec("BEGIN EXCLUSIVE");
        return true;
      } catch (error) {
        const code = (error as { errcode?: number }).errcode;
        // SQLITE_BUSY, in any of its extended forms.
        if (code !== undefined && (code & 0xff) === 5) return false;
        throw error;
      }
    }, options);
  } catch (error) {
    lock.close();
    throw error;
  }
  return () => lock.close();
}

function writable(file: string): boolean {
  try {
    accessSync(file, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function unwritableDirectory(directory: string, cause?: unknown): Error {
  return new Error(
    `Cannot apply SQLite migrations: the directory ${directory} is not writable, and SQLite creates its lock and journal files there.`,
    { cause },
  );
}

const sharedQueues = new Map<string, { queue: SerialQueue; users: number }>();

function sqliteQuery(query: SqlQuery): SqlQuery {
  return rewritePlaceholders(query.text, query.values, { sqlite: true });
}

/** Leads with empty named parameters so `node:sqlite` never reads an object value as them. */
function bindings(query: SqlQuery): never[] {
  // `node:sqlite` binds no booleans, and SQLite stores them as integers.
  const values = query.values.map((value) => (typeof value === "boolean" ? Number(value) : value));
  return [{}, ...values] as never[];
}

/**
 * Turns the integers of a row read with `setReadBigInts` back into numbers, except in the fields
 * of `bigint` and `numeric` columns, which hold any 64-bit value.
 */
function narrowIntegers(row: unknown, bigFields: ReadonlySet<string>): unknown {
  const record = row as Record<string, unknown>;
  for (const [field, value] of Object.entries(record)) {
    if (typeof value !== "bigint" || bigFields.has(field)) continue;
    if (value > Number.MAX_SAFE_INTEGER || value < Number.MIN_SAFE_INTEGER)
      throw new RangeError(`Value is too large to be represented as a JavaScript number: ${value}`);
    record[field] = Number(value);
  }
  return record;
}

class SqliteAdapter implements DatabaseAdapter {
  readonly dialect = "sqlite";
  readonly identity: string;
  private readonly queue: SerialQueue;
  private savepoint = 0;
  private closed = false;
  private databaseClosed = false;
  /** While set, an outermost transaction takes the write lock as it begins. */
  private migrating = false;
  /** Each entry reads one open stream to its end. */
  private readonly streams = new Set<() => void>();
  /** Prepared statements by their text, the least recently used first. */
  private readonly statements = new Map<string, StatementSync>();
  /** The schema version the kept statements were prepared against. */
  private schemaVersion: unknown;
  private versionQuery?: StatementSync;

  constructor(
    private readonly database: DatabaseSync,
    identity: string,
    /** The file SQLite opened, or an empty string for a database in memory. */
    private readonly file: string,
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
    // A rollback takes the version back, so a later change can reuse the number.
    if (sql.startsWith("ROLLBACK")) this.schemaVersion = undefined;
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

  /**
   * Returns the statement for a text, preparing it once. Only for statements that run to their
   * end before this returns to the caller: a stream reads at its own pace and prepares its own.
   */
  private prepare(text: string): StatementSync {
    // Anything else may change the schema, which a prepared statement describes.
    if (!/^\s*(?:select|insert|update|delete|with)\b/i.test(text)) {
      this.statements.clear();
      return this.database.prepare(text);
    }
    this.refreshSchema();
    let statement = this.statements.get(text);
    if (statement) this.statements.delete(text);
    else statement = this.database.prepare(text);
    this.statements.set(text, statement);
    if (this.statements.size > STATEMENT_CACHE_SIZE)
      this.statements.delete(this.statements.keys().next().value!);
    return statement;
  }

  /**
   * Another connection may have changed the schema. A statement describes its columns before it
   * first runs, so both a kept one and a new one would still name the old columns.
   */
  private refreshSchema(): void {
    this.versionQuery ??= this.database.prepare("PRAGMA schema_version");
    const version = this.versionQuery.get()!["schema_version"];
    if (version === this.schemaVersion) return;
    this.statements.clear();
    // Running a statement that reads the schema makes this connection load the new one.
    this.database.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
    this.schemaVersion = version;
  }

  private perform<Row>(query: SqlQuery, options: DecodedQueryOptions = {}): ExecutionResult<Row> {
    this.assertOpen();
    this.settleStreams();
    const compiled = sqliteQuery(query);
    const statement = this.prepare(compiled.text);
    if (statement.columns().length > 0) {
      const big = options[LARGE_INTEGER_FIELDS];
      // Set every time: a reused statement keeps what was set last.
      statement.setReadBigInts(Boolean(big?.size));
      let rows = statement.all(...bindings(compiled)) as Row[];
      if (big?.size) rows = rows.map((row) => narrowIntegers(row, big) as Row);
      return { rows, rowCount: rows.length };
    }
    const result = statement.run(...bindings(compiled));
    return { rows: [], rowCount: Number(result.changes) };
  }

  execute<Row>(query: SqlQuery, options: QueryOptions = {}): Promise<ExecutionResult<Row>> {
    if (options.signal?.aborted) return Promise.reject(options.signal.reason);
    const abandoned = this.abandoned();
    if (abandoned) return Promise.reject(abandoned.reason);
    if (this.currentOwner()) return Promise.resolve(this.perform<Row>(query, options));
    return this.queue.run(async () => {
      if (options.signal?.aborted) throw options.signal.reason;
      return this.perform<Row>(query, options);
    });
  }

  async executeScript(sql: string, options: QueryOptions = {}): Promise<void> {
    this.assertNotAbandoned();
    const perform = () => {
      this.assertOpen();
      if (options.signal?.aborted) throw options.signal.reason;
      this.settleStreams();
      this.statements.clear();
      if (this.migrating && !this.database.isTransaction) this.runStandalone(sqliteSql(sql));
      else this.database.exec(sqliteSql(sql));
    };
    if (this.currentOwner()) perform();
    else await this.queue.run(async () => perform());
  }

  /**
   * Runs a migration script that has no transaction around it. Whatever it leaves behind, an
   * open transaction or changed foreign key enforcement, is undone so the ledger can be written.
   */
  private runStandalone(sql: string): void {
    try {
      this.database.exec(sql);
      if (this.database.isTransaction) {
        throw new Error("The migration left a transaction open, so it was rolled back.");
      }
    } finally {
      if (this.database.isTransaction) this.bestEffortExec("ROLLBACK");
      if (!this.closed) this.bestEffortExec("PRAGMA foreign_keys = ON");
    }
  }

  async *stream<Row>(query: SqlQuery, options: DecodedQueryOptions = {}): AsyncIterable<Row> {
    const big = options[LARGE_INTEGER_FIELDS];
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
        else rows.push(big?.size ? narrowIntegers(part.value, big) : part.value);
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
      this.refreshSchema();
      const statement = this.database.prepare(compiled.text);
      statement.setReadBigInts(Boolean(big?.size));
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
            return this.currentOwner()
              ? { result: await this.nested(callback, options) }
              : undefined;
          }, signal)
          .then((completed) =>
            completed ? completed.result : this.transaction(callback, options),
          ),
      );
    }
    return this.queue.run(async () => {
      this.assertOpen();
      options?.signal?.throwIfAborted();
      this.database.exec("BEGIN");
      let allowWrites: (() => void) | undefined;
      try {
        if (options?.readOnly) allowWrites = this.refuseWrites();
        const result = await this.withOwner(() => callback(this));
        this.assertOpen();
        this.database.exec("COMMIT");
        return result;
      } catch (error) {
        this.bestEffortExec("ROLLBACK");
        throw error;
      } finally {
        allowWrites?.();
      }
    }, options?.signal);
  }

  /** Makes the connection refuse writes, and returns what restores it. */
  private refuseWrites(): () => void {
    const previous = this.database.prepare("PRAGMA query_only").get()?.["query_only"] ?? 0;
    this.database.exec("PRAGMA query_only = ON");
    return () => this.bestEffortExec(`PRAGMA query_only = ${Number(previous)}`);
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

  /** Reads what is committed. Nothing while this connection has a transaction of its own. */
  [UNQUEUED_READ](query: SqlQuery): unknown[] | undefined {
    if (this.closed || this.database.isTransaction) return undefined;
    const compiled = sqliteQuery(query);
    return this.database.prepare(compiled.text).all(...bindings(compiled));
  }

  async migrationLock<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options: MigrationLockOptions = {},
  ): Promise<T> {
    this.assertOpen();
    assertLockTimeout(options.lockTimeoutMs);
    // The lock is this adapter's already, or no other connection can see the database.
    if (this.migrating && this.currentOwner()) return this.session(callback);
    const file = this.file === "" ? "" : realpathSync(this.file);
    const unlock = file === "" ? undefined : await lockMigrations(file, options);
    try {
      return await this.session(async () => {
        const [previous] = this.perform<{ timeout: number }>({
          text: "PRAGMA busy_timeout",
          values: [],
        }).rows;
        this.database.exec(`PRAGMA busy_timeout = ${MIGRATION_BUSY_TIMEOUT_MS}`);
        this.migrating = true;
        try {
          options.signal?.throwIfAborted();
          return await callback(this);
        } finally {
          this.migrating = false;
          if (!this.databaseClosed) {
            this.bestEffortExec(`PRAGMA busy_timeout = ${previous?.timeout ?? 0}`);
          }
        }
      });
    } catch (error) {
      // SQLITE_READONLY or SQLITE_CANTOPEN, which do not say what could not be written.
      const code = ((error as { errcode?: number }).errcode ?? 0) & 0xff;
      if (file !== "" && (code === 8 || code === 14) && !writable(path.dirname(file)))
        throw unwritableDirectory(path.dirname(file), error);
      throw error;
    } finally {
      unlock?.();
    }
  }

  private async nested<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options: TransactionOptions | undefined,
  ): Promise<T> {
    this.assertOpen();
    this.settleStreams();
    const name = `askr_${++this.savepoint}`;
    const parent = this.currentOwner();
    // A savepoint would begin a deferred transaction, which SQLite may refuse to upgrade.
    const immediate = this.migrating && !this.database.isTransaction;
    this.database.exec(immediate ? "BEGIN IMMEDIATE" : `SAVEPOINT ${name}`);
    let allowWrites: (() => void) | undefined;
    try {
      if (options?.readOnly) allowWrites = this.refuseWrites();
      const result = await this.withOwner(() => callback(this));
      parent?.ended.throwIfAborted();
      this.database.exec(immediate ? "COMMIT" : `RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      // An abandoned level was already rolled back with its parent.
      if (!parent?.ended.aborted) {
        if (immediate) this.bestEffortExec("ROLLBACK");
        else {
          this.bestEffortExec(`ROLLBACK TO SAVEPOINT ${name}`);
          this.bestEffortExec(`RELEASE SAVEPOINT ${name}`);
        }
      }
      throw error;
    } finally {
      allowWrites?.();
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
      return readSqliteSchema(database);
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
  let chosen: { readonly filename: string; readonly identity: string } | undefined;
  // Read at first use and kept, so that one database object never changes files.
  const target = () => {
    if (chosen) return chosen;
    const filename = typeof configured === "function" ? configured() : configured;
    if (!filename)
      throw new Error(
        "SQLite requires DATABASE_PATH or the filename option: the application database file.",
      );
    const identity = filename === ":memory:" ? filename : path.resolve(filename);
    // Node gets what was written, because SQLite reads `:memory:` and `file:` URIs itself. A
    // plain relative path gets the working directory in front, so a later change of directory
    // selects no other file. Its `..` is left for the file system, which follows symlinks first.
    const relative =
      filename !== ":memory:" && !filename.startsWith("file:") && !path.parse(filename).root;
    chosen = {
      filename: relative ? `${process.cwd()}${path.sep}${filename}` : filename,
      identity,
    };
    return chosen;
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
      const file = String(database.prepare("PRAGMA database_list").get()?.["file"] ?? "");
      if (identity === ":memory:") return new SqliteAdapter(database, identity, file);
      const shared = sharedQueues.get(identity) ?? { queue: new SerialQueue(), users: 0 };
      shared.users += 1;
      sharedQueues.set(identity, shared);
      let released = false;
      return new SqliteAdapter(database, identity, file, shared.queue, () => {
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
