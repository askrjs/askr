/** Coarse classification assigned to a normalized {@link DatabaseError}. */
export type DatabaseErrorCategory =
  | "constraint"
  | "serialization"
  | "deadlock"
  | "timeout"
  | "cancellation"
  | "connection"
  | "unknown";

/** Uniform error thrown for database failures, produced by {@link normalizeDatabaseError}. */
export class DatabaseError extends Error {
  readonly category: DatabaseErrorCategory;
  readonly code?: string;
  readonly constraint?: string;
  readonly table?: string;
  readonly column?: string;

  constructor(
    message: string,
    options: {
      readonly category: DatabaseErrorCategory;
      readonly cause: unknown;
      readonly code?: string;
      readonly constraint?: string;
      readonly table?: string;
      readonly column?: string;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = "DatabaseError";
    this.category = options.category;
    if (options.code !== undefined) this.code = options.code;
    if (options.constraint !== undefined) this.constraint = options.constraint;
    if (options.table !== undefined) this.table = options.table;
    if (options.column !== undefined) this.column = options.column;
  }
}

interface DriverErrorLike {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly constraint?: unknown;
  readonly table?: unknown;
  readonly column?: unknown;
  readonly name?: unknown;
  readonly errcode?: unknown;
  readonly errstr?: unknown;
}

const CONSTRAINT_CODES = new Set(["23000", "23502", "23503", "23505", "23514", "23P01"]);
const CONNECTION_PREFIXES = ["08", "53", "57P0"];

/**
 * Converts an unknown driver-thrown error (Postgres or SQLite) into a {@link DatabaseError},
 * classifying it by inspecting driver-specific error codes/messages. Passes through values
 * that are already a {@link DatabaseError} unchanged.
 */
export function normalizeDatabaseError(error: unknown): DatabaseError {
  if (error instanceof DatabaseError) return error;
  const value = (error && typeof error === "object" ? error : {}) as DriverErrorLike;
  const code = typeof value.code === "string" ? value.code : undefined;
  const message = typeof value.message === "string" ? value.message : "Database operation failed.";
  const sqliteCode = typeof value.errcode === "number" ? value.errcode : undefined;
  const sqlitePrimary = sqliteCode === undefined ? undefined : sqliteCode & 0xff;
  let category: DatabaseErrorCategory = "unknown";
  if (code && CONSTRAINT_CODES.has(code)) category = "constraint";
  else if (code === "40001") category = "serialization";
  else if (code === "40P01") category = "deadlock";
  else if (code === "57014" || value.name === "AbortError") category = "cancellation";
  else if (
    code === "55P03" ||
    code === "57000" ||
    value.name === "TimeoutError" ||
    // What `pg` reports when `timeoutMs` runs out.
    message === "Query read timeout"
  ) {
    category = "timeout";
  } else if (code && CONNECTION_PREFIXES.some((prefix) => code.startsWith(prefix))) {
    category = "connection";
  } else if (
    sqlitePrimary === 19 ||
    (code === "ERR_SQLITE_ERROR" &&
      /\b(?:constraint|unique|not null|foreign key|check)\b/i.test(message))
  ) {
    category = "constraint";
  } else if (
    sqlitePrimary === 5 ||
    sqlitePrimary === 6 ||
    /database is (?:busy|locked)/i.test(message)
  ) {
    category = "timeout";
  } else if (sqlitePrimary !== undefined && [8, 10, 11, 14, 26].includes(sqlitePrimary)) {
    category = "connection";
  }
  return new DatabaseError(message, {
    category,
    cause: error,
    ...(code === undefined ? {} : { code }),
    ...(typeof value.constraint === "string" ? { constraint: value.constraint } : {}),
    ...(typeof value.table === "string" ? { table: value.table } : {}),
    ...(typeof value.column === "string" ? { column: value.column } : {}),
  });
}
