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
 * Split `value` around a template's literal parts, giving every variable a
 * non-empty run without `/`. Earlier variables take as much as they can, as a
 * greedy pattern would, but the work stays linear in the length of `value`
 * instead of growing with each way of splitting it.
 */
function matchVariables(literals: readonly string[], value: string): string[] | undefined {
  const count = literals.length - 1;
  const first = literals[0]!;
  if (count === 0) return value === first ? [] : undefined;
  const last = literals[count]!;
  const shortest = literals.reduce((total, literal) => total + literal.length, count);
  if (value.length < shortest || !value.startsWith(first) || !value.endsWith(last))
    return undefined;

  // starts[i][p]: literal i can begin at p and the rest of the template fits.
  const starts: Uint8Array[] = [];
  starts[count] = new Uint8Array(value.length + 1);
  starts[count]![value.length - last.length] = 1;
  for (let index = count - 1; index > 0; index -= 1) {
    const literal = literals[index]!;
    const following = starts[index + 1]!;
    const feasible = new Uint8Array(value.length + 1);
    let next = Infinity;
    let slash = value.length;
    for (let start = value.length - literal.length; start >= 0; start -= 1) {
      const from = start + literal.length;
      if (following[from + 1]) next = from + 1;
      if (value[from] === "/") slash = from;
      if (next <= slash && value.startsWith(literal, start)) feasible[start] = 1;
    }
    starts[index] = feasible;
  }

  const captures: string[] = [];
  let from = first.length;
  for (let index = 1; index <= count; index += 1) {
    const slash = value.indexOf("/", from);
    let end = slash < 0 ? value.length : slash;
    while (end > from && !starts[index]![end]) end -= 1;
    if (end === from) return undefined;
    captures.push(value.slice(from, end));
    from = end + literals[index]!.length;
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
