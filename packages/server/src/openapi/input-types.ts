import type { JsonSchema } from "./types";

/**
 * Query parameters, path parameters and headers arrive as text. These helpers convert them to
 * the types their declared JSON Schema advertises, so that a client following the generated
 * OpenAPI document is accepted. Text that is not an exact spelling of an advertised type is
 * returned unchanged for the executable schema to reject.
 */

type Components = ReadonlyMap<string, JsonSchema>;
type Node = Readonly<Record<string, unknown>>;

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

function convert(
  value: unknown,
  declaration: unknown,
  components: Components,
  commaSeparated: boolean,
): unknown {
  const nodes = alternatives(declaration, components);
  const arrays = nodes.filter((node) => allows(node, "array"));
  const items = arrays.flatMap((node) => alternatives(node.items, components));
  const item = (entry: unknown) => (typeof entry === "string" ? scalar(entry, items) : entry);
  if (Array.isArray(value)) return arrays.length ? value.map(item) : value;
  if (typeof value !== "string") return value;
  const converted = scalar(value, nodes);
  const isScalar =
    converted !== value ||
    nodes.some((node) => allows(node, "string") || literals(node).includes(value));
  if (isScalar || !arrays.length) return converted;
  // OpenAPI's "simple" style, the default for paths and headers, separates items with commas.
  return (commaSeparated ? value.split(",").map((entry) => entry.trim()) : [value]).map(item);
}

function properties(declaration: JsonSchema): Node {
  return isNode(declaration.properties) ? declaration.properties : {};
}

/** Converts the declared members of a path or query source. */
export function typedValues(
  values: Readonly<Record<string, unknown>>,
  declaration: JsonSchema,
  components: Components,
  source: "path" | "query",
): Record<string, unknown> {
  const output = { ...values };
  for (const [name, property] of Object.entries(properties(declaration))) {
    if (Object.hasOwn(values, name))
      output[name] = convert(values[name], property, components, source === "path");
  }
  return output;
}

/**
 * Reads the declared headers. Every request carries headers its operation does not declare, so
 * those are left out unless the schema asks for additional properties.
 */
export function typedHeaders(
  headers: Headers,
  declaration: JsonSchema,
  components: Components,
): Record<string, unknown> {
  const output: Record<string, unknown> =
    declaration.additionalProperties === false ? {} : Object.fromEntries(headers.entries());
  for (const [name, property] of Object.entries(properties(declaration))) {
    const value = headers.get(name);
    if (value !== null) output[name] = convert(value, property, components, true);
  }
  return output;
}
