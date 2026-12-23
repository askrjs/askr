/**
 * What `askr generate` does with the parts of a document that it does not act
 * on, and what it says about them.
 *
 * A format is an annotation: it never stops generation. The generator checks the
 * string formats that `@askrjs/schema` implements and ignores the numeric
 * formats of OpenAPI. It names every other one in a warning.
 */
export const CHECKED_STRING_FORMATS: ReadonlySet<unknown> = new Set([
  "uuid",
  "email",
  "uri",
  "uri-reference",
  "date",
  "date-time",
  "byte",
  "binary",
]);
const UNCHECKED_KNOWN_FORMATS: ReadonlySet<unknown> = new Set([
  "int32",
  "int64",
  "float",
  "double",
]);
const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];
const CONTENT_KEYWORDS = ["contentEncoding", "contentMediaType"];
const ANNOTATIONS = new Set([
  "title",
  "description",
  "example",
  "examples",
  "default",
  "deprecated",
  "format",
  ...CONTENT_KEYWORDS,
]);

type Json = Record<string, any>;
type Visit = (schema: any, at: string) => any;

const isObject = (value: unknown): value is Json => !!value && typeof value === "object";
const isChecked = (schema: Json) =>
  CHECKED_STRING_FORMATS.has(schema.format) && [schema.type].flat().includes("string");

// A document may come from anywhere, so nothing in it can drive the terminal or
// reorder a line: control, direction and other invisible characters are escaped.
const unprintable = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
const escaped = (character: string) => {
  const code = character.codePointAt(0)!.toString(16);
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
};
const shortened = (text: string) => (text.length > 60 ? `${text.slice(0, 60)}...` : text);
const printable = (text: string) => shortened(text).replace(unprintable, escaped);
const quoted = (text: string) => JSON.stringify(shortened(text)).replace(unprintable, escaped);
const pointerPart = (part: string) => printable(part.replace(/~/g, "~0").replace(/\//g, "~1"));

const mapValues = (object: Json, map: (value: any, key: string) => unknown): Json =>
  Object.fromEntries(Object.entries(object).map(([key, value]) => [key, map(value, key)]));

/** A schema with `visit` applied to each schema directly inside it. */
function mapChildren(schema: Json, at: string, visit: Visit): Json {
  const result = { ...schema };
  if (isObject(schema.properties))
    result.properties = mapValues(schema.properties, (child, name) =>
      visit(child, `${at}/properties/${pointerPart(name)}`),
    );
  for (const key of ["items", "additionalProperties"])
    if (isObject(schema[key])) result[key] = visit(schema[key], `${at}/${key}`);
  for (const key of ["oneOf", "anyOf", "allOf"])
    if (Array.isArray(schema[key]))
      result[key] = schema[key].map((child, index) => visit(child, `${at}/${key}/${index}`));
  return result;
}

/** A document with `visit` applied to every schema, components first. */
function mapSchemas(document: Json, visit: Visit): Json {
  const sorted = (object: Json) => Object.fromEntries(Object.entries(object).sort());
  const parameters = (list: unknown, at: string) =>
    Array.isArray(list)
      ? list.map((parameter, index) =>
          parameter?.schema
            ? { ...parameter, schema: visit(parameter.schema, `${at}/${index}/schema`) }
            : parameter,
        )
      : list;
  const body = (value: any, at: string) =>
    isObject(value?.content)
      ? {
          ...value,
          content: mapValues(value.content, (media, type) =>
            media?.schema
              ? {
                  ...media,
                  schema: visit(media.schema, `${at}/content/${pointerPart(type)}/schema`),
                }
              : media,
          ),
        }
      : value;
  const result = { ...document };
  if (isObject(document.components?.schemas))
    result.components = {
      ...document.components,
      schemas: mapValues(sorted(document.components.schemas), (schema, name) =>
        visit(schema, `#/components/schemas/${pointerPart(name)}`),
      ),
    };
  if (isObject(document.paths))
    result.paths = mapValues(sorted(document.paths), (item, path) => {
      if (!isObject(item)) return item;
      const base = `#/paths/${pointerPart(path)}`;
      return mapValues(item, (value, key) => {
        if (key === "parameters") return parameters(value, `${base}/parameters`);
        if (!METHODS.includes(key) || !isObject(value)) return value;
        const at = `${base}/${key}`;
        const operation: Json = { ...value };
        if (value.parameters)
          operation.parameters = parameters(value.parameters, `${at}/parameters`);
        if (value.requestBody) operation.requestBody = body(value.requestBody, `${at}/requestBody`);
        if (isObject(value.responses))
          operation.responses = mapValues(value.responses, (response, status) =>
            body(response, `${at}/responses/${pointerPart(status)}`),
          );
        return operation;
      });
    });
  return result;
}

/**
 * A schema reduced to what constrains its values once formats and other
 * annotations are gone, and a list of those that the generator does not check.
 */
function reduce(
  schema: any,
  schemas: Json,
  at: string,
  unchecked: string[],
  seen: ReadonlySet<string>,
): unknown {
  if (!isObject(schema)) return schema;
  if (schema.format !== undefined && (schema.$ref || !isChecked(schema)))
    unchecked.push(`${at}/format/${schema.format}`);
  for (const key of CONTENT_KEYWORDS)
    if (schema[key] !== undefined) unchecked.push(`${at}/${key}/${schema[key]}`);
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.split("/").at(-1)!.replace(/~1/g, "/").replace(/~0/g, "~");
    if (seen.has(name) || !Object.hasOwn(schemas, name)) return { $ref: name };
    return reduce(schemas[name], schemas, at, unchecked, new Set(seen).add(name));
  }
  const reduced = mapChildren(schema, at, (child, path) =>
    reduce(child, schemas, path, unchecked, seen),
  );
  return Object.fromEntries(
    Object.entries(reduced)
      .filter(([key]) => !ANNOTATIONS.has(key) && !key.startsWith("x-"))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/**
 * `oneOf` branches that differ only in what is not checked accept the same
 * values, so `oneOf` would reject every one of them. They are read as `anyOf`.
 */
export function relaxUncheckedOneOf(document: Json): Json {
  const schemas: Json = document.components?.schemas ?? {};
  const relax: Visit = (schema, at) => {
    if (!isObject(schema)) return schema;
    const result = mapChildren(schema, at, relax);
    if (!Array.isArray(schema.oneOf) || schema.anyOf) return result;
    const alike = new Map<string, { branch: unknown; unchecked: string }[]>();
    schema.oneOf.forEach((branch, index) => {
      const unchecked: string[] = [];
      const shape = JSON.stringify(reduce(branch, schemas, "", unchecked, new Set()));
      const group = alike.get(shape) ?? [];
      group.push({ branch: result.oneOf[index], unchecked: JSON.stringify(unchecked) });
      alike.set(shape, group);
    });
    let relaxed = false;
    const branches = [...alike.values()].flatMap((group) => {
      const values = group.map(({ branch }) => branch);
      if (new Set(group.map(({ unchecked }) => unchecked)).size === 1) return values;
      relaxed = true;
      return [{ anyOf: values }];
    });
    if (!relaxed) return result;
    const { oneOf: _oneOf, ...rest } = result;
    return branches.length === 1
      ? { ...rest, ...(branches[0] as Json) }
      : { ...rest, oneOf: branches };
  };
  return mapSchemas(document, relax);
}

/**
 * Whether an operation answers with a redirect and never with a 2xx response. It
 * is meant to be opened as a page: a call with `fetch` would follow the redirect
 * and could not decode what it reached.
 */
export function redirectsOnly(operation: Json): boolean {
  const statuses = Object.keys(operation.responses ?? {});
  return (
    statuses.some((status) => /^3\d\d$/.test(status)) &&
    !statuses.some((status) => /^2\d\d$/.test(status))
  );
}

/** One warning for each thing that `askr generate` leaves unchecked or out. */
export function generationWarnings(document: Json): string[] {
  const warnings = new Map<string, string>();
  const note = (key: string, label: string, at: string) => {
    if (!warnings.has(key)) warnings.set(key, `${label} is not checked; first found at ${at}`);
  };
  const visit: Visit = (schema, at) => {
    if (!isObject(schema)) return schema;
    const { format } = schema;
    const beside = ["$ref", "oneOf", "anyOf", "allOf"].find((key) => schema[key] !== undefined);
    if (typeof format === "string") {
      if (beside && CHECKED_STRING_FORMATS.has(format))
        note(
          `beside ${beside} ${format}`,
          `format ${quoted(format)} beside ${beside}`,
          `${at}/format`,
        );
      else if (!CHECKED_STRING_FORMATS.has(format) && !UNCHECKED_KNOWN_FORMATS.has(format))
        note(`format ${format}`, `Unknown format ${quoted(format)}`, `${at}/format`);
    }
    for (const keyword of CONTENT_KEYWORDS) {
      const value = schema[keyword];
      if (typeof value === "string")
        note(`${keyword} ${value}`, `${keyword} ${quoted(value)}`, `${at}/${keyword}`);
    }
    return mapChildren(schema, at, visit);
  };
  mapSchemas(document, visit);
  const redirects: string[] = [];
  for (const [, item] of Object.entries<any>(document.paths ?? {}).sort())
    for (const method of METHODS) {
      const operation = item?.[method];
      if (operation && redirectsOnly(operation))
        redirects.push(printable(String(operation.operationId)));
    }
  return [
    ...warnings.values(),
    ...(redirects.length
      ? [
          `Left out of the client, because they only redirect and are meant to be opened as a page: ${redirects.join(", ")}`,
        ]
      : []),
  ];
}
