type Json = Record<string, any>;

/** A schema from another document, held until every reference has been read. */
export interface ExternalSchema {
  /** The name it takes unless that is in use. */
  readonly base: string;
  body: Json;
}

export const pascal = (name: string) => {
  const result = name
    .replace(/(^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_, _s, c) => c.toUpperCase())
    .replace(/[^A-Za-z0-9_$]/g, "");
  return /^\d/.test(result) ? `_${result}` : result;
};

const annotations = new Set([
  "title",
  "description",
  "example",
  "examples",
  "default",
  "deprecated",
  "externalDocs",
]);
export const isAnnotation = (key: string) => annotations.has(key) || key.startsWith("x-");

/** A schema that says nothing beyond "the same as that one". */
const isAlias = (schema: Json) =>
  typeof schema?.$ref === "string" &&
  Object.keys(schema).every((key) => key === "$ref" || isAnnotation(key));

const componentRef = (name: string) =>
  `#/components/schemas/${name.replace(/%/g, "%25").replace(/~/g, "~0").replace(/\//g, "~1")}`;

/**
 * Names the external schemas, adds them to the root components and points every
 * reference at its component. `externals` is keyed by the `$ref` that stands for
 * each one until now.
 */
export function addExternalSchemas(
  document: Json,
  externals: ReadonlyMap<string, ExternalSchema>,
): void {
  const schemas: Json = document.components.schemas;
  const target = (schema: Json) => externals.get(schema?.$ref);
  const names = new Map<ExternalSchema, string>();

  // A root schema that is only a reference to an external one of its own name is
  // that schema, so it takes the body instead of referring to itself.
  for (const name of Object.keys(schemas).sort()) {
    const root = schemas[name];
    if (!isAlias(root)) continue;
    let body = root;
    for (
      let next = target(body);
      next && next.base === pascal(name) && !names.has(next);
      next = isAlias(body) ? target(body) : undefined
    ) {
      names.set(next, name);
      body = next.body;
    }
    if (body !== root) {
      const { $ref: _ref, ...described } = root;
      schemas[name] = { ...body, ...described };
    }
  }

  // Other names follow the order in which the document reaches each schema.
  const taken = new Set<string>();
  const added: [string, Json][] = [];
  const references: Json[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    const external = target(value as Json);
    if (external) {
      references.push(value as Json);
      if (!names.has(external)) name(external);
    }
    for (const [key, child] of Object.entries(value)) if (key !== "x-adapter-group") visit(child);
  };
  const name = (external: ExternalSchema) => {
    let candidate = external.base;
    for (let suffix = 2; taken.has(candidate); suffix++) candidate = `${external.base}${suffix}`;
    taken.add(candidate);
    names.set(external, candidate);
    if (Object.hasOwn(schemas, candidate)) return;
    added.push([candidate, external.body]);
    visit(external.body);
  };
  visit(document);

  for (const reference of references) reference.$ref = componentRef(names.get(target(reference)!)!);
  for (const [name, body] of added) schemas[name] = body;
}
