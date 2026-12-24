import type { Issue, ParseOptions } from "@askrjs/schema";
import type { JsonSchema, Schema } from "./types";

/**
 * Query parameters, path parameters, headers and form fields arrive as text. A schema that accepts the text
 * keeps it. Where it does not, these helpers convert to the types the declared JSON Schema
 * advertises, so that a client following the generated OpenAPI document is accepted. Text that
 * is not an exact spelling of an advertised type is left for the executable schema to reject.
 */

type Components = ReadonlyMap<string, JsonSchema>;
type Node = Readonly<Record<string, unknown>>;
type Parsed = ReturnType<Schema["safeParse"]>;

/** The components of the API that registered a named schema, for use where no API is at hand. */
export const registeredComponents = new WeakMap<object, Components>();

const componentPrefix = "#/components/schemas/";
const integerText = /^-?(?:0|[1-9]\d*)$/;
const numberText = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function isNode(value: unknown): value is Node {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Flattens references and combinators into the schemas a value may be matched against. */
function alternatives(
  value: unknown,
  components: Components,
  seen: Set<unknown> = new Set(),
): Node[] {
  if (!isNode(value) || seen.has(value)) return [];
  seen.add(value);
  const reference = value.$ref;
  const nested = [value.anyOf, value.oneOf, value.allOf].flatMap((list) =>
    Array.isArray(list) ? list : [],
  );
  if (typeof reference === "string" && reference.startsWith(componentPrefix))
    nested.push(components.get(reference.slice(componentPrefix.length)));
  return [value, ...nested.flatMap((item) => alternatives(item, components, seen))];
}

function literals(node: Node): readonly unknown[] {
  if (Array.isArray(node.enum)) return node.enum;
  return Object.hasOwn(node, "const") ? [node.const] : [];
}

function allows(node: Node, type: string): boolean {
  if (literals(node).length) return false;
  return Array.isArray(node.type) ? node.type.includes(type) : node.type === type;
}

function scalar(text: string, nodes: readonly Node[]): unknown {
  // A value that may be a string stays one.
  if (nodes.some((node) => allows(node, "string") || literals(node).includes(text))) return text;
  if (text === "true" || text === "false") {
    const value = text === "true";
    return nodes.some((node) => allows(node, "boolean") || literals(node).includes(value))
      ? value
      : text;
  }
  if (!numberText.test(text)) return text;
  const value = Number(text);
  // An integer that cannot be held exactly would silently become a different one.
  const exactInteger = integerText.test(text) && Number.isSafeInteger(value);
  const accepted = nodes.some(
    (node) =>
      (allows(node, "number") && Number.isFinite(value)) ||
      (allows(node, "integer") && exactInteger) ||
      (literals(node).includes(value) && (!Number.isInteger(value) || exactInteger)),
  );
  return accepted ? value : text;
}

/** The next spelling to try for a rejected value, or the value itself when there is none. */
function retype(
  value: unknown,
  declaration: unknown,
  components: Components,
  commaSeparated: boolean,
  convertible: (index: number) => boolean,
): unknown {
  const nodes = alternatives(declaration, components);
  const arrays = nodes.filter((node) => allows(node, "array"));
  if (typeof value === "string") {
    const converted = scalar(value, nodes);
    const isString = nodes.some((node) => allows(node, "string") || literals(node).includes(value));
    if (converted !== value || isString || !arrays.length) return converted;
    // OpenAPI's "simple" style, the default for paths and headers, separates items with commas.
    // Items stay text here, so that an item schema that parses text gets it.
    return commaSeparated ? value.split(",").map((entry) => entry.trim()) : [value];
  }
  // A single uploaded file fills an array of them, unless one file is also allowed.
  if (value instanceof Blob && !nodes.some((node) => allows(node, "string")))
    return arrays.length ? [value] : value;
  if (!Array.isArray(value) || !arrays.length) return value;
  const items = arrays.flatMap((node) => alternatives(node.items, components));
  const next = value.map((entry, index) =>
    typeof entry === "string" && convertible(index) ? scalar(entry, items) : entry,
  );
  return next.some((entry, index) => entry !== value[index]) ? next : value;
}

/** Retries of one source, enough to list, convert and then finish a parser's arrays. */
const maxRetries = 5;

/** What earlier retries of one source already pointed at. */
interface History {
  readonly names: Set<string>;
  /** The highest item index converted in each array. */
  readonly items: Map<string, number>;
}

/** The rejected names, each with its rejected item indices. */
function rejections(issues: readonly Issue[]): Map<string, Set<number>> {
  const output = new Map<string, Set<number>>();
  for (const { path } of issues) {
    if (!path.length) continue;
    const name = String(path[0]);
    let items = output.get(name);
    if (!items) output.set(name, (items = new Set()));
    if (typeof path[1] === "number") items.add(path[1]);
  }
  return output;
}

/**
 * The items to convert. A parser that reveals another bad item after a retry reports them one
 * at a time, so the rest are converted together, sparing items it has already moved past.
 */
function itemsToConvert(
  value: readonly unknown[],
  rejected: ReadonlySet<number>,
  converted: number | undefined,
): (index: number) => boolean {
  if (!rejected.size) return () => true;
  let first = Number.POSITIVE_INFINITY;
  for (const index of rejected)
    if (typeof value[index] === "string") first = Math.min(first, index);
  if (converted === undefined || first === Number.POSITIVE_INFINITY)
    return (index) => rejected.has(index);
  return first > converted ? (index) => index >= first : () => true;
}

/** Re-types the values the issues point at, or every value when they point at none. */
function retypeRejected(
  values: Readonly<Record<string, unknown>>,
  issues: readonly Issue[],
  declaration: JsonSchema,
  components: Components,
  commaSeparated: boolean,
  history: History,
): Record<string, unknown> | undefined {
  const rejected = rejections(issues);
  // A parser that only now rejects a value it was given before has more to say than it
  // reports, so everything left is converted at once.
  const piecemeal =
    history.names.size > 0 &&
    [...rejected.keys()].some(
      (name) => !history.names.has(name) && typeof values[name] === "string",
    );
  const names = rejected.size && !piecemeal ? rejected.keys() : Object.keys(values);
  // The source may be declared by reference, or composed of several objects.
  const roots = alternatives(declaration, components);
  const declaredProperty = (name: string): unknown => {
    let found = roots.flatMap(({ properties }) =>
      isNode(properties) && Object.hasOwn(properties, name) ? [properties[name]] : [],
    );
    if (!found.length)
      found = roots.flatMap((root) =>
        isNode(root.additionalProperties) ? [root.additionalProperties] : [],
      );
    return found.length > 1 ? { anyOf: found } : found[0];
  };
  let next: Record<string, unknown> | undefined;
  for (const name of names) {
    if (!Object.hasOwn(values, name)) continue;
    const property = declaredProperty(name);
    if (!isNode(property)) continue;
    const current = values[name];
    const convertible = Array.isArray(current)
      ? itemsToConvert(current, rejected.get(name) ?? new Set(), history.items.get(name))
      : () => true;
    const value = retype(current, property, components, commaSeparated, convertible);
    if (value === current) continue;
    (next ??= { ...values })[name] = value;
    if (Array.isArray(current) && Array.isArray(value))
      history.items.set(
        name,
        value.reduce(
          (highest: number, entry, index) => (entry === current[index] ? highest : index),
          history.items.get(name) ?? 0,
        ),
      );
  }
  for (const name of rejected.keys()) history.names.add(name);
  return next;
}

/** Parses a spelling of the request that the schema was not given before. */
function attempt(
  schema: Schema,
  values: Record<string, unknown>,
  options: ParseOptions | undefined,
): Parsed | undefined {
  try {
    return schema.safeParse(values, options);
  } catch {
    // A parser written for text may throw on a converted value. Keep the text's result.
    return undefined;
  }
}

/**
 * Parses one transport source. The text is offered first, so a schema that accepts it sees
 * exactly what arrived. `declared` gives a second reading of the source when the first is
 * rejected.
 */
export function parseSource(
  schema: Schema,
  received: Record<string, unknown>,
  components: Components,
  source: "path" | "query" | "header" | "form",
  declared?: () => Record<string, unknown>,
  options?: ParseOptions,
): Parsed {
  let result = schema.safeParse(received, options);
  if (result.success) return result;
  let values = received;
  if (declared) {
    values = declared();
    result = attempt(schema, values, options) ?? result;
  }
  const history: History = { names: new Set(), items: new Map() };
  for (let retry = 0; retry < maxRetries && !result.success; retry += 1) {
    const next = retypeRejected(
      values,
      result.issues,
      schema.jsonSchema,
      components,
      source === "path" || source === "header",
      history,
    );
    if (!next) break;
    const retried = attempt(schema, next, options);
    if (!retried) break;
    values = next;
    result = retried;
  }
  return result;
}

/**
 * Reads the declared headers by their declared names. Every request carries headers its
 * operation does not declare, so those are left out unless the schema asks for additional ones.
 */
export function declaredHeaders(
  headers: Headers,
  declaration: JsonSchema,
): Record<string, unknown> {
  const output: Record<string, unknown> =
    declaration.additionalProperties === false ? {} : Object.fromEntries(headers.entries());
  for (const name of Object.keys(isNode(declaration.properties) ? declaration.properties : {})) {
    const value = headers.get(name);
    if (value !== null) output[name] = value;
  }
  return output;
}
