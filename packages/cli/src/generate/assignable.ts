type Json = Record<string, any>;

/** How the generator reads schemas, for one direction of one document. */
export interface SchemaTypes {
  /** The type the generator writes for a schema. */
  render(schema: Json): string;
  /** The component a `$ref` points to. */
  resolve(ref: string): Json;
  /** Whether the generated type leaves a property out. */
  omits(property: Json): boolean;
}

type Member =
  | { kind: "string" | "number" | "boolean" | "null"; literal?: unknown }
  | { kind: "array"; items: Json }
  | { kind: "object"; schema: Json }
  | { kind: "opaque"; schema: Json };

/** The union members of the type the generator writes for a schema. */
function members(schema: Json, types: SchemaTypes, refs: Set<string>): Member[] {
  if (schema.nullable === true) {
    const { nullable: _nullable, ...rest } = schema;
    return [...members(rest, types, refs), { kind: "null" }];
  }
  if (schema.$ref) {
    if (refs.has(schema.$ref)) return [{ kind: "opaque", schema }];
    return members(types.resolve(schema.$ref), types, new Set(refs).add(schema.$ref));
  }
  if (Array.isArray(schema.type))
    return schema.type.flatMap((type: string) =>
      type === "null" ? [{ kind: "null" }] : members({ ...schema, type }, types, refs),
    );
  if (schema.const !== undefined || schema.enum)
    return (schema.const !== undefined ? [schema.const] : schema.enum).map((value: unknown) => {
      if (value === null) return { kind: "null" };
      const kind = typeof value;
      return kind === "string" || kind === "number" || kind === "boolean"
        ? { kind, literal: value }
        : { kind: "opaque", schema };
    });
  if (schema.oneOf || schema.anyOf)
    return (schema.oneOf ?? schema.anyOf).flatMap((item: Json) => members(item, types, refs));
  if (schema.allOf) return [{ kind: "opaque", schema }];
  if (schema.type === "integer") return [{ kind: "number" }];
  if (["string", "number", "boolean", "null"].includes(schema.type)) return [{ kind: schema.type }];
  if (schema.type === "array" || schema.items)
    return [{ kind: "array", items: schema.items ?? {} }];
  return [{ kind: "object", schema }];
}

/**
 * Whether TypeScript accepts any value of the source schema's type, written as a
 * literal, where the target's is expected. It may answer `false` when TypeScript
 * would accept them, but never `true` when it would not.
 */
export function assignable(
  source: Json,
  target: Json,
  types: SchemaTypes,
  assumed = new Set<string>(),
): boolean {
  const from = types.render(source);
  const to = types.render(target);
  if (from === to) return true;
  // Recursive types hold if nothing along the way contradicts them.
  const pair = `${from}\0${to}`;
  if (assumed.has(pair)) return true;
  assumed.add(pair);
  const targets = members(target, types, new Set());
  const result = members(source, types, new Set()).every((member) =>
    targets.some((other) => fits(member, other, types, assumed)),
  );
  assumed.delete(pair);
  return result;
}

function fits(source: Member, target: Member, types: SchemaTypes, assumed: Set<string>): boolean {
  if (source.kind === "opaque" || target.kind === "opaque")
    return (
      source.kind === target.kind &&
      types.render((source as { schema: Json }).schema) ===
        types.render((target as { schema: Json }).schema)
    );
  if (source.kind === "array")
    return target.kind === "array" && assignable(source.items, target.items, types, assumed);
  if (source.kind === "object")
    return target.kind === "object" && objectFits(source.schema, target.schema, types, assumed);
  return (
    target.kind === source.kind &&
    (!("literal" in target) || ("literal" in source && source.literal === target.literal))
  );
}

function objectFits(source: Json, target: Json, types: SchemaTypes, assumed: Set<string>) {
  const properties = (schema: Json) =>
    new Map(
      Object.entries<Json>(schema.properties ?? {})
        .filter(([, value]) => !types.omits(value))
        .map(([name, value]) => [
          name,
          { value, required: new Set(schema.required ?? []).has(name) },
        ]),
    );
  const own = properties(source);
  const wanted = properties(target);
  const index = target.additionalProperties;
  const other = source.additionalProperties;
  const indexed = index && typeof index === "object";
  const open = other && typeof other === "object";
  // An object literal may not have keys that the expected type does not know.
  if (!indexed && wanted.size && (open || [...own.keys()].some((name) => !wanted.has(name))))
    return false;
  for (const [name, expected] of wanted) {
    const actual = own.get(name);
    if (!actual || (expected.required && !actual.required)) return false;
    if (!assignable(actual.value, expected.value, types, assumed)) return false;
  }
  if (!indexed) return true;
  return (
    [...own.values()].every(
      ({ value, required }) => required && assignable(value, index, types, assumed),
    ) &&
    (!open || assignable(other, index, types, assumed))
  );
}
