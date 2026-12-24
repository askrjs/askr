import { componentRef, referenced } from "./references";
import { sameSchema } from "./same-schema";

type Json = Record<string, any>;

/** A schema from another document, held until every reference has been read. */
export interface ExternalSchema {
  /** The name it takes unless that is in use. */
  readonly base: string;
  body: Json;
}

export const pascal = (name: string) => {
  let result = name
    .replace(/(^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_, _s, c) => c.toUpperCase())
    .replace(/[^A-Za-z0-9_$]/g, "");
  // A name with letters of another script, or no Latin letter, keeps its letters,
  // or names would look alike. Symbols such as `µ` belong to no script.
  const letters = name.replace(/\p{Script=Common}/gu, "");
  if (
    /[^\P{L}\p{Script=Latin}]/u.test(letters) ||
    (!/[A-Za-z]/.test(result) && /\p{L}/u.test(letters))
  )
    result = name
      .split(/[^$\p{ID_Continue}]+|_+/u)
      .map((part) => part.replace(/^./u, (c) => c.toUpperCase()))
      .join("");
  return /^[^$_\p{ID_Start}]/u.test(result) ? `_${result}` : result;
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

/** The schema of an index signature. `{}` accepts anything, so it needs none. */
export function indexSchema(schema: Record<string, any>): Record<string, any> | undefined {
  const value = schema.additionalProperties;
  return value && typeof value === "object" && !Object.keys(value).every(isAnnotation)
    ? value
    : undefined;
}

/** A schema that says nothing beyond "the same as that one". */
export const isAlias = (schema: Json) =>
  typeof schema?.$ref === "string" &&
  Object.keys(schema).every((key) => key === "$ref" || isAnnotation(key));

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

  const roots = new Map(Object.keys(schemas).map((name) => [pascal(name), name]));
  // What each schema refers to does not depend on the names still to be given.
  const aliased = new Map(names);
  const follow = (schema: Json) => {
    const external = target(schema);
    if (!external) return referenced(document, schema.$ref);
    const root = aliased.get(external);
    return root === undefined ? external.body : schemas[root];
  };
  const same = (external: ExternalSchema, name: string) =>
    sameSchema(external.body, schemas[name], follow);
  // Every comparison with a root component of the same name is made up front.
  const identical = new Set(
    [...externals.values()].filter((external) => {
      const root = roots.get(external.base);
      return root !== undefined && same(external, root);
    }),
  );
  /** Whether a root component is only a way of referring to this schema. */
  const refersTo = (root: string, external: ExternalSchema) => {
    const seen = new Set<Json>();
    for (
      let schema = schemas[root];
      isAlias(schema) && !seen.has(schema);
      schema = follow(schema)
    ) {
      if (target(schema) === external) return true;
      seen.add(schema);
    }
    return false;
  };
  /** The root component of this name, if it cannot stand for this schema. */
  const conflicts = (name: string, external: ExternalSchema) => {
    const root = roots.get(name);
    if (root === undefined) return false;
    if (refersTo(root, external)) return true;
    return name === external.base ? !identical.has(external) : !same(external, root);
  };

  const taken = new Set<string>();
  const bases = new Set([...externals.values()].map(({ base }) => base));
  const numbered = (base: string, unusable: (name: string) => boolean) => {
    let candidate = base;
    for (let suffix = 2; taken.has(candidate) || unusable(candidate); suffix++)
      candidate = `${base}${suffix}`;
    taken.add(candidate);
    return candidate;
  };
  // Schemas that a root component keeps from their own name are numbered first,
  // by where they come from, so the order of the document does not matter.
  const renamed = new Map<ExternalSchema, string>();
  for (const [, external] of [...externals].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (names.has(external) || !conflicts(external.base, external)) continue;
    renamed.set(
      external,
      numbered(
        external.base,
        (name) => bases.has(name) || (roots.has(name) && conflicts(name, external)),
      ),
    );
  }

  // Other names follow the order in which the document reaches each schema.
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
    const candidate =
      renamed.get(external) ?? numbered(external.base, (name) => conflicts(name, external));
    const root = roots.get(candidate);
    names.set(external, root ?? candidate);
    // An identical root component stands in for the external schema.
    if (root !== undefined) return;
    added.push([candidate, external.body]);
    visit(external.body);
  };
  visit(document);

  for (const reference of references) reference.$ref = componentRef(names.get(target(reference)!)!);
  for (const [name, body] of added) schemas[name] = body;
}
