import type { QueryOptions } from "./adapter";
import type { AnyColumn } from "./schema";

/**
 * Set on the options of a query whose rows the ORM decodes, naming the result fields of `bigint`
 * columns. The built-in adapters then keep what a column's declared type needs: a `bigint` past
 * 2^53 on SQLite, and a date or time as PostgreSQL writes it.
 */
export const BIGINT_FIELDS = Symbol("askr.orm.bigintFields");

export interface DecodedQueryOptions extends QueryOptions {
  readonly [BIGINT_FIELDS]?: ReadonlySet<string>;
}

export function isBigInt(column: AnyColumn | undefined): boolean {
  return column?.ast.dataType === "bigint";
}

/** A PostgreSQL date or time, before it is known whether a column declares it. */
export class DateTimeValue {
  constructor(
    readonly text: string,
    /** What `pg` reads it as. */
    readonly parsed: unknown,
  ) {}
}

/** The value of a result field that no column declares. */
export function undeclaredValue(value: unknown): unknown {
  return value instanceof DateTimeValue ? value.parsed : value;
}

const DATE_TIME = /^(?:date|timestamp with(?:out)? time zone)$/;

function isJson(column: AnyColumn): boolean {
  return /^jsonb?$/i.test(column.ast.dataType);
}

/** Node 26 has `JSON.rawJSON`, which the compile target's library does not declare yet. */
const { rawJSON: rawJson } = JSON as unknown as { rawJSON(text: string): unknown };

function jsonText(value: unknown): string {
  // `JSON.stringify` writes NaN and the infinities as `null`.
  const unwritable = typeof value === "number" && !Number.isFinite(value);
  const text = unwritable
    ? undefined
    : (JSON.stringify(value, (_, entry: unknown) =>
        // A BigInt is a JSON number; its digits are written as they are.
        typeof entry === "bigint" ? rawJson(entry.toString()) : entry,
      ) as string | undefined);
  if (text === undefined) throw new TypeError("JSON columns require a JSON value.");
  return text;
}

/** SQL NULL is not a column value, so it never reaches a codec. */
function isNull(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

/** Converts an application value into the value bound for a column. */
export function encodeValue(column: AnyColumn, value: unknown, sqlite: boolean): unknown {
  if (isNull(value)) return value;
  const codec = column.ast.codec;
  const encoded = codec ? codec.encode(value) : value;
  if (!isJson(column) || isNull(encoded)) return encoded;
  // A codec may serialize for itself. On SQLite it exchanges the stored text with the database;
  // on PostgreSQL only the values `pg` would misread are converted.
  if (codec && (sqlite || typeof encoded !== "object")) return encoded;
  return jsonText(encoded);
}

/** Converts what the driver returned into the type the column builder declares. */
function declaredValue(column: AnyColumn, value: unknown, sqlite: boolean): unknown {
  const type = column.ast.dataType;
  if (value instanceof DateTimeValue) return DATE_TIME.test(type) ? value.text : value.parsed;
  if (isBigInt(column)) {
    const integral =
      typeof value === "number" ? Number.isInteger(value) : /^-?\d+$/.test(String(value));
    return integral ? BigInt(value as number | string) : value;
  }
  // SQLite has no boolean or exact numeric storage.
  if (!sqlite || typeof value !== "number") return value;
  if (type === "boolean") return value !== 0;
  return type.startsWith("numeric") ? String(value) : value;
}

/** Converts a value the database returned for a column into its application value. */
export function decodeValue(column: AnyColumn, value: unknown, sqlite: boolean): unknown {
  if (isNull(value)) return value;
  const declared = declaredValue(column, value, sqlite);
  if (column.ast.codec) return column.ast.codec.decode(declared);
  // `pg` parses JSON itself; SQLite returns the stored text.
  if (!sqlite || !isJson(column) || typeof value !== "string") return declared;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    // Written outside the ORM, or before it serialized JSON columns.
    return value;
  }
}
