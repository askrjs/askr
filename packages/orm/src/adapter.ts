import type { SqlQuery } from "./sql";

/** Per-query execution options accepted by {@link DatabaseAdapter.execute} and `stream`. */
export interface QueryOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly preparedName?: string;
}

/** Result of executing a query: the returned rows plus the affected/returned row count. */
export interface ExecutionResult<Row = Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount: number;
}

/** The session that holds a migration lock, where the database can say. */
export interface MigrationLockHolder {
  readonly processId: number;
  readonly applicationName?: string;
}

/** How to wait for a migration lock that another runner holds. */
export interface MigrationLockOptions {
  /** Ends the wait; it does not interrupt the callback. */
  readonly signal?: AbortSignal;
  /** The longest to wait. Without it the wait has no limit. */
  readonly lockTimeoutMs?: number;
  /** Called as soon as the lock is found taken, and again while still waiting. */
  readonly onWait?: (wait: {
    readonly durationMs: number;
    readonly holder?: MigrationLockHolder;
  }) => void;
}

/** Low-level connection contract that dialect drivers implement and query/client code runs against. */
export interface DatabaseAdapter {
  readonly dialect?: DialectName;
  readonly identity?: string;
  execute<Row = Record<string, unknown>>(
    query: SqlQuery,
    options?: QueryOptions,
  ): Promise<ExecutionResult<Row>>;
  /** Executes a migration's complete SQL script without interpreting result sets. */
  executeScript?(sql: string, options?: QueryOptions): Promise<void>;
  stream?<Row = Record<string, unknown>>(
    query: SqlQuery,
    options?: QueryOptions,
  ): AsyncIterable<Row>;
  transaction<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T>;
  session?<T>(callback: (adapter: DatabaseAdapter) => Promise<T>): Promise<T>;
  migrationLock?<T>(
    callback: (adapter: DatabaseAdapter) => Promise<T>,
    options?: MigrationLockOptions,
  ): Promise<T>;
  close?(): Promise<void>;
}

/** SQL dialect targeted by a database connection or driver. */
export type DialectName = "postgres" | "sqlite";

/** Internal contract implemented by dialect entrypoints. */
export interface DatabaseDriver {
  readonly dialect: DialectName;
  readonly targetIdentity?: string;
  readonly shadowIdentity?: string;
  open(): Promise<DatabaseAdapter>;
  shadow(): Promise<import("./definition").DatabaseToolingAdapter>;
}

/** Options controlling isolation level, read-only mode, and cancellation of a transaction. */
export interface TransactionOptions {
  readonly isolation?: "read committed" | "repeatable read" | "serializable";
  readonly readOnly?: boolean;
  readonly signal?: AbortSignal;
}

/** Details reported for a single executed operation when telemetry is enabled. */
export interface TelemetryEvent {
  readonly operation: string;
  readonly durationMs: number;
  readonly rowCount?: number;
  readonly error?: unknown;
  readonly sql?: string;
}

/** Telemetry configuration passed to {@link DatabaseOpenOptions}. */
export interface TelemetryOptions {
  readonly includeSql?: boolean;
  readonly onEvent: (event: TelemetryEvent) => void;
}

/** Options accepted when opening a database connection. */
export interface DatabaseOpenOptions {
  readonly telemetry?: TelemetryOptions;
}
