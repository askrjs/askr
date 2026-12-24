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

/** Whether nothing but annotations says what a schema holds. */
const isUntyped = (schema: Json) =>
  ["type", "properties", "items", "additionalProperties", "const", "enum"].every(
    (key) => schema[key] === undefined,
  );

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

/** The schemas directly inside a schema, with properties in name order. */
function children(schema: Json): unknown[] {
  return [
    ...(isObject(schema.properties)
      ? Object.keys(schema.properties)
          .sort()
          .map((name) => schema.properties[name])
      : []),
    ...[schema.items, schema.additionalProperties].filter(isObject),
    ...["oneOf", "anyOf", "allOf"].flatMap((key) => schema[key] ?? []),
  ];
}

/** The annotations of one schema object that the generator does not check. */
function uncheckedAnnotations(schema: Json): string[] {
  const found: string[] = [];
  if (schema.format !== undefined && (schema.$ref || !isChecked(schema)))
    found.push(`format ${schema.format}`);
  for (const key of CONTENT_KEYWORDS)
    if (schema[key] !== undefined) found.push(`${key} ${schema[key]}`);
  return found;
}

const componentName = (reference: string) =>
  reference.split("/").at(-1)!.replace(/~1/g, "/").replace(/~0/g, "~");

/** A function that remembers its result for each object. */
function remembered<T>(compute: (key: Json) => T): (key: Json) => T {
  const results = new WeakMap<Json, T>();
  return (key) => {
    if (!results.has(key)) results.set(key, compute(key));
    return results.get(key)!;
  };
}

/** Whether a schema can reach, also through references, something unchecked. */
function uncheckedReach(schemas: Json): (schema: unknown) => boolean {
  // Each component is read once, then what reaches is passed back to its users.
  const users = new Map<string, string[]>();
  const reaching = new Set<string>();
  for (const [name, component] of Object.entries(schemas)) {
    const pending: unknown[] = [component];
    while (pending.length) {
      const schema = pending.pop();
      if (!isObject(schema)) continue;
      if (uncheckedAnnotations(schema).length) reaching.add(name);
      if (typeof schema.$ref === "string") {
        const target = componentName(schema.$ref);
        if (!users.has(target)) users.set(target, []);
        users.get(target)!.push(name);
      } else for (const child of children(schema)) pending.push(child);
    }
  }
  // A set iterates over what is added to it on the way.
  for (const name of reaching) for (const user of users.get(name) ?? []) reaching.add(user);
  const reaches: (schema: Json) => boolean = remembered(
    (schema) =>
      uncheckedAnnotations(schema).length > 0 ||
      (typeof schema.$ref === "string"
        ? reaching.has(componentName(schema.$ref))
        : children(schema).some((child) => isObject(child) && reaches(child))),
  );
  return (schema) => isObject(schema) && reaches(schema);
}

/** What one schema object says by itself, without annotations or inner schemas. */
function ownShape(schema: Json): string {
  const { properties, items, additionalProperties, oneOf, anyOf, allOf, ...rest } = schema;
  const keywords = Object.entries(rest).filter(
    ([key]) => !ANNOTATIONS.has(key) && !key.startsWith("x-"),
  );
  return JSON.stringify(
    [
      Object.fromEntries(keywords),
      isObject(properties) ? Object.keys(properties).sort() : null,
      isObject(items) ? "schema" : items,
      isObject(additionalProperties) ? "schema" : additionalProperties,
      [oneOf?.length, anyOf?.length, allOf?.length],
    ],
    (_key, value) =>
      isObject(value) && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
        : value,
  );
}

/**
 * Compares schemas as the generator validates them, or also by what it does not
 * check. References are followed but never expanded: both schemas are walked in
 * step, and a pair that was already compared is not walked again. That is exact
 * for recursive components too.
 */
function schemaComparison(schemas: Json) {
  const follow = remembered((schema) => {
    const unchecked = uncheckedAnnotations(schema);
    const seen = new Set<Json>();
    let target = schema;
    while (typeof target.$ref === "string" && !seen.has(target)) {
      seen.add(target);
      const next = schemas[componentName(target.$ref)];
      if (!isObject(next)) break;
      target = next;
      unchecked.push(...uncheckedAnnotations(target));
    }
    return { target, unchecked: JSON.stringify(unchecked) };
  });
  const shape = remembered(ownShape);
  const inner = remembered(children);
  let count = 0;
  const identify = remembered(() => ++count);
  const known = new Map<string, boolean>();
  type Pair = { left: unknown; right: unknown; key?: string; parent?: Pair };

  // A number for each distinct outline of a schema, down to some depth. Equal
  // schemas have the same one, so only those need to be compared.
  const numbers = new Map<string, number>();
  const outlines: ((schema: Json) => number)[] = [];
  const outline = (schema: unknown, depth: number): unknown => {
    if (!isObject(schema)) return schema;
    outlines[depth] ??= remembered((value) => {
      const { target } = follow(value);
      const text = JSON.stringify([
        shape(target),
        depth ? inner(target).map((child) => outline(child, depth - 1)) : null,
      ]);
      if (!numbers.has(text)) numbers.set(text, numbers.size);
      return numbers.get(text)!;
    });
    return outlines[depth]!(schema);
  };

  function equal(first: unknown, second: unknown, strict: boolean): boolean {
    // Union-find over the schemas assumed equal while their contents are compared.
    const classes = new Map<Json, Json>();
    const find = (schema: Json): Json => {
      let root = schema;
      while (classes.has(root)) root = classes.get(root)!;
      if (root !== schema) classes.set(schema, root);
      return root;
    };
    const pending: Pair[] = [{ left: first, right: second }];
    const assumed: string[] = [];
    // Whatever led to a difference differs too.
    const differ = (pair: Pair | undefined) => {
      for (; pair; pair = pair.parent) if (pair.key) known.set(pair.key, false);
      return false;
    };
    while (pending.length) {
      const pair = pending.pop()!;
      const { left, right } = pair;
      if (!isObject(left) || !isObject(right)) {
        if (left !== right) return differ(pair.parent);
        continue;
      }
      const a = follow(left);
      const b = follow(right);
      if (strict && a.unchecked !== b.unchecked) return differ(pair.parent);
      if (a.target === b.target) continue;
      pair.key = `${identify(a.target)} ${identify(b.target)} ${strict}`;
      const before = known.get(pair.key);
      if (before === false) return differ(pair.parent);
      const one = find(a.target);
      const other = find(b.target);
      if (before || one === other) continue;
      if (shape(a.target) !== shape(b.target)) return differ(pair);
      classes.set(one, other);
      assumed.push(pair.key);
      const others = inner(b.target);
      inner(a.target).forEach((child, index) =>
        pending.push({ left: child, right: others[index], parent: pair }),
      );
    }
    for (const key of assumed) known.set(key, true);
    return true;
  }
  // A number for each distinct schema as a whole, built from those inside it, for schemas
  // that reach no cycle. `null` for one that does, or is being read.
  const wholes = new Map<Json, number | null>();
  const finished = new Set<Json>();
  const whole = (schema: Json): number | null => {
    // A stack of its own: components can refer on from one another any number of times.
    const pending = [follow(schema).target];
    while (pending.length) {
      const target = pending.at(-1)!;
      if (!wholes.has(target)) {
        // Read what is inside first, and come back to this one.
        wholes.set(target, null);
        for (const child of inner(target))
          if (isObject(child) && !wholes.has(follow(child).target))
            pending.push(follow(child).target);
        continue;
      }
      pending.pop();
      if (finished.has(target)) continue;
      finished.add(target);
      const parts = inner(target).map((child) =>
        isObject(child) ? wholes.get(follow(child).target)! : child,
      );
      if (parts.includes(null)) continue;
      const text = JSON.stringify([shape(target), "whole", parts]);
      if (!numbers.has(text)) numbers.set(text, numbers.size);
      wholes.set(target, numbers.get(text)!);
    }
    return wholes.get(follow(schema).target)!;
  };
  // Equal schemas reach a cycle or neither does, so both get the same kind of key. A recursive
  // one is compared with those that look alike down to some depth.
  const groupKey = (schema: unknown): unknown =>
    isObject(schema) ? (whole(schema) ?? `outline ${outline(schema, 3)}`) : schema;
  return { equal, groupKey };
}

/**
 * `oneOf` branches that differ only in what is not checked accept the same
 * values, so `oneOf` would reject every one of them. They are read as `anyOf`.
 */
export function relaxUncheckedOneOf(document: Json): Json {
  const schemas: Json = document.components?.schemas ?? {};
  const reaches = uncheckedReach(schemas);
  const { equal, groupKey } = schemaComparison(schemas);
  const relax: Visit = (schema, at) => {
    if (!isObject(schema)) return schema;
    const result = mapChildren(schema, at, relax);
    if (!Array.isArray(schema.oneOf) || schema.anyOf || !schema.oneOf.some(reaches)) return result;
    const alike: number[][] = [];
    const outlined = new Map<unknown, number[][]>();
    schema.oneOf.forEach((branch, index) => {
      const key = groupKey(branch);
      if (!outlined.has(key)) outlined.set(key, []);
      const candidates = outlined.get(key)!;
      const group = candidates.find(([first]) => equal(schema.oneOf[first!], branch, false));
      if (group) group.push(index);
      else {
        candidates.push([index]);
        alike.push(candidates.at(-1)!);
      }
    });
    let relaxed = false;
    const branches = alike.flatMap((group) => {
      const values = group.map((index) => result.oneOf[index]);
      const first = schema.oneOf[group[0]!];
      if (group.every((index) => equal(first, schema.oneOf[index], true))) return values;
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
      else if (CHECKED_STRING_FORMATS.has(format) && isUntyped(schema))
        note(`untyped ${format}`, `format ${quoted(format)} without a type`, `${at}/format`);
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
