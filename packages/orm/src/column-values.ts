import type { AnyColumn } from "./schema";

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

/** Converts a value the database returned for a column into its application value. */
export function decodeValue(column: AnyColumn, value: unknown, sqlite: boolean): unknown {
  if (isNull(value)) return value;
  if (column.ast.codec) return column.ast.codec.decode(value);
  // `pg` parses JSON itself; SQLite returns the stored text.
  if (!sqlite || !isJson(column) || typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    // Written outside the ORM, or before it serialized JSON columns.
    return value;
  }
}
