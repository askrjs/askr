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
  if (sqlite || !isJson(column) || encoded === null || encoded === undefined) return encoded;
  // A codec may serialize for itself, so only values the driver would misread are converted.
  if (codec && typeof encoded !== "object") return encoded;
  return jsonText(encoded);
}
