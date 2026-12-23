/**
 * A format is an annotation: it never stops generation. `askr generate` checks
 * the string formats that `@askrjs/schema` implements and ignores the numeric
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

type Json = Record<string, any>;
const escape = (part: string | number) => String(part).replace(/~/g, "~0").replace(/\//g, "~1");

/** One warning for each unknown format or content annotation, naming where it first occurs. */
export function annotationWarnings(document: Json): string[] {
  const warnings = new Map<string, string>();
  const note = (keyword: string, value: unknown, at: string) => {
    if (typeof value !== "string") return;
    const label = `${keyword === "format" ? "Unknown format" : keyword} ${JSON.stringify(value)}`;
    if (!warnings.has(label))
      warnings.set(label, `${label} is not checked; first found at ${at}/${keyword}`);
  };
  const visit = (schema: unknown, at: string): void => {
    if (!schema || typeof schema !== "object") return;
    const value = schema as Json;
    if (!CHECKED_STRING_FORMATS.has(value.format) && !UNCHECKED_KNOWN_FORMATS.has(value.format))
      note("format", value.format, at);
    note("contentEncoding", value.contentEncoding, at);
    note("contentMediaType", value.contentMediaType, at);
    for (const [name, child] of Object.entries(value.properties ?? {}))
      visit(child, `${at}/properties/${escape(name)}`);
    visit(value.items, `${at}/items`);
    visit(value.additionalProperties, `${at}/additionalProperties`);
    for (const key of ["oneOf", "anyOf", "allOf"])
      value[key]?.forEach((child: unknown, index: number) => visit(child, `${at}/${key}/${index}`));
  };
  const parameters = (list: Json[] | undefined, at: string) =>
    list?.forEach((parameter, index) => visit(parameter.schema, `${at}/${index}/schema`));
  const content = (media: Json | undefined, at: string) => {
    for (const [type, value] of Object.entries<Json>(media ?? {}))
      visit(value.schema, `${at}/content/${escape(type)}/schema`);
  };
  for (const [name, schema] of Object.entries(document.components?.schemas ?? {}).sort())
    visit(schema, `#/components/schemas/${escape(name)}`);
  for (const [path, item] of Object.entries<Json>(document.paths ?? {}).sort()) {
    const base = `#/paths/${escape(path)}`;
    parameters(item.parameters, `${base}/parameters`);
    for (const [method, operation] of Object.entries<Json>(item)) {
      if (method === "parameters" || !operation || typeof operation !== "object") continue;
      parameters(operation.parameters, `${base}/${method}/parameters`);
      content(operation.requestBody?.content, `${base}/${method}/requestBody`);
      for (const [status, response] of Object.entries<Json>(operation.responses ?? {}))
        content(response.content, `${base}/${method}/responses/${status}`);
    }
  }
  return [...warnings.values()];
}
