import type { ObjectSchema, Schema } from "@askrjs/schema";
import type {
  McpContext,
  McpPrimitiveOptions,
  McpRequestEnvironment,
  McpResourceOptions,
} from "./types";

export type RecordValue = Record<string, unknown>;
type Entry = { name: string; options: McpPrimitiveOptions };
export type Tool = Entry & { input: ObjectSchema; output?: Schema; handler: unknown };
export type Resource = { uri: string; options: McpResourceOptions; handler: unknown };
export type Template = {
  template: string;
  options: McpResourceOptions & { complete?: unknown };
  handler: unknown;
};
export type Prompt = Entry & { arguments: ObjectSchema; handler: unknown };
export type Session = {
  client: McpContext["client"];
  capabilities: RecordValue;
  revision: McpContext["protocolRevision"];
};
export interface Registries {
  tools: Map<string, Tool>;
  resources: Map<string, Resource>;
  templates: Template[];
  prompts: Map<string, Prompt>;
  pageSize: number;
}

export const errorCode = {
  invalid: -32600,
  method: -32601,
  params: -32602,
  internal: -32603,
} as const;

export function object(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function failure(id: unknown, code: number, message: string, data?: unknown): RecordValue {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  };
}

export function success(id: unknown, result: unknown): RecordValue {
  return { jsonrpc: "2.0", id, result };
}

export function page<T>(values: readonly T[], cursor: unknown, size: number) {
  const start =
    cursor === undefined
      ? 0
      : typeof cursor === "string" && /^\d+$/.test(cursor)
        ? Number(cursor)
        : NaN;
  if (!Number.isSafeInteger(start) || start < 0 || start > values.length) return undefined;
  const valuesPage = values.slice(start, start + size);
  const next = start + valuesPage.length;
  return { values: valuesPage, ...(next < values.length ? { nextCursor: String(next) } : {}) };
}

export async function visible(
  entry: { options: McpPrimitiveOptions },
  auth: McpRequestEnvironment["auth"],
): Promise<boolean> {
  return entry.options.auth ? (await entry.options.auth(auth)).allowed : true;
}

/**
 * The latest start, at or before `bound`, of `literal` in `value`, or -1. This
 * is Knuth-Morris-Pratt run backwards, so repetitive input cannot make it read
 * a character more than a fixed number of times.
 */
function lastStart(value: string, literal: string, bound: number): number {
  const length = literal.length;
  if (bound < 0 || length === 0) return bound;
  // The literal reversed, as numbers, with the usual table of partial matches.
  const pattern = new Uint16Array(length);
  for (let index = 0; index < length; index += 1)
    pattern[index] = literal.charCodeAt(length - 1 - index);
  const fallback = new Int32Array(length);
  for (let index = 1, matched = 0; index < length; index += 1) {
    while (matched > 0 && pattern[index] !== pattern[matched]) matched = fallback[matched - 1]!;
    if (pattern[index] === pattern[matched]) matched += 1;
    fallback[index] = matched;
  }
  for (let position = bound + length - 1, matched = 0; position >= 0; position -= 1) {
    const next = value.charCodeAt(position);
    while (matched > 0 && next !== pattern[matched]) matched = fallback[matched - 1]!;
    if (next === pattern[matched]) matched += 1;
    if (matched === length) return position;
  }
  return -1;
}

/** The positions of `/` in `value`, or `undefined` when there are not exactly `count`. */
function slashes(value: string, count: number): number[] | undefined {
  const positions: number[] = [];
  for (let at = value.indexOf("/"); at >= 0; at = value.indexOf("/", at + 1)) {
    if (positions.length === count) return undefined;
    positions.push(at);
  }
  return positions.length === count ? positions : undefined;
}

/**
 * Split `value` around a template's literal parts, giving every variable a
 * non-empty run without `/`. Earlier variables take as much as they can, as a
 * greedy pattern would. The work is linear in the length of `value`.
 *
 * No variable holds a `/`, so the slashes of `value` are those of the literals,
 * in order: that fixes where each literal with a slash goes. Every other literal
 * then goes as late as the one after it allows.
 */
function matchVariables(literals: readonly string[], value: string): string[] | undefined {
  const count = literals.length - 1;
  const first = literals[0]!;
  if (count === 0) return value === first ? [] : undefined;
  const last = literals[count]!;
  if (!value.startsWith(first) || !value.endsWith(last)) return undefined;

  const perLiteral = literals.map((literal) => literal.split("/").length - 1);
  const total = perLiteral.reduce((sum, found) => sum + found, 0);
  const positions = slashes(value, total);
  if (!positions) return undefined;

  const captures = Array.from<string>({ length: count });
  let following = value.length - last.length;
  let earlier = total - perLiteral[count]!;
  for (let index = count - 1; index >= 0; index -= 1) {
    const literal = literals[index]!;
    earlier -= perLiteral[index]!;
    const bound = following - literal.length - 1;
    let start: number;
    if (index === 0) start = bound < 0 ? -1 : 0;
    else if (perLiteral[index] === 0) start = lastStart(value, literal, bound);
    else {
      start = positions[earlier]! - literal.indexOf("/");
      if (start > bound || !value.startsWith(literal, start)) return undefined;
    }
    // Every variable needs a character, and the first literal comes before them.
    if (start < (index === 0 ? 0 : first.length + 1)) return undefined;
    captures[index] = value.slice(start + literal.length, following);
    following = start;
  }
  return captures;
}

export function templateMatch(template: string, value: string): Record<string, string> | undefined {
  // Literal parts alternate with `{name}` variables.
  const parts = template.split(/\{([^}]+)\}/);
  const captures = matchVariables(
    parts.filter((_, index) => index % 2 === 0),
    value,
  );
  if (!captures) return undefined;
  try {
    return Object.fromEntries(
      parts
        .filter((_, index) => index % 2 === 1)
        .map((name, index) => [
          // Keys keep the escaped form that handlers have always received.
          name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          decodeURIComponent(captures[index]!),
        ]),
    );
  } catch {
    return undefined;
  }
}
