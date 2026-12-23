import type { AnyColumn } from "./schema";

function isJson(column: AnyColumn): boolean {
  return /^jsonb?$/i.test(column.ast.dataType);
}

function jsonText(value: unknown): string {
  const text = JSON.stringify(value) as string | undefined;
  if (text === undefined) throw new TypeError("JSON columns require a JSON value.");
  return text;
}

/** Converts an application value into the value bound for a column. */
export function encodeValue(column: AnyColumn, value: unknown, sqlite: boolean): unknown {
  const codec = column.ast.codec;
  const encoded = codec ? codec.encode(value) : value;
  if (!isJson(column) || encoded === null || encoded === undefined) return encoded;
  // A codec may serialize for itself. On SQLite it exchanges the stored text with the database;
  // on PostgreSQL only the values `pg` would misread are converted.
  if (codec && (sqlite || typeof encoded !== "object")) return encoded;
  return jsonText(encoded);
}

/** Converts a value the database returned for a column into its application value. */
export function decodeValue(column: AnyColumn, value: unknown, sqlite: boolean): unknown {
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
