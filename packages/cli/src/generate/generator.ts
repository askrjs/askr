import { cp, mkdir, lstat, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";
import {
  createSiblingStage,
  swapStagedDirectoryLocked,
  withDirectoryTargetLock,
} from "../directory-swap";
import {
  addExternalSchemas,
  indexSchema,
  isAnnotation,
  pascal,
  type ExternalSchema,
} from "./external-schemas";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  CHECKED_STRING_FORMATS,
  generationWarnings,
  redirectsOnly,
  relaxUncheckedOneOf,
} from "./formats";
import { repairIndexSignatures } from "./index-signatures";
import { pointerPart, resolvePartReferences } from "./references";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load } from "js-yaml";

type Json = Record<string, any>;
const OWNED = [
  ".askr-generated.json",
  "schemas.ts",
  "operations.ts",
  "api.ts",
  "index.ts",
] as const;
const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"] as const;
const identifier = /^[A-Za-z_$][\w$]*$/;
const pointer = (...parts: (string | number)[]) =>
  `#/${parts.map((p) => String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
export class GenerationError extends Error {}
const fail = (message: string, at: string, operationId?: string): never => {
  throw new GenerationError(`${operationId ? `${operationId}: ` : ""}${message} at ${at}`);
};
type SchemaReferenceCollector = {
  requestNames?: ReadonlyMap<string, string>;
  add(name: string): void;
};
// `index.ts` re-exports these files, so an empty one still has to be a module.
const moduleSource = (source: string) => (source.trim() ? source : "export {};\n");
// A schema may be named `Array`, so each file decides how to spell the global one
// once it knows what it declares and imports. Generated text never has this
// character otherwise, because `JSON.stringify` escapes it.
const ARRAY = "\u0001";
const spellArray = (source: string, declared: { has(name: string): boolean }) =>
  source.replaceAll(ARRAY, declared.has("Array") ? "globalThis.Array" : "Array");
const freeName = (name: string, taken: { has(name: string): boolean }) => {
  let free = name;
  for (let suffix = 2; taken.has(free); suffix++) free = `${name}_${suffix}`;
  return free;
};
// A property type repeated in an index signature would double the output at each
// level of nesting, so a long one gets a name. The name is made from the schema
// and the lines of its type, so it is the same in every file and whatever the
// order of keys. No other generated name has `$` before a letter or digit.
type Shared = { types: Map<string, string>; digests: Record<Direction, WeakMap<object, string>> };
const sharedTypes = new WeakMap<Json, Shared>();
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
/** Identifies what a schema says in one direction, whatever the order of its keys. */
function digest(value: unknown, direction: Direction, known: WeakMap<object, string>): string {
  if (!value || typeof value !== "object") return JSON.stringify(value) ?? "";
  let result = known.get(value);
  if (result === undefined) {
    const parts = Array.isArray(value)
      ? value.map((item) => digest(item, direction, known))
      : Object.keys(value)
          .sort()
          .filter((key) => !omitted((value as Json)[key] ?? {}, direction))
          .map((key) => {
            const item = (value as Json)[key];
            const unordered = key === "required" && Array.isArray(item);
            return `${key}:${digest(unordered ? [...item].sort() : item, direction, known)}`;
          });
    known.set(value, (result = sha256(JSON.stringify([Array.isArray(value), parts]))));
  }
  return result;
}
function shareType(schemas: Json, schema: Json, direction: Direction, type: string): string {
  let shared = sharedTypes.get(schemas);
  if (!shared) {
    const digests = { request: new WeakMap(), response: new WeakMap() };
    sharedTypes.set(schemas, (shared = { types: new Map(), digests }));
  }
  const lines = type.split("\n").sort().join("\n");
  const name = `Shared$${sha256(digest(schema, direction, shared.digests[direction]) + lines)}`;
  if (!shared.types.has(name)) shared.types.set(name, type);
  return name;
}
const helpers = {
  // The type `T` itself where all of `P` fits it, as TypeScript sees it, and both
  // otherwise.
  With$Properties:
    "type With$Properties<P, T> = [globalThis.Exclude<P, T>] extends [never] ? T : T | P;",
  // An optional property reads as `undefined` unless `exactOptionalPropertyTypes` is set.
  Absent$Property:
    "type Absent$Property = { a: undefined } extends { a?: never } ? undefined : never;",
};
/**
 * Adds to a file the declarations of the shared types and helpers that it uses.
 * `api.ts` and group modules export theirs: TypeScript does not count a use in
 * the type arguments of `import("...").Schema`, and would report them as unused.
 * `index.ts` re-exports the other files, so they cannot.
 */
function declareShared(schemas: Json, source: string, exported = false): string {
  const prefix = exported ? "export " : "";
  const types = sharedTypes.get(schemas)?.types;
  const used = new Set<string>();
  const visit = (text: string) => {
    for (const [name] of text.matchAll(/Shared\$[0-9a-f]{16}/g))
      if (!used.has(name) && types?.has(name)) {
        used.add(name);
        visit(types.get(name)!);
      }
  };
  visit(source);
  const declarations = [...used]
    .sort()
    .map((name) => `\n${prefix}type ${name} = ${types!.get(name)};\n`);
  const text = source + declarations.join("");
  return (
    text +
    Object.entries(helpers)
      .filter(([name]) => text.includes(name))
      .map(([, declaration]) => `\n${prefix}${declaration}\n`)
      .join("")
  );
}
const omitted = (property: Json, direction: Direction) =>
  direction === "request" ? property.readOnly : property.writeOnly;
/** The keywords that the validator reads as saying nothing about a value. */
const ANNOTATION_KEYWORDS = [
  "title",
  "description",
  "example",
  "examples",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
  "format",
  "contentEncoding",
  "contentMediaType",
];
/** A schema such as `{}`, which every value matches. */
const acceptsAnything = (schema: Json) =>
  Object.keys(schema).every(
    (key) => key === "nullable" || ANNOTATION_KEYWORDS.includes(key) || isAnnotation(key),
  );
// A schema that is left out is not `{}`: the document has not said what it holds.
const given = (schema: Json | undefined, at: string): Json =>
  schema ?? fail("Unsupported schema without a type", at);
/**
 * An `allOf` whose members declare every key that is accepted. `askr openapi`
 * writes it for `schema.allOf` of objects that reject unknown keys.
 */
const closesMembers = (schema: Json) => !!schema.allOf && schema.unevaluatedProperties === false;
/** Whether an `allOf` is an object, whatever its members let through. */
const isObjectAllOf = (schema: Json) =>
  closesMembers(schema) || (!!schema.allOf && schema.type === "object");
/** Per document: which components accept `null`, so that each is looked at once. */
const nullableComponents = new WeakMap<Json, Map<string, boolean>>();
/** Whether `null` is accepted, as far as the members of an `allOf` can be. */
function acceptsNull(schemas: Json, schema: Json): boolean {
  if (schema.nullable === true) return true;
  if (schema.$ref) {
    const name = pointerPart(String(schema.$ref).split("/").at(-1)!);
    if (!Object.hasOwn(schemas, name)) return false;
    let known = nullableComponents.get(schemas);
    if (!known) nullableComponents.set(schemas, (known = new Map()));
    let accepts = known.get(name);
    if (accepts === undefined) {
      known.set(name, false);
      known.set(name, (accepts = acceptsNull(schemas, schemas[name])));
    }
    return accepts;
  }
  const branches = schema.oneOf ?? schema.anyOf;
  if (branches) return branches.some((branch: Json) => acceptsNull(schemas, branch));
  if (schema.allOf)
    return !isObjectAllOf(schema) && schema.allOf.every((item: Json) => acceptsNull(schemas, item));
  return schema.type === "null" || (Array.isArray(schema.type) && schema.type.includes("null"));
}
/**
 * Whether an `allOf` that is an object needs telling so, because every one of
 * its members would let `null` through.
 */
const losesType = (schemas: Json, schema: Json) =>
  isObjectAllOf(schema) && schema.allOf.every((item: Json) => acceptsNull(schemas, item));
/**
 * The types of a type array that an `enum` or `const` beside it leaves possible,
 * so that `null` is not one unless they list it.
 */
function typesOf(schema: Json): string[] {
  if (schema.const === undefined && !schema.enum) return schema.type;
  const values: unknown[] = (schema.enum ?? [schema.const]).filter(
    (value: unknown) => schema.const === undefined || value === schema.const,
  );
  const types = schema.type.filter((type: string) =>
    values.some((value) =>
      type === "integer"
        ? Number.isInteger(value)
        : (value === null ? "null" : typeof value) === type,
    ),
  );
  // With none left, the schema is reported as it is.
  return types.length ? types : schema.type;
}
/** Whether a schema's type is a union, which `&` would otherwise split. */
function rendersUnion(schema: Json): boolean {
  if (schema.nullable === true) return true;
  if (schema.$ref) return false;
  if (Array.isArray(schema.type)) return new Set(schema.type).size > 1;
  if (schema.const !== undefined) return false;
  if (schema.enum) return schema.enum.length > 1;
  const choices = schema.oneOf ?? schema.anyOf;
  if (choices) return choices.length > 1 || (choices.length === 1 && rendersUnion(choices[0]));
  return schema.allOf?.length === 1 && rendersUnion(schema.allOf[0]);
}

function schemaType(
  schemas: Json,
  schema: Json,
  at: string,
  direction: "request" | "response" = "response",
  references?: SchemaReferenceCollector,
): string {
  if (schema.nullable === true) {
    const { nullable, ...rest } = schema;
    return `(${schemaType(schemas, rest, at, direction, references)}) | null`;
  }
  if (schema.$ref) {
    const name = /^#\/components\/schemas\/([^/]+)$/.exec(String(schema.$ref))?.[1];
    if (name === undefined || !Object.hasOwn(schemas, pointerPart(name)))
      fail(`Unusable schema reference ${schema.$ref}`, at);
    const base = pascal(pointerPart(name!));
    const typeName = direction === "request" ? (references?.requestNames?.get(base) ?? base) : base;
    references?.add(typeName);
    return typeName;
  }
  if (Array.isArray(schema.type)) {
    const possible = typesOf(schema);
    const includesNull = possible.includes("null");
    const variants = [...new Set(possible.filter((value) => value !== "null"))];
    const rendered = variants.map((variant) =>
      schemaType(schemas, { ...schema, type: variant, nullable: false }, at, direction, references),
    );
    if (includesNull) rendered.push("null");
    if (rendered.length === 0) fail("Schema type array must not be empty", at);
    return [...new Set(rendered)].join(" | ");
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum)
    return schema.enum.map((value: unknown) => JSON.stringify(value)).join(" | ") || "never";
  for (const key of ["oneOf", "anyOf", "allOf"])
    if (schema[key]?.length === 0) fail(`${key} needs at least one schema`, `${at}/${key}`);
  if (schema.oneOf || schema.anyOf)
    return (schema.oneOf ?? schema.anyOf)
      .map((item: Json, i: number) =>
        schemaType(
          schemas,
          item,
          `${at}/${schema.oneOf ? "oneOf" : "anyOf"}/${i}`,
          direction,
          references,
        ),
      )
      .join(" | ");
  if (schema.allOf) {
    const types: string[] = schema.allOf.map((item: Json, i: number) => {
      const type = schemaType(schemas, item, `${at}/allOf/${i}`, direction, references);
      return schema.allOf.length > 1 && rendersUnion(item) ? `(${type})` : type;
    });
    // Members that declare nothing still only let an object through.
    if (isObjectAllOf(schema) && types.every((type) => type === "unknown")) return "{\n\n}";
    const joined = types.join(" & ");
    return losesType(schemas, schema) ? `(${joined}) & object` : joined;
  }
  let type = "never";
  if (schema.type === "string") type = "string";
  else if (schema.type === "number" || schema.type === "integer") type = "number";
  else if (schema.type === "boolean") type = "boolean";
  else if (schema.type === "null") type = "null";
  else if (schema.type === "array" || schema.items)
    type = `${ARRAY}<${schemaType(schemas, given(schema.items, `${at}/items`), `${at}/items`, direction, references)}>`;
  else if (
    schema.type === "object" ||
    schema.properties ||
    schema.additionalProperties !== undefined
  ) {
    const required = new Set(schema.required ?? []);
    const declared = Object.entries<Json>(schema.properties ?? {}).filter(
      ([, value]) => !omitted(value, direction),
    );
    const types = declared.map(([key, value]) =>
      schemaType(schemas, value, `${at}/properties/${key}`, direction, references),
    );
    let signature: string | undefined;
    const additional = indexSchema(schema);
    if (additional) {
      const index = schemaType(
        schemas,
        additional,
        `${at}/additionalProperties`,
        direction,
        references,
      );
      // TypeScript requires every declared property to fit the index signature.
      // It decides which of their types have to join it.
      const union = new Set<string>();
      const members = new Set(/[{(<&]/.test(index) ? [index] : index.split(" | "));
      types.forEach((type, i) => {
        if (members.has(type)) return;
        if (type.includes("{") && type.length > 120)
          types[i] = shareType(schemas, declared[i]![1], direction, type);
        union.add(types[i]!);
      });
      if (declared.some(([key]) => !required.has(key))) union.add("Absent$Property");
      const joined = union.size ? `With$Properties<${[...union].join(" | ")}, ${index}>` : index;
      signature = `  [key: string]: ${joined};`;
    }
    const properties = declared.map(
      ([key], i) => `  ${JSON.stringify(key)}${required.has(key) ? "" : "?"}: ${types[i]};`,
    );
    if (signature) properties.push(signature);
    type = `{\n${properties.join("\n")}\n}`;
  } else if (!schema.type && acceptsAnything(schema)) type = "unknown";
  else if (!schema.type) fail("Unsupported schema without a type", at);
  else fail(`Unsupported schema type ${schema.type}`, at);
  return type;
}
/** The components that a schema's type names outside any object or array. */
function directReferences(schema: Json): string[] {
  if (!schema || typeof schema !== "object") return [];
  if (schema.nullable === true) {
    const { nullable: _nullable, ...rest } = schema;
    return directReferences(rest);
  }
  if (schema.$ref) return [pointerPart(String(schema.$ref).split("/").at(-1)!)];
  if (Array.isArray(schema.type))
    return schema.type.flatMap((type: string) =>
      type === "null" ? [] : directReferences({ ...schema, type }),
    );
  if (schema.const !== undefined || schema.enum) return [];
  return (schema.oneOf ?? schema.anyOf ?? schema.allOf ?? []).flatMap(directReferences);
}
/** Whether any component leads back to itself. */
function refersToItself(schemas: Json): boolean {
  const next = new Map(
    Object.entries(schemas).map(([name, schema]) => [
      name,
      [...JSON.stringify(schema).matchAll(/"#\/components\/schemas\/([^"/]+)"/g)].map((match) =>
        pointerPart(match[1]!),
      ),
    ]),
  );
  const done = new Set<string>();
  const open = new Set<string>();
  const leadsBack = (name: string): boolean => {
    if (open.has(name)) return true;
    if (done.has(name)) return false;
    open.add(name);
    const found = (next.get(name) ?? []).some(leadsBack);
    open.delete(name);
    done.add(name);
    return found;
  };
  return Object.keys(schemas).some(leadsBack);
}
// TypeScript rejects a type alias that names itself this way, and its validator
// would never return.
function rejectCircularAliases(schemas: Json) {
  const done = new Set<string>();
  const open = new Set<string>();
  const visit = (name: string) => {
    if (done.has(name) || !Object.hasOwn(schemas, name)) return;
    if (open.has(name))
      fail(
        `Schema ${name} refers to itself without an object or array in between`,
        pointer("components", "schemas", name),
      );
    open.add(name);
    for (const next of directReferences(schemas[name])) visit(next);
    open.delete(name);
    done.add(name);
  };
  for (const name of Object.keys(schemas).sort()) visit(name);
}
/** The suffixes of the types an operation declares, in the order it declares them. */
function operationTypeSuffixes(pathItem: Json, operation: Json): string[] {
  const locations = new Set(
    [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])].map((p) => p?.in),
  );
  return [
    ...["path", "query", "header"].filter((location) => locations.has(location)).map(pascal),
    ...(operation.requestBody ? ["Body"] : []),
    ...responseSchema(operation, "", true).map(([status]) => `Response${status}`),
    ...responseSchema(operation, "", false).map(([status]) => `Error${pascal(status)}`),
  ];
}
/**
 * Names every operation type. Schema names come first; a type that would repeat
 * one, or repeat another operation's type, gets a numbered suffix.
 */
function operationTypeNames(paths: Json, taken: Set<string>) {
  const declarations: { key: string; name: string }[] = [];
  for (const path of Object.keys(paths).sort())
    for (const method of METHODS) {
      const operation = paths[path]?.[method];
      if (typeof operation?.operationId !== "string" || redirectsOnly(operation)) continue;
      for (const suffix of operationTypeSuffixes(paths[path], operation))
        declarations.push({
          key: `${operation.operationId}\0${suffix}`,
          name: pascal(operation.operationId) + suffix,
        });
    }
  const names = new Map<string, string>();
  const repeated = declarations.filter(({ key, name }) => {
    if (taken.has(name)) return true;
    taken.add(name);
    names.set(key, name);
    return false;
  });
  for (const { key, name } of repeated) {
    const free = freeName(name, taken);
    taken.add(free);
    names.set(key, free);
  }
  return names;
}
function responseSchema(operation: Json, at: string, success: boolean) {
  const entries = Object.entries<Json>(operation.responses ?? {})
    .filter(([status]) => (status === "default" ? !success : success === /^2\d\d$/.test(status)))
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  return entries;
}
type Direction = "request" | "response";
// In a validator, `member` marks a schema inside an `allOf` that closes its
// members: an object there accepts only the keys that it declares itself. A
// union there is supported when its objects say what they do with other keys.
type ValidatorEmitter = (value: Json, at: string, direction: Direction, member?: boolean) => string;
const NUMERIC_KEYWORDS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
];
/** The keywords that constrain one type. */
const TYPE_KEYWORDS: Record<string, { options: string[]; structural: string[] }> = {
  string: { options: ["minLength", "maxLength", "pattern"], structural: [] },
  number: { options: NUMERIC_KEYWORDS, structural: [] },
  integer: { options: NUMERIC_KEYWORDS, structural: [] },
  array: { options: ["minItems", "maxItems", "uniqueItems"], structural: ["items"] },
  object: {
    options: ["minProperties", "maxProperties"],
    structural: ["properties", "additionalProperties", "required"],
  },
  boolean: { options: [], structural: [] },
  null: { options: [], structural: [] },
};
const schemaName = (ref: unknown) => pointerPart(String(ref).split("/").at(-1)!);
const target = (schemas: Json, schema: Json): Json | undefined => schemas[schemaName(schema.$ref)];

/** What a discriminator property may hold. Without `literals`, any string. */
type PropertyLimit = { literals?: Set<unknown> };

const intersect = (left: Set<unknown> | undefined, right: Set<unknown> | undefined) =>
  left && right ? new Set([...left].filter((value) => right.has(value))) : (left ?? right);

/**
 * The limit of a property schema, followed through `$ref` and `allOf`, or
 * `undefined` if anything else constrains it.
 */
function propertyLimit(schemas: Json, schema: Json, seen: Set<Json>): PropertyLimit | undefined {
  if (!schema || seen.has(schema)) return undefined;
  const inside = new Set(seen).add(schema);
  if (schema.$ref) return propertyLimit(schemas, target(schemas, schema)!, inside);
  const listed: unknown[] | undefined =
    schema.const !== undefined ? [schema.const] : (schema.enum ?? undefined);
  const known = Object.keys(schema).every(
    (key) =>
      ["type", "const", "enum", "allOf"].includes(key) ||
      (key !== "readOnly" &&
        key !== "writeOnly" &&
        (ANNOTATION_KEYWORDS.includes(key) || isAnnotation(key))),
  );
  if (!known || CHECKED_STRING_FORMATS.has(schema.format)) return undefined;
  if (!listed && !schema.allOf && schema.type !== "string") return undefined;
  let literals = listed && new Set(listed);
  for (const item of schema.allOf ?? []) {
    const part = propertyLimit(schemas, item, inside);
    if (!part) return undefined;
    literals = intersect(literals, part.literals);
  }
  return { literals };
}

/**
 * How a plain object schema, with its own properties or `allOf` inheritance,
 * limits a property. `undefined` if it is of another form.
 */
function objectLimit(
  schemas: Json,
  schema: Json,
  property: string,
): (PropertyLimit & { required: boolean }) | undefined {
  let required = false;
  let limit: PropertyLimit | undefined;
  let resolved = true;
  const visit = (part: Json, seen: Set<Json>) => {
    if (!part || seen.has(part)) return void (resolved = false);
    const inside = new Set(seen).add(part);
    if (part.$ref) return void visit(target(schemas, part)!, inside);
    const types = [part.type ?? "object"].flat();
    if (
      part.oneOf ||
      part.anyOf ||
      part.enum ||
      part.const !== undefined ||
      part.items ||
      !types.includes("object") ||
      types.some((type) => type !== "object" && type !== "null")
    )
      return void (resolved = false);
    required ||= !!part.required?.includes(property);
    if (part.properties && Object.hasOwn(part.properties, property)) {
      const own = propertyLimit(schemas, part.properties[property], new Set());
      if (!own) resolved = false;
      else limit = { literals: intersect(limit?.literals, own.literals) };
    }
    for (const item of part.allOf ?? []) visit(item, inside);
  };
  visit(schema, new Set());
  return resolved && limit ? { ...limit, required } : undefined;
}

/** The values a schema may accept, by one property. Without `values`, any. */
type Accepted = { values?: Set<unknown>; null: boolean };

const apart = (left: Accepted, right: Accepted) =>
  !(left.null && right.null) &&
  (left.values?.size === 0 ||
    right.values?.size === 0 ||
    (!!left.values && !!right.values && [...left.values].every((v) => !right.values!.has(v))));

/** What a member of a union accepts, taking a union apart into its members. */
function accepted(
  schemas: Json,
  schema: Json,
  property: string,
  at: string,
  seen: Set<Json>,
): Accepted {
  const orNull = acceptsNull(schemas, schema);
  if (seen.has(schema)) return { null: orNull };
  const inside = new Set(seen).add(schema);
  if (schema.$ref) {
    const to = pointer("components", "schemas", schemaName(schema.$ref));
    const found = accepted(schemas, target(schemas, schema)!, property, to, inside);
    return { ...found, null: found.null || orNull };
  }
  const members: Json[] | undefined = schema.oneOf ?? schema.anyOf;
  if (members) {
    const own = schema.oneOf && schema.discriminator?.propertyName === property;
    const parts = own
      ? discriminate(schemas, schema, at, inside).members
      : members.map((item, i) =>
          accepted(
            schemas,
            item,
            property,
            `${at}/${schema.oneOf ? "oneOf" : "anyOf"}/${i}`,
            inside,
          ),
        );
    const values = parts.every((part) => part.values)
      ? new Set(parts.flatMap((part) => [...part.values!]))
      : undefined;
    return { values, null: orNull };
  }
  if (schema.type === "null") return { values: new Set(), null: true };
  const limit = objectLimit(schemas, schema, property);
  return { values: limit?.required ? limit.literals : undefined, null: orNull };
}

/** The names of the schemas that unions lead to, their members included. */
function unionNames(schemas: Json, members: Json[], names = new Set<string>()): Set<string> {
  for (const member of members) {
    let schema: Json | undefined = member;
    if (member.$ref) {
      const name = schemaName(member.$ref);
      if (names.has(name)) continue;
      names.add(name);
      schema = schemas[name];
    }
    unionNames(schemas, schema?.oneOf ?? schema?.anyOf ?? [], names);
  }
  return names;
}

/**
 * Which tags to narrow each member of a `oneOf` to, and what each then accepts.
 * A member is narrowed only if it takes any string there: to the values that the
 * mapping gives it, and else to its schema name. Members of other forms than
 * plain objects, unions and `null` leave the whole `oneOf` as it is.
 */
function discriminate(schemas: Json, schema: Json, at: string, seen = new Set<Json>()) {
  const property: unknown = schema.discriminator.propertyName;
  if (typeof property !== "string")
    fail("discriminator needs a propertyName", `${at}/discriminator`);
  const names = unionNames(schemas, schema.oneOf);
  const mapped = new Map<string, string[]>();
  for (const [tag, value] of Object.entries(schema.discriminator.mapping ?? {})) {
    const text = String(value);
    const name = names.has(text)
      ? text
      : /^#\/components\/schemas\/[^/]+$/.test(text)
        ? schemaName(text)
        : undefined;
    if (name === undefined || !names.has(name))
      fail(
        "discriminator mapping must name a member of oneOf",
        at + pointer("discriminator", "mapping", tag).slice(1),
      );
    mapped.set(name!, [...(mapped.get(name!) ?? []), tag]);
  }
  const limits = schema.oneOf.map((member: Json) => {
    let body: Json | undefined = member;
    for (const passed = new Set(); body?.$ref && !passed.has(body);) {
      passed.add(body);
      body = target(schemas, body);
    }
    if (body?.oneOf || body?.anyOf || body?.type === "null") return "other";
    return objectLimit(schemas, member, property as string);
  });
  const narrowable = limits.every(Boolean);
  const tags: (string[] | undefined)[] = schema.oneOf.map((member: Json, i: number) => {
    const limit = limits[i];
    if (!narrowable || !member.$ref || limit === "other" || limit.literals || !limit.required)
      return undefined;
    const name = schemaName(member.$ref);
    return mapped.get(name) ?? [name];
  });
  const members: Accepted[] = schema.oneOf.map((member: Json, i: number) =>
    tags[i]
      ? { values: new Set(tags[i]), null: acceptsNull(schemas, member) }
      : accepted(schemas, member, property as string, `${at}/oneOf/${i}`, seen),
  );
  return { tags, members };
}

/** `discriminate`, refusing members that one value could still both match. */
function discriminatorTags(schemas: Json, schema: Json, at: string) {
  if (schema.discriminator === undefined) return [];
  const { tags, members } = discriminate(schemas, schema, at);
  for (let i = 0; i < members.length; i++)
    for (let j = i + 1; j < members.length; j++)
      if (!apart(members[i]!, members[j]!))
        fail(
          `discriminator cannot tell oneOf/${i} and oneOf/${j} apart (make ${JSON.stringify(schema.discriminator.propertyName)} required in each member, as a plain string or a distinct const or enum, and let at most one member be null)`,
          `${at}/discriminator`,
        );
  return tags;
}

/** The schema that the `null` of a type array is checked against. */
function nullPart(schema: Json): Json {
  const others = new Set(
    schema.type.flatMap((type: string) => {
      const keywords = type === "null" ? undefined : TYPE_KEYWORDS[type];
      return keywords ? [...keywords.options, ...keywords.structural] : [];
    }),
  );
  return {
    ...Object.fromEntries(Object.entries(schema).filter(([key]) => !others.has(key))),
    type: "null",
  };
}

function validatorExpression(
  value: Json,
  at: string,
  direction: Direction,
  reference: (ref: string, at: string, direction: Direction, member: boolean) => string,
  members: ReturnType<typeof memberCheck>,
  schemas: Json,
  member = false,
): string {
  const render = (child: Json, path: string, inMember = false) =>
    validatorExpression(child, path, direction, reference, members, schemas, inMember);
  if (value.format !== undefined && typeof value.format !== "string")
    fail("Expected a string", at + "/format");
  const check = (...keys: string[]) => {
    for (const key of Object.keys(value)) {
      // Beside `oneOf`, `discriminator` picks the member. Elsewhere it is a hint.
      const ignored = isAnnotation(key) || key === "discriminator";
      if (!ANNOTATION_KEYWORDS.includes(key) && !keys.includes(key) && !ignored)
        fail(`Unsupported JSON validation keyword ${key}`, at + pointer(key).slice(1));
    }
  };
  if (value.$ref) {
    check("$ref");
    return reference(value.$ref, at, direction, member);
  }
  const branches = value.oneOf ?? value.anyOf;
  if (
    member &&
    (value.nullable === true ||
      (branches && !branches.every(members.fits)) ||
      "const" in value ||
      value.enum ||
      (value.type !== undefined && value.type !== "object") ||
      value.items)
  )
    fail("allOf with unevaluatedProperties: false supports only object and allOf members", at);
  if (value.nullable === true) {
    const { nullable, ...rest } = value;
    return `s.nullable(${render(rest, at)})`;
  }
  if (Array.isArray(value.type))
    return `s.anyOf(${typesOf(value)
      .map((type: string) => render(type === "null" ? nullPart(value) : { ...value, type }, at))
      .join(", ")})`;
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    if (!value[key]) continue;
    const closes = key === "allOf" && closesMembers(value);
    if (closes) {
      check(key, "nullable", "type", "unevaluatedProperties");
      if (value.type !== "object")
        fail("unevaluatedProperties: false needs type object beside allOf", at + "/type");
    } else if (key === "allOf" && value.type === "object") check(key, "nullable", "type");
    else check(key, "nullable");
    const inMember = closes || (key === "allOf" && member);
    const tags = key === "oneOf" ? discriminatorTags(schemas, value, at) : undefined;
    // A closed object beside the member accepts no key on its behalf, and only
    // the member's own tags.
    const tagged = (child: Json, expression: string, accepted: string[] | undefined) => {
      if (!accepted) return expression;
      const literals = accepted.map((tag) => `s.literal(${JSON.stringify(tag)})`);
      const values = literals.length === 1 ? literals[0] : `s.anyOf(${literals.join(", ")})`;
      const property = JSON.stringify(value.discriminator.propertyName);
      const narrowed = `s.allOf(${expression}, s.object({ [${property}]: ${values} }, { additionalProperties: false }))`;
      return acceptsNull(schemas, child) ? `s.nullable(${narrowed})` : narrowed;
    };
    const rendered = value[key].map((child: Json, i: number) => {
      const path = at + "/" + key + "/" + i;
      return tagged(child, render(child, path, inMember), tags?.[i]);
    });
    // Rejects what is not an object, and accepts no key on another member's behalf.
    if (closes ? members.losesType(value) : key === "allOf" && value.type === "object")
      rendered.push("s.object({}, { additionalProperties: false })");
    return `s.${key}(${rendered.join(", ")})`;
  }
  if ("const" in value || value.enum) {
    check("type", "enum", "const", "nullable");
    const values = value.enum ?? [value.const];
    if (
      values.some((v: unknown) => v !== null && !["string", "boolean", "number"].includes(typeof v))
    )
      fail("Unsupported non-scalar literal", at);
    const choices = values.filter(
      (v: unknown) =>
        (!("const" in value) || v === value.const) &&
        (!value.type ||
          (value.type === "integer"
            ? Number.isInteger(v)
            : (v === null ? "null" : typeof v) === value.type)),
    );
    if (!choices.length) fail("Empty literal schema", at);
    const literals = choices.map((v: unknown) => `s.literal(${JSON.stringify(v)})`);
    return literals.length === 1 ? literals[0] : `s.anyOf(${literals.join(", ")})`;
  }
  if (!member && value.type === undefined && !value.items && acceptsAnything(value))
    return "s.raw<unknown>({}, (data) => ({ success: true, data }))";
  const type = value.type ?? (value.items ? "array" : "object");
  const { options, structural } = TYPE_KEYWORDS[type] ?? { options: [], structural: [] };
  check("type", "nullable", ...options, ...structural);
  const args = Object.fromEntries(options.filter((k) => k in value).map((k) => [k, value[k]]));
  // Any other format is only an annotation, so it is left out of the validator.
  if (type === "string" && CHECKED_STRING_FORMATS.has(value.format)) args.format = value.format;
  if (type === "string" && "pattern" in value) {
    try {
      // With the `u` flag, as `@askrjs/schema` compiles it.
      new RegExp(value.pattern, "u");
    } catch (error) {
      fail(
        `Invalid regular expression with the u flag (${(error as Error).message})`,
        at + "/pattern",
      );
    }
  }
  for (const key of options) {
    if (!(key in args)) continue;
    if (key === "pattern") {
      if (typeof args[key] !== "string") fail("Expected a string", at + "/" + key);
    } else if (key === "uniqueItems") {
      if (typeof args[key] !== "boolean") fail("Expected a boolean", at + "/" + key);
    } else if (
      !Number.isFinite(args[key]) ||
      (key === "multipleOf" && args[key] <= 0) ||
      (/Length$|Items$|Properties$/.test(key) && (!Number.isInteger(args[key]) || args[key] < 0))
    ) {
      fail("Unsupported numeric constraint", at + "/" + key);
    }
  }
  if (type === "array")
    return `s.array(${render(value.items, at + "/items")}, ${JSON.stringify(args)})`;
  if (type === "object") {
    const required = new Set<string>(value.required ?? []);
    for (const name of required) {
      if (!Object.hasOwn(value.properties ?? {}, name))
        fail("Required property needs a declared schema", at + "/required");
    }
    const fields = Object.entries<Json>(value.properties ?? {}).flatMap(([name, child]) => {
      if (direction === "request" ? child.readOnly : child.writeOnly) return [];
      const parsed = render(child, at + pointer("properties", name).slice(1));
      return [
        `[${JSON.stringify(name)}]: ${required.has(name) ? parsed : `s.optional(${parsed})`}`,
      ];
    });
    // `{}` accepts anything, as `true` does. A member of an `allOf` that closes
    // its members has to say so, or other keys are not its own.
    const additional =
      indexSchema(value) ??
      (member && value.additionalProperties === undefined
        ? false
        : value.additionalProperties !== false);
    // Written out, as spreading an object literal is a lint warning.
    const settings = [
      ...Object.entries(args).map(([key, v]) => `${JSON.stringify(key)}: ${JSON.stringify(v)}`),
      `additionalProperties: ${typeof additional === "boolean" ? additional : render(additional, at + "/additionalProperties")}`,
    ];
    return `s.object({ ${fields.join(", ")} }, { ${settings.join(", ")} })`;
  }
  return `s.${type}(${JSON.stringify(args)})`;
}

function pickContent(
  schemas: Json,
  content: Json | undefined,
  at: string,
  direction: "request" | "response",
  references: SchemaReferenceCollector,
  validator: ValidatorEmitter,
  imports: Set<string>,
) {
  const entries = Object.entries<Json>(content ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) {
    imports.add("empty");
    return { type: "undefined", codec: "empty()", media: [] as string[] };
  }
  // Only `content()` sends a content type with bytes.
  const sendsBytes = direction === "request" && entries[0]![0] === "application/octet-stream";
  if (entries.length > 1 || sendsBytes) imports.add("content");
  const types = entries.map(([mediaType, value]) => {
    const location = at + pointer("content", mediaType, "schema").slice(1);
    // Bytes need no schema, and a response is bytes whatever its schema says.
    if (
      mediaType === "application/octet-stream" &&
      (value.schema === undefined || direction === "response")
    ) {
      imports.add("arrayBuffer");
      return { mediaType, type: "globalThis.ArrayBuffer", codec: "arrayBuffer()" };
    }
    const schema = given(value.schema, location);
    const type = schemaType(schemas, schema, location, direction, references);
    const name = codecFor(mediaType);
    imports.add(name);
    const codec =
      name === "json"
        ? `json(${validator(schema, location, direction)} as import("@askrjs/schema").Schema<${type}>)`
        : name + "()";
    return { mediaType, type, codec };
  });
  const union = [...new Set(types.map((v) => v.type))].join(" | ");
  const codec =
    types.length === 1 && !sendsBytes
      ? types[0]!.codec
      : `content({ ${types.map((v) => `${JSON.stringify(v.mediaType)}: ${v.codec}`).join(", ")} })`;
  return { type: union, codec, media: types.map((v) => v.mediaType) };
}
function codecFor(mediaType: string): string {
  if (mediaType === "application/json" || mediaType.endsWith("+json")) return "json";
  if (mediaType.startsWith("text/")) return "text";
  if (mediaType === "application/x-www-form-urlencoded") return "urlEncoded";
  if (mediaType === "multipart/form-data") return "multipart";
  if (mediaType === "application/octet-stream") return "arrayBuffer";
  return fail(`Unsupported media type ${mediaType}`, "#/content");
}

type SourceDocument = { uri: string; document: Json };
export interface OpenApiLoadOptions {
  /** Additional HTTPS origins allowed for references from a remote root. */
  readonly allowedReferenceOrigins?: readonly string[];
  readonly maxBytes?: number;
  readonly maxDepth?: number;
  readonly maxRedirects?: number;
  readonly timeoutMs?: number;
  /** Intended only for controlled tests and private development networks. */
  readonly allowPrivateHosts?: boolean;
}
type ResolvedLoadOptions = Required<Omit<OpenApiLoadOptions, "allowedReferenceOrigins">> & {
  allowedReferenceOrigins: ReadonlySet<string>;
  localRootDirectory?: string;
  remoteRootOrigin?: string;
};

const pointerValue = (document: Json, fragment: string): unknown => {
  let value: unknown = document;
  for (const part of fragment
    .replace(/^#?\/?/, "")
    .split("/")
    .filter(Boolean)) {
    if (!value || typeof value !== "object")
      throw new GenerationError(`Reference target is missing at #/${part}`);
    value = (value as Record<string, unknown>)[pointerPart(part)];
  }
  if (value === undefined)
    throw new GenerationError(`Reference target is missing at ${fragment || "#"}`);
  return value;
};

function parseOpenApiDocument(contents: string, source: string): Json {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    try {
      parsed = load(contents);
    } catch (error) {
      throw new GenerationError(
        `Unable to parse OpenAPI document ${source}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new GenerationError(`OpenAPI document must be an object: ${source}`);
  return parsed as Json;
}

const blockedAddresses = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blockedAddresses.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
  ["2001:2::", 48],
] as const)
  blockedAddresses.addSubnet(network, prefix, "ipv6");

function privateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blockedAddresses.check(address, "ipv4");
  if (family !== 6) return true;
  const mappedSuffix = /^::ffff:(.+)$/i.exec(address)?.[1];
  const mapped = mappedSuffix?.includes(".")
    ? mappedSuffix
    : mappedSuffix && /^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(mappedSuffix)
      ? mappedSuffix
          .split(":")
          .flatMap((part) => {
            const value = Number.parseInt(part, 16);
            return [value >> 8, value & 0xff];
          })
          .join(".")
      : undefined;
  return mapped ? privateAddress(mapped) : blockedAddresses.check(address, "ipv6");
}

type VettedAddress = { address: string; family: 4 | 6 };
type HttpsResponse = {
  status: number;
  statusText: string;
  headers: IncomingHttpHeaders;
  message: IncomingMessage;
};

function remaining(deadline: number, uri: string): number {
  const value = deadline - Date.now();
  if (value <= 0) throw new GenerationError(`Timed out fetching OpenAPI reference ${uri}`);
  return value;
}

async function withDeadline<T>(promise: Promise<T>, deadline: number, uri: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new GenerationError(`Timed out fetching OpenAPI reference ${uri}`)),
          remaining(deadline, uri),
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function vettedAddresses(
  url: URL,
  options: ResolvedLoadOptions,
  deadline: number,
): Promise<VettedAddress[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const answers = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) as 4 | 6 }]
    : await withDeadline(lookup(hostname, { all: true, verbatim: true }), deadline, url.href);
  if (
    answers.length === 0 ||
    (!options.allowPrivateHosts && answers.some(({ address }) => privateAddress(address)))
  ) {
    throw new GenerationError(
      `OpenAPI reference resolves to a private, reserved, or link-local address: ${url.origin}`,
    );
  }
  return answers.map(({ address, family }) => ({ address, family: family as 4 | 6 }));
}

function retryableConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code ?? "";
  return (
    !/^ERR_TLS_|^CERT_|SELF_SIGNED|CERTIFICATE/.test(code) &&
    ["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT", "EPIPE"].includes(
      code,
    )
  );
}

function requestAddress(url: URL, vetted: VettedAddress, deadline: number): Promise<HttpsResponse> {
  return new Promise((resolve, reject) => {
    let receivedHeaders = false;
    const request = httpsRequest(
      url,
      {
        method: "GET",
        headers: {
          accept: "application/json, application/yaml, text/yaml, */*",
          "accept-encoding": "identity",
        },
        servername: url.hostname,
        lookup: (_hostname, _options, callback) => callback(null, vetted.address, vetted.family),
      },
      (message) => {
        receivedHeaders = true;
        resolve({
          status: message.statusCode ?? 0,
          statusText: message.statusMessage ?? "",
          headers: message.headers,
          message,
        });
      },
    );
    request.setTimeout(remaining(deadline, url.href), () => {
      request.destroy(Object.assign(new Error("connection timed out"), { code: "ETIMEDOUT" }));
    });
    request.on("error", (error) => reject(Object.assign(error, { receivedHeaders })));
    request.end();
  });
}

async function requestVetted(
  url: URL,
  addresses: VettedAddress[],
  deadline: number,
): Promise<HttpsResponse> {
  let lastError: unknown;
  for (const address of addresses) {
    try {
      return await withDeadline(requestAddress(url, address, deadline), deadline, url.href);
    } catch (error) {
      lastError = error;
      if (!retryableConnectionError(error)) throw error;
    }
  }
  throw lastError;
}

async function responseText(
  response: HttpsResponse,
  uri: string,
  maxBytes: number,
  deadline: number,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const declared = Number(response.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes)
      throw new GenerationError(`OpenAPI reference exceeds ${maxBytes} bytes: ${uri}`);
    const encoding = response.headers["content-encoding"];
    if (encoding && encoding !== "identity")
      throw new GenerationError(
        `OpenAPI reference returned unsupported content encoding: ${encoding}`,
      );
    await withDeadline(
      new Promise<void>((resolve, reject) => {
        response.message.on("data", (value: Buffer) => {
          size += value.byteLength;
          if (size > maxBytes) {
            response.message.destroy();
            reject(new GenerationError(`OpenAPI reference exceeds ${maxBytes} bytes: ${uri}`));
            return;
          }
          chunks.push(value);
        });
        response.message.on("end", resolve);
        response.message.on("error", reject);
        response.message.on("aborted", () =>
          reject(new GenerationError(`OpenAPI response body was aborted: ${uri}`)),
        );
      }),
      deadline,
      uri,
    );
  } catch (error) {
    response.message.destroy();
    throw error;
  }
  if (size > maxBytes) {
    throw new GenerationError(`OpenAPI reference exceeds ${maxBytes} bytes: ${uri}`);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function fetchSource(uri: string, options: ResolvedLoadOptions): Promise<SourceDocument> {
  let current = new URL(uri);
  const deadline = Date.now() + options.timeoutMs;
  for (let redirects = 0; ; redirects += 1) {
    if (current.protocol !== "https:")
      throw new GenerationError(`Remote OpenAPI references must use HTTPS: ${current.href}`);
    if (current.username || current.password)
      throw new GenerationError(
        `Remote OpenAPI references must not include credentials: ${current.origin}`,
      );
    if (
      current.origin !== options.remoteRootOrigin &&
      !options.allowedReferenceOrigins.has(current.origin)
    )
      throw new GenerationError(`Cross-origin OpenAPI reference is not allowed: ${current.origin}`);
    const addresses = await vettedAddresses(current, options, deadline);
    const response = await requestVetted(current, addresses, deadline);
    if (response.status >= 300 && response.status < 400) {
      response.message.destroy();
      if (redirects >= options.maxRedirects)
        throw new GenerationError(`Too many redirects while fetching OpenAPI reference ${uri}`);
      const location = response.headers.location;
      if (!location)
        throw new GenerationError(`OpenAPI redirect is missing Location: ${current.href}`);
      current = new URL(location, current);
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      response.message.destroy();
      throw new GenerationError(
        `Unable to fetch OpenAPI reference ${current.href}: ${response.status} ${response.statusText}`,
      );
    }
    return {
      uri: current.href,
      document: parseOpenApiDocument(
        await responseText(response, current.href, options.maxBytes, deadline),
        current.href,
      ),
    };
  }
}

async function readSource(uri: string, options: ResolvedLoadOptions): Promise<SourceDocument> {
  if (uri.startsWith("http://") || uri.startsWith("https://")) return fetchSource(uri, options);
  let path: string;
  try {
    path = fileURLToPath(uri);
  } catch {
    throw new GenerationError(
      `Local OpenAPI reference escapes the specification directory: ${uri}`,
    );
  }
  const canonical = await realpath(path);
  if (!options.localRootDirectory) {
    throw new GenerationError(
      `Local OpenAPI reference escapes the specification directory: ${path}`,
    );
  }
  const relativePath = relative(options.localRootDirectory, canonical);
  if (relativePath.startsWith("..") || isAbsolute(relativePath))
    throw new GenerationError(
      `Local OpenAPI reference escapes the specification directory: ${path}`,
    );
  const contents = await readFile(canonical);
  if (contents.byteLength > options.maxBytes)
    throw new GenerationError(`OpenAPI reference exceeds ${options.maxBytes} bytes: ${path}`);
  return {
    uri: pathToFileURL(canonical).href,
    document: parseOpenApiDocument(contents.toString("utf8"), canonical),
  };
}

class OpenApiBundler {
  private readonly sources = new Map<string, Promise<SourceDocument>>();
  private readonly externals = new Map<string, ExternalSchema>();

  constructor(
    private readonly root: Json,
    private readonly rootUri: string,
    private readonly options: ResolvedLoadOptions,
  ) {}

  async bundle(): Promise<Json> {
    // The root stays as read: external documents may refer back into it.
    const bundled: Json = {};
    for (const [key, value] of Object.entries(this.root))
      bundled[key] = await this.expand(value, this.rootUri, this.root, new Set());
    bundled.components ||= {};
    bundled.components.schemas ||= {};
    addExternalSchemas(bundled, this.externals);
    return bundled;
  }

  private async source(uri: string): Promise<SourceDocument> {
    let pending = this.sources.get(uri);
    if (!pending) {
      pending = readSource(uri, this.options);
      this.sources.set(uri, pending);
    }
    return pending;
  }

  private async expand(
    value: unknown,
    uri: string,
    document: Json,
    stack: Set<string>,
  ): Promise<unknown> {
    if (stack.size > this.options.maxDepth)
      throw new GenerationError(`OpenAPI reference depth exceeds ${this.options.maxDepth}`);
    if (Array.isArray(value))
      return Promise.all(value.map((item) => this.expand(item, uri, document, stack)));
    if (!value || typeof value !== "object") return value;
    const object = value as Json;
    // Operation extensions are data. A reference-shaped group value must still
    // reach the generator's scalar validation at the operation pointer.
    const expandField = (key: string, child: unknown, operationId = object.operationId) =>
      key === "x-adapter-group" && typeof operationId === "string"
        ? child
        : this.expand(child, uri, document, stack);
    if (typeof object.$ref === "string") {
      const resolved = await this.resolveRef(object.$ref, uri, document, stack);
      const siblingEntries = Object.entries(object).filter(([key]) => key !== "$ref");
      if (!siblingEntries.length) return resolved;
      const result =
        resolved && typeof resolved === "object" && !Array.isArray(resolved)
          ? { ...(resolved as Json) }
          : {};
      for (const [key, child] of siblingEntries)
        result[key] = await expandField(key, child, object.operationId ?? result.operationId);
      return result;
    }
    const result: Json = {};
    for (const [key, child] of Object.entries(object)) result[key] = await expandField(key, child);
    return result;
  }

  private async resolveRef(
    ref: string,
    baseUri: string,
    document: Json,
    stack: Set<string>,
  ): Promise<unknown> {
    const hash = ref.indexOf("#");
    const targetUri =
      hash === -1
        ? new URL(ref, baseUri).href
        : new URL(ref.slice(0, hash) || baseUri, baseUri).href;
    const fragment = hash === -1 ? "" : ref.slice(hash + 1);
    const canonical = `${targetUri}#${fragment}`;
    const targetSource =
      targetUri === this.rootUri
        ? { uri: targetUri, document: this.root }
        : await this.source(targetUri);
    const target = pointerValue(targetSource.document, fragment);
    const isRootSchema = targetUri === this.rootUri && fragment.startsWith("/components/schemas/");
    if (isRootSchema) return { $ref: `#${fragment}` };
    if (fragment.startsWith("/components/schemas/")) {
      // Named once everything is read, so the order of reading cannot matter.
      const placeholder = `askr-external:${canonical}`;
      if (!this.externals.has(placeholder)) {
        const raw = fragment.split("/").filter(Boolean).at(-1)!;
        const external: ExternalSchema = {
          base: pascal(pointerPart(raw)) || "ExternalSchema",
          body: {},
        };
        this.externals.set(placeholder, external);
        external.body = (await this.expand(
          target,
          targetSource.uri,
          targetSource.document,
          new Set(stack).add(canonical),
        )) as Json;
      }
      return { $ref: placeholder };
    }
    if (stack.has(canonical)) {
      const file = targetUri.startsWith("file:") ? fileURLToPath(targetUri) : targetUri;
      throw new GenerationError(
        `Circular reference: ${file}#${fragment} leads back to itself through "$ref": "${ref}". Only a schema under #/components/schemas/ can be recursive: move it there, in that file, and point every reference to it, also from other documents, at ${basename(file)}#/components/schemas/<name>.`,
      );
    }
    return this.expand(
      target,
      targetSource.uri,
      targetSource.document,
      new Set(stack).add(canonical),
    );
  }
}

export async function loadOpenApi(input: string, options: OpenApiLoadOptions = {}): Promise<Json> {
  const remote = /^https?:\/\//.test(input);
  const localPath = remote ? undefined : await realpath(resolve(input));
  const uri = remote ? new URL(input).href : pathToFileURL(localPath!).href;
  const rootUrl = new URL(uri);
  if (remote && rootUrl.protocol !== "https:")
    throw new GenerationError("Remote OpenAPI roots must use HTTPS.");
  const positiveOption = (name: string, value: number): number => {
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new GenerationError(`${name} must be a positive safe integer.`);
    return value;
  };
  const allowedReferenceOrigins = new Set(
    (options.allowedReferenceOrigins ?? []).map((origin) => {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        throw new GenerationError(`Allowed reference origin must be an HTTPS origin: ${origin}`);
      }
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        parsed.search ||
        parsed.hash ||
        parsed.href !== parsed.origin + "/"
      ) {
        throw new GenerationError(`Allowed reference origin must be an HTTPS origin: ${origin}`);
      }
      return parsed.origin;
    }),
  );
  const resolved: ResolvedLoadOptions = {
    allowedReferenceOrigins,
    allowPrivateHosts: options.allowPrivateHosts ?? false,
    maxBytes: positiveOption("maxBytes", options.maxBytes ?? 5 * 1024 * 1024),
    maxDepth: positiveOption("maxDepth", options.maxDepth ?? 32),
    maxRedirects: positiveOption("maxRedirects", options.maxRedirects ?? 5),
    timeoutMs: positiveOption("timeoutMs", options.timeoutMs ?? 10_000),
    ...(remote
      ? { remoteRootOrigin: rootUrl.origin }
      : { localRootDirectory: await realpath(dirname(localPath!)) }),
  };
  const source = await readSource(uri, resolved);
  return new OpenApiBundler(source.document, source.uri, resolved).bundle();
}
// Ends the name of a component's validator for use as a closed `allOf` member.
// No component name has `$` before a letter.
const MEMBER = "$Member";
/**
 * Whether a schema's validator, or a component's, serves as such a member too.
 * It does not if an object in it leaves `additionalProperties` out, and only
 * objects, `allOf`s and unions of them can.
 */
function memberCheck(schemas: Json) {
  const known = new Map<string, boolean>();
  const fits = (schema: Json): boolean => {
    if (schema.nullable === true || Array.isArray(schema.type)) return false;
    if (schema.$ref) return component(pointerPart(String(schema.$ref).split("/").at(-1)!));
    if ("const" in schema || schema.enum || schema.items) return false;
    if (schema.oneOf || schema.anyOf) return (schema.oneOf ?? schema.anyOf).every(fits);
    // Such an `allOf` closes itself.
    if (schema.allOf) return closesMembers(schema) || schema.allOf.every(fits);
    // `null` has no keys.
    if (schema.type === "null") return true;
    return schema.type === "object" && schema.additionalProperties !== undefined;
  };
  const component = (name: string) => {
    let result = known.get(name);
    if (result === undefined)
      known.set(name, (result = Object.hasOwn(schemas, name) && fits(schemas[name])));
    return result;
  };
  return { fits, component, losesType: (schema: Json) => losesType(schemas, schema) };
}

/** The name of an operation's method on the client. */
function methodName(operationId: string): string {
  if (identifier.test(operationId)) return operationId;
  const [first = "", ...rest] = operationId.split(/[^$\p{ID_Continue}]+/u).filter(Boolean);
  const name = first + rest.map((part) => part.replace(/^./u, (c) => c.toUpperCase())).join("");
  return /^[^$_\p{ID_Start}]/u.test(name) ? `_${name}` : name;
}

function endpointModule() {
  return {
    schemaReferences: new Set<string>(),
    operationReferences: new Set<string>(),
    validators: new Map<string, string>(),
    imports: new Set<string>(),
    usesValidators: false,
    endpoints: [] as { id: string; expression: string }[],
  };
}

type EndpointModule = ReturnType<typeof endpointModule>;

function renderEndpointDefinitions(module: EndpointModule, parent: string) {
  const typeImports = [
    ["schemas", module.schemaReferences],
    ["operations", module.operationReferences],
  ] as const;
  const imports = typeImports
    .filter(([, names]) => names.size)
    .map(
      ([file, names]) =>
        `import type { ${[...names].sort().join(", ")} } from "${parent}/${file}";\n`,
    );
  const validators = [...module.validators].map(([name, expression]) => {
    const type = `import("@askrjs/schema").Schema<${name.replace(MEMBER, "")}>`;
    return `const validate${name}: ${type} = ${expression} as ${type};`;
  });
  const schemaImport = module.usesValidators
    ? 'import { schema as s } from "@askrjs/schema";\n'
    : "";
  return `${imports.join("")}\n${schemaImport}${validators.join("\n")}\n`;
}

export function generateFiles(
  input: Json,
  warn: (warning: string) => void = () => {},
): Record<(typeof OWNED)[number] | `groups/${string}.ts`, string> {
  const document = relaxUncheckedOneOf(resolvePartReferences(input));
  const version = String(document.openapi ?? "");
  if (!/^3\.(0|1)\.\d+$/.test(version))
    fail(`Unsupported OpenAPI version ${version || "missing"}`, "#/openapi");
  if (document.webhooks) fail("Webhooks are unsupported", "#/webhooks");
  // A copy for each run, so that what is learnt about the schemas is not reused.
  const schemas = { ...document.components?.schemas };
  const names = new Map<string, string>();
  for (const name of Object.keys(schemas).sort()) {
    const safe = pascal(name);
    if (!safe || names.has(safe))
      fail(`Component name collision for ${name}`, pointer("components", "schemas", name));
    names.set(safe, name);
  }
  rejectCircularAliases(schemas);
  const memberFit = memberCheck(schemas);
  const schemaLines = [...names].map(
    ([safe, original]) =>
      `export type ${safe} = ${schemaType(schemas, schemas[original], pointer("components", "schemas", original))};`,
  );
  const requestNames = new Map<string, string>();
  const requestRefs = { requestNames, add() {} };
  // A directional child can change its parents, including members of a cycle.
  let previousSize;
  do {
    previousSize = requestNames.size;
    for (const [safe, original] of names) {
      if (requestNames.has(safe)) continue;
      const at = pointer("components", "schemas", original);
      const schema = schemas[original];
      if (
        schemaType(schemas, schema, at, "request", requestRefs) === schemaType(schemas, schema, at)
      )
        continue;
      let requestName = safe + "Request";
      while (names.has(requestName) || [...requestNames.values()].includes(requestName))
        requestName += "Request";
      requestNames.set(safe, requestName);
    }
  } while (requestNames.size !== previousSize);
  for (const [safe, name] of requestNames) {
    const original = names.get(safe)!;
    schemaLines.push(
      `export type ${name} = ${schemaType(schemas, schemas[original], pointer("components", "schemas", original), "request", requestRefs)};`,
    );
  }
  const declared = new Set([...names.keys(), ...requestNames.values()]);
  const typeNames = operationTypeNames(document.paths ?? {}, declared);
  // A schema may take the name of the type that `api.ts` imports from the runtime.
  const optionsType = freeName("FetchClientOptions", declared);
  const operationSchemaReferences = new Set<string>();
  const ungrouped = endpointModule();
  const groups = new Map<string, EndpointModule>();
  const orderedEndpoints: { id: string; group?: string; expression: string }[] = [];
  const operationTypes: string[] = [];
  const seen = new Set<string>();
  const methodNames = new Map<string, string>();
  for (const path of Object.keys(document.paths ?? {}).sort())
    for (const method of METHODS) {
      const operation = document.paths[path]?.[method];
      if (!operation) continue;
      const at = pointer("paths", path, method);
      const id = operation.operationId;
      if (!id || typeof id !== "string")
        fail("A unique operationId is required", `${at}/operationId`);
      if (seen.has(id)) fail("Duplicate operationId", `${at}/operationId`, id);
      seen.add(id);
      if (redirectsOnly(operation)) continue;
      const clientMethod = methodName(id);
      // As an object key, `__proto__` sets the prototype instead of naming a method.
      if (!clientMethod || (clientMethod !== id && clientMethod === "__proto__"))
        fail("operationId gives no usable client method name", `${at}/operationId`, id);
      const other = methodNames.get(clientMethod);
      if (other !== undefined)
        fail(
          `operationIds ${JSON.stringify(other)} and ${JSON.stringify(id)} both name the client method ${clientMethod}`,
          `${at}/operationId`,
        );
      methodNames.set(clientMethod, id);
      const group: unknown = operation["x-adapter-group"];
      let module = ungrouped;
      if (group !== undefined) {
        if (
          typeof group !== "string" ||
          group.length > 252 ||
          !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?![\s\S])/.test(group) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(group)
        ) {
          throw new GenerationError(
            `${id}: x-adapter-group must be a lowercase kebab-case name of at most 252 characters and cannot be a Windows device name at ${at}/x-adapter-group`,
          );
        }
        module = groups.get(group) ?? endpointModule();
        groups.set(group, module);
      }
      const { imports, validators, schemaReferences, operationReferences } = module;
      imports.add(method === "delete" ? "del" : method);
      const contentSchemaReferences: SchemaReferenceCollector = {
        requestNames,
        add(name) {
          operationSchemaReferences.add(name);
          schemaReferences.add(name);
        },
      };
      const emitValidator: ValidatorEmitter = (value, at, direction, member) => {
        module.usesValidators = true;
        const reference = (ref: string, location: string, usage: Direction, inMember: boolean) => {
          const original = pointerPart(ref.split("/").at(-1)!);
          const base = pascal(original);
          const name = usage === "request" ? (requestNames.get(base) ?? base) : base;
          if (!Object.hasOwn(schemas, original)) fail("Unknown component reference", location);
          schemaReferences.add(name);
          const closed = inMember && !memberFit.component(original);
          const validator = closed ? name + MEMBER : name;
          if (!validators.has(validator)) {
            validators.set(validator, "");
            validators.set(
              validator,
              emitValidator(
                schemas[original],
                pointer("components", "schemas", original),
                usage,
                closed,
              ),
            );
          }
          return `s.raw<${name}>({}, value => validate${validator}.safeParse(value))`;
        };
        return validatorExpression(value, at, direction, reference, memberFit, schemas, member);
      };
      if (operation.callbacks) fail("Callbacks are unsupported", `${at}/callbacks`, id);
      const parametersByIdentity = new Map<string, Json>();
      for (const parameter of [
        ...(document.paths[path].parameters ?? []),
        ...(operation.parameters ?? []),
      ]) {
        if (parameter.$ref) fail("Parameter references must be bundled", `${at}/parameters`, id);
        if (typeof parameter.name !== "string" || typeof parameter.in !== "string") {
          fail("Parameters require string name and in fields", `${at}/parameters`, id);
        }
        parametersByIdentity.set(`${parameter.in}\0${parameter.name}`, parameter);
      }
      const parameters = [...parametersByIdentity.values()];
      const byLocation: Record<string, Json[]> = { path: [], query: [], header: [] };
      for (const parameter of parameters) {
        if (parameter.in === "cookie")
          fail("Cookie parameters are unsupported", `${at}/parameters`, id);
        if (!byLocation[parameter.in])
          fail(`Unsupported parameter location ${parameter.in}`, `${at}/parameters`, id);
        byLocation[parameter.in]!.push(parameter);
      }
      const templateParameters = new Set(
        [...path.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]),
      );
      const declaredPathParameters = new Set(byLocation.path.map((parameter) => parameter.name));
      for (const name of templateParameters) {
        const parameter = byLocation.path.find((candidate) => candidate.name === name);
        if (!parameter)
          fail(`Path template parameter ${name} is not declared`, `${at}/parameters`, id);
        if (!parameter || parameter.required !== true)
          fail(`Path parameter ${name} must be required`, `${at}/parameters`, id);
      }
      for (const name of declaredPathParameters) {
        if (!templateParameters.has(name))
          fail(
            `Path parameter ${name} is not present in the path template`,
            `${at}/parameters`,
            id,
          );
      }
      const operationType = (suffix: string) => typeNames.get(`${id}\0${suffix}`)!;
      const renderParameters = (location: string) => {
        const list = byLocation[location]!.sort((a, b) => a.name.localeCompare(b.name));
        if (!list.length) return undefined;
        const name = operationType(pascal(location));
        operationReferences.add(name);
        operationTypes.push(
          `export type ${name} = {\n${list.map((p) => `  ${JSON.stringify(p.name)}${p.required || location === "path" ? "" : "?"}: ${schemaType(schemas, given(p.schema, `${at}/parameters`), `${at}/parameters`, "request", { requestNames, add: (name) => operationSchemaReferences.add(name) })};`).join("\n")}\n};`,
        );
        const defaultStyle = location === "query" ? "form" : "simple";
        const spec = `{ ${list
          .map((p) => {
            const style = p.style ?? defaultStyle;
            const explode = p.explode ?? style === "form";
            return `${JSON.stringify(p.name)}: { style: ${JSON.stringify(style)}, explode: ${explode} }`;
          })
          .join(", ")} }`;
        return { name, spec };
      };
      const params = renderParameters("path"),
        query = renderParameters("query"),
        headers = renderParameters("header");
      const body = operation.requestBody
        ? pickContent(
            schemas,
            operation.requestBody.content,
            `${at}/requestBody`,
            "request",
            contentSchemaReferences,
            emitValidator,
            imports,
          )
        : undefined;
      if (body) {
        const typeName = operationType("Body");
        operationTypes.push(`export type ${typeName} = ${body.type};`);
      }
      const successes = responseSchema(operation, at, true);
      if (!successes.length) fail("At least one 2xx response is required", `${at}/responses`, id);
      const errors = responseSchema(operation, at, false);
      const chain: string[] = [`${method === "delete" ? "del" : method}(${JSON.stringify(path)})`];
      if (params) chain.push(`params<${params.name}>(${params.spec})`);
      if (query) chain.push(`query<${query.name}>(${query.spec})`);
      if (headers) chain.push(`headers<${headers.name}>(${headers.spec})`);
      if (body) chain.push(`body(${body.codec})`);
      for (const [status, response] of successes) {
        if (response.links)
          fail("Response links are unsupported", `${at}/responses/${status}/links`, id);
        const value = pickContent(
          schemas,
          response.content,
          `${at}/responses/${status}`,
          "response",
          contentSchemaReferences,
          emitValidator,
          imports,
        );
        const typeName = operationType(`Response${status}`);
        operationTypes.push(`export type ${typeName} = ${value.type};`);
        chain.push(`returns(${status === "200" ? "" : `${status}, `}${value.codec})`);
      }
      if (errors.length) {
        const rendered = errors.map(([status, response]) => {
          if (response.links)
            fail("Response links are unsupported", `${at}/responses/${status}/links`, id);
          const value = pickContent(
            schemas,
            response.content,
            `${at}/responses/${status}`,
            "response",
            contentSchemaReferences,
            emitValidator,
            imports,
          );
          const typeName = operationType(`Error${pascal(status)}`);
          operationTypes.push(`export type ${typeName} = ${value.type};`);
          return `${JSON.stringify(status)}: ${value.codec}`;
        });
        chain.push(`errors({ ${rendered.join(", ")} })`);
      }
      if (operation.security ?? document.security)
        chain.push(`security(${JSON.stringify(operation.security ?? document.security)})`);
      const expression = chain.join("\n    .");
      if (group !== undefined) module.endpoints.push({ id: clientMethod, expression });
      orderedEndpoints.push({ id: clientMethod, group, expression });
    }
  const metadata = JSON.stringify(
    {
      servers: (document.servers ?? []).map((server: Json) => server.url),
      securitySchemes: document.components?.securitySchemes ?? {},
    },
    null,
    2,
  );
  const clientOptions = (module: EndpointModule) =>
    module.schemaReferences.has("ClientOptions") ? optionsType : "ClientOptions";
  const fetchImports = (module: EndpointModule) => {
    const local = clientOptions(module);
    const options = local === "ClientOptions" ? local : `ClientOptions as ${local}`;
    return `import { ${["defineApi", "createClient", ...[...module.imports].sort()].join(", ")} } from "@askrjs/fetch";\nimport type { ${options} } from "@askrjs/fetch";\n`;
  };
  const groupAliases = new Map([...groups.keys()].map((name, index) => [name, `group${index}`]));
  const groupImports = [...groupAliases]
    .map(([name, alias]) => `import { builders as ${alias} } from "./groups/${name}";\n`)
    .join("");
  const descriptors = orderedEndpoints.map(({ id, group, expression }) =>
    groups.size
      ? `  [${JSON.stringify(id)}]: ${group === undefined ? expression : `${groupAliases.get(group)}.${id}()`},`
      : `  ${id}: ${expression},`,
  );
  const files: ReturnType<typeof generateFiles> = {
    "schemas.ts": moduleSource(
      spellArray(declareShared(schemas, `${schemaLines.join("\n\n")}\n`), names),
    ),
    "operations.ts": moduleSource(
      spellArray(
        declareShared(
          schemas,
          `${operationSchemaReferences.size ? `import type { ${[...operationSchemaReferences].sort().join(", ")} } from "./schemas";\n\n` : ""}${operationTypes.join("\n\n")}\n`,
        ),
        operationSchemaReferences,
      ),
    ),
    "api.ts": spellArray(
      declareShared(
        schemas,
        `${fetchImports(ungrouped)}${groupImports}${renderEndpointDefinitions(ungrouped, ".")}export const api = defineApi({\n${descriptors.join("\n")}\n}, ${metadata});\n\nexport const createApiClient = (options?: ${clientOptions(ungrouped)}) => createClient(api, options);\n`,
        true,
      ),
      ungrouped.schemaReferences,
    ),
    "index.ts": `export * from "./schemas";\nexport * from "./operations";\nexport { api, createApiClient } from "./api";\n`,
    ".askr-generated.json": "",
  };
  const groupFiles = [...groups.keys()].sort().map((name) => {
    const module = groups.get(name)!;
    const path = `groups/${name}.ts` as const;
    const builders = module.endpoints.map(
      ({ id, expression }) => `  [${JSON.stringify(id)}]: () => ${expression},`,
    );
    const endpoints = module.endpoints.map(
      ({ id }) => `  [${JSON.stringify(id)}]: builders.${id}(),`,
    );
    files[path] = spellArray(
      declareShared(
        schemas,
        `${fetchImports(module)}${renderEndpointDefinitions(module, "..")}export const builders = {\n${builders.join("\n")}\n};\n\nexport const createApiClient = (options?: ${clientOptions(module)}) => createClient(defineApi({\n${endpoints.join("\n")}\n}, ${metadata}), options);\n`,
        true,
      ),
      module.schemaReferences,
    );
    return path;
  });
  files[".askr-generated.json"] =
    `${JSON.stringify({ version: 1, files: [...OWNED, ...groupFiles] }, null, 2)}\n`;
  if (!refersToItself(schemas)) return files;
  const repaired = repairIndexSignatures(files);
  if (repaired.unresolved.length)
    warn(
      `TypeScript 6 cannot resolve the index signatures of ${repaired.unresolved.join(", ")}; they are written unrepaired`,
    );
  return repaired.files;
}
async function outputEntries(directory: string) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

// Files that systems and Git keep in a directory. They never stop a run, and are
// carried over as they are.
const IGNORABLE = new Set([".DS_Store", "Thumbs.db", ".gitkeep", ".gitignore", ".gitattributes"]);
const isIgnorable = (entry: { name: string; isDirectory(): boolean }) =>
  IGNORABLE.has(entry.name) && !entry.isDirectory();

async function holdsOnlyIgnorable(directory: string): Promise<boolean> {
  for (const entry of await outputEntries(directory))
    if (
      !isIgnorable(entry) &&
      !(entry.isDirectory() && (await holdsOnlyIgnorable(join(directory, entry.name))))
    )
      return false;
  return true;
}

async function checkGenerated(
  output: string,
  files: Record<string, string>,
  directories: ReadonlySet<string>,
  prefix = "",
): Promise<void> {
  const entries = await outputEntries(join(output, prefix));
  const found = new Set(entries.map((entry) => prefix + entry.name));
  if (!prefix && !entries.length)
    throw new GenerationError(`Generated directory is missing: ${output}`);
  const mismatch = (path: string, reason: string): never => {
    throw new GenerationError(`Generated file ownership differs in ${output}: ${reason} ${path}`);
  };
  for (const path of [...Object.keys(files), ...directories]) {
    if (path.startsWith(prefix) && !path.slice(prefix.length).includes("/") && !found.has(path))
      mismatch(path, "missing");
  }
  for (const entry of entries) {
    const path = prefix + entry.name;
    if (isIgnorable(entry)) continue;
    if (entry.isDirectory() && directories.has(path)) {
      await checkGenerated(output, files, directories, path + "/");
    } else if (!(entry.isDirectory() && (await holdsOnlyIgnorable(join(output, path))))) {
      if (!entry.isFile() || !Object.hasOwn(files, path)) mismatch(path, "unexpected");
      if ((await readFile(join(output, path), "utf8")) !== files[path])
        throw new GenerationError(`Generated file is stale: ${path}`);
    }
  }
}
/** What an earlier run says it wrote. Every version of the manifest has listed it. */
async function previouslyWritten(output: string): Promise<string[]> {
  try {
    const manifest = JSON.parse(await readFile(join(output, ".askr-generated.json"), "utf8"));
    return Array.isArray(manifest.files)
      ? manifest.files.filter((file: unknown) => typeof file === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * The ignorable files to carry over to the new output. Publishing replaces the
 * whole directory, so anything else that no run wrote stops it.
 */
async function assertOnlyGenerated(
  output: string,
  files: Record<string, string>,
): Promise<string[]> {
  const owned = new Set<string>([...OWNED, ...(await previouslyWritten(output))]);
  const known = [...owned, ...Object.keys(files)];
  const kept: string[] = [];
  const visit = async (prefix: string): Promise<string[]> => {
    const foreign: string[] = [];
    const entries = await outputEntries(join(output, prefix));
    for (const entry of entries) {
      const path = prefix + entry.name;
      if (isIgnorable(entry)) kept.push(path);
      // An empty folder holds nothing to lose, and is kept.
      else if (
        entry.isDirectory() &&
        !Object.hasOwn(files, path) &&
        !(await outputEntries(join(output, path))).length
      ) {
        if (!known.some((file) => file.startsWith(`${path}/`))) kept.push(path);
      } else if (entry.isDirectory()) {
        const inside = await visit(`${path}/`);
        if (known.some((file) => file.startsWith(`${path}/`))) foreign.push(...inside);
        // Another directory is named as a whole.
        else if (inside.length) foreign.push(path);
      } else if (
        !owned.has(path) &&
        // What would be written anyway loses nothing.
        !(
          entry.isFile() &&
          Object.hasOwn(files, path) &&
          (await readFile(join(output, path), "utf8")) === files[path]
        )
      )
        foreign.push(path);
    }
    return foreign;
  };
  const foreign = await visit("");
  if (foreign.length)
    throw new GenerationError(
      `Refusing to remove what askr generate did not write: ${foreign.sort().join(", ")}. Move it out of ${output} and run again`,
    );
  return kept;
}

export async function writeGenerated(
  directory: string,
  files: Record<string, string>,
  check: boolean,
): Promise<void> {
  const output = resolve(directory);
  if (check) return writeGeneratedUnlocked(output, files, true);
  return withDirectoryTargetLock(output, () => writeGeneratedUnlocked(output, files, false));
}

async function writeGeneratedUnlocked(
  directory: string,
  files: Record<string, string>,
  check: boolean,
): Promise<void> {
  const output = resolve(directory);
  const outputStat = await lstat(output).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  });
  if (outputStat && (!outputStat.isDirectory() || outputStat.isSymbolicLink())) {
    throw new GenerationError(
      `Generated output must be a directory without a symbolic link: ${JSON.stringify(output)}`,
    );
  }
  const directories = new Set<string>();
  for (const name of Object.keys(files)) {
    const parts = name.split("/");
    if (
      name.includes("\\") ||
      name.includes(":") ||
      parts.some((part) => !part || part === "." || part === "..")
    )
      throw new GenerationError(`Invalid generated file path: ${JSON.stringify(name)}`);
    for (let depth = 1; depth < parts.length; depth++)
      directories.add(parts.slice(0, depth).join("/"));
  }
  if (check) return checkGenerated(output, files, directories);
  const entries = await outputEntries(output);
  if (
    !entries.some((entry) => entry.name === ".askr-generated.json") &&
    !(await holdsOnlyIgnorable(output))
  )
    throw new GenerationError(`Refusing to overwrite non-generated directory: ${output}`);
  const kept = await assertOnlyGenerated(output, files);
  const stage = await createSiblingStage(output, "askr-generated");
  try {
    for (const directory of directories) await mkdir(join(stage, directory), { recursive: true });
    for (const [name, content] of Object.entries(files))
      await writeFile(join(stage, name), content);
    for (const name of kept)
      await cp(join(output, name), join(stage, name), { recursive: true, verbatimSymlinks: true });
    await swapStagedDirectoryLocked(stage, output);
  } catch (error) {
    try {
      await rm(stage, { recursive: true, force: true });
    } catch (cleanupFailure) {
      throw new AggregateError(
        [error, cleanupFailure],
        `Generation failed and its stage could not be removed: ${JSON.stringify(stage)}. Remove this retained stage after resolving the filesystem error, then retry.`,
        { cause: error },
      );
    }
    throw error;
  }
}
export async function generate(
  input: string,
  output: string,
  check = false,
  loadOptions: OpenApiLoadOptions = {},
  warn: (warning: string) => void = () => {},
) {
  if (!/^https?:\/\//.test(input)) {
    const resolvedInput = resolve(input);
    const resolvedOutput = resolve(output);
    const inputWithinOutput = relative(resolvedOutput, resolvedInput);
    if (!inputWithinOutput.startsWith("..") && !isAbsolute(inputWithinOutput)) {
      throw new GenerationError("Generated output must not contain its OpenAPI input document");
    }
  }
  const document = await loadOpenApi(input, loadOptions);
  const warnings: string[] = [];
  const files = generateFiles(document, (warning) => warnings.push(warning));
  if (!check) await mkdir(dirname(resolve(output)), { recursive: true });
  await writeGenerated(output, files, check);
  [...generationWarnings(document), ...warnings].forEach(warn);
}
