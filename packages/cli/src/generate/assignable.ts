import { isAnnotation } from "./external-schemas";

type Json = Record<string, any>;

/** How the generator reads schemas, for one direction of one document. */
export interface SchemaTypes {
  /** The component a `$ref` points to. */
  resolve(ref: string): Json;
  /** Whether the generated type leaves a property out. */
  omits(property: Json): boolean;
}

/** The `additionalProperties` schema, unless it is a boolean or accepts anything. */
export function indexSchema(schema: Json): Json | undefined {
  const value = schema.additionalProperties;
  return value && typeof value === "object" && !Object.keys(value).every(isAnnotation)
    ? value
    : undefined;
}

/** One member of the union a schema's type amounts to. */
type Member =
  | { kind: "string" | "number" | "boolean" | "null"; literal?: unknown }
  | { kind: "array"; items: Json }
  | { kind: "object"; shape: Shape }
  | { kind: "intersection"; parts: ObjectMember[] }
  | { kind: "opaque"; schema: Json };
type ObjectMember = Extract<Member, { kind: "object" }>;

interface Property {
  schema: Json;
  required: boolean;
}
interface Shape {
  properties: Map<string, Property>;
  index?: Json;
}

/** A condition on pairs. It never negates one, so it can be solved by elimination. */
type Condition = boolean | Pair | { every: Condition[] } | { some: Condition[] };
interface Pair {
  holds: boolean;
  condition: Condition;
  readonly dependents: Pair[];
}

const every = (conditions: Condition[]): Condition => ({ every: conditions });
const some = (conditions: Condition[]): Condition => ({ some: conditions });
const evaluate = (condition: Condition): boolean => {
  if (typeof condition === "boolean") return condition;
  if ("every" in condition) return condition.every.every(evaluate);
  if ("some" in condition) return condition.some.some(evaluate);
  return condition.holds;
};

const anyItems: Json = {};
const samples = { string: "", number: 0, boolean: false };
// Past these sizes a type is taken to be unknown, which only widens a signature.
const maxCombinations = 64;
const maxIntersections = 1000;

const isObject = (member: Member): member is ObjectMember => member.kind === "object";
const isUnit = (member: Member) => member.kind === "null" || "literal" in member;
const isEmpty = ({ properties, index }: Shape) => !properties.size && !index;
/** TypeScript's "weak type": it rejects a value with no property in common. */
const isWeak = ({ properties, index }: Shape) =>
  !index && properties.size > 0 && [...properties.values()].every((p) => !p.required);
const sharesNone = (source: Shape, target: Shape) =>
  source.properties.size > 0 &&
  ![...source.properties.keys()].some((name) => target.properties.has(name));

/**
 * Answers whether TypeScript, in strict mode, accepts the type the generator
 * writes for one schema where it expects the type for another. `false` also
 * stands for "cannot tell". Recursive types hold unless something contradicts
 * them. Every pair of schemas is looked at once for the life of the checker.
 */
export function typeChecker(types: SchemaTypes) {
  const pairs = new Map<Json, Map<Json, Pair>>();
  let unbuilt: { pair: Pair; source: Json; target: Json }[] = [];
  const cache = new Map<Json, Member[]>();
  const ids = new Map<Json, number>();
  const intersections = new Map<string, Json>();

  const pair = (source: Json, target: Json): Condition => {
    if (source === target) return true;
    let row = pairs.get(source);
    if (!row) pairs.set(source, (row = new Map()));
    let found = row.get(target);
    if (!found) {
      row.set(target, (found = { holds: true, condition: true, dependents: [] }));
      unbuilt.push({ pair: found, source, target });
    }
    return found;
  };

  function members(schema: Json): Member[] {
    let result = cache.get(schema);
    if (!result) {
      // Stands in while reading, in case the schema leads back to itself.
      cache.set(schema, [{ kind: "opaque", schema }]);
      cache.set(schema, (result = read(schema, schema)));
    }
    return result;
  }

  function read(schema: Json, original: Json): Member[] {
    const opaque: Member = { kind: "opaque", schema: original };
    if (schema.nullable === true) {
      const { nullable: _nullable, ...rest } = schema;
      return [...read(rest, original), { kind: "null" }];
    }
    if (schema.$ref) return members(types.resolve(schema.$ref));
    if (Array.isArray(schema.type))
      return schema.type.flatMap((type: string): Member[] =>
        type === "null" ? [{ kind: "null" }] : read({ ...schema, type }, original),
      );
    if (schema.const !== undefined || schema.enum)
      return (schema.const !== undefined ? [schema.const] : schema.enum).map(
        (value: unknown): Member => {
          if (value === null) return { kind: "null" };
          const kind = typeof value;
          return kind === "string" || kind === "number" || kind === "boolean"
            ? { kind, literal: value }
            : opaque;
        },
      );
    if (schema.oneOf || schema.anyOf) return (schema.oneOf ?? schema.anyOf).flatMap(members);
    if (schema.allOf) {
      let combinations: Member[][] = [[]];
      for (const part of schema.allOf) {
        const choices = members(part);
        if (combinations.length * choices.length > maxCombinations) return [opaque];
        combinations = combinations.flatMap((chosen) => choices.map((m) => [...chosen, m]));
      }
      return combinations.flatMap((chosen) => intersect(chosen, opaque));
    }
    if (schema.type === "integer") return [{ kind: "number" }];
    if (schema.type === "boolean")
      return [
        { kind: "boolean", literal: true },
        { kind: "boolean", literal: false },
      ];
    if (["string", "number", "null"].includes(schema.type)) return [{ kind: schema.type }];
    if (schema.type === "array" || schema.items)
      return [{ kind: "array", items: schema.items ?? anyItems }];
    const required = new Set(schema.required ?? []);
    const properties = new Map(
      Object.entries<Json>(schema.properties ?? {})
        .filter(([, value]) => !types.omits(value))
        .map(([name, value]) => [name, { schema: value, required: required.has(name) }]),
    );
    const index = indexSchema(schema);
    return [{ kind: "object", shape: { properties, index } }];
  }

  /** The members of `A & B`, where one member of each side has been chosen. */
  function intersect(chosen: Member[], opaque: Member): Member[] {
    let parts = [...new Set(chosen.flatMap((m) => (m.kind === "intersection" ? m.parts : [m])))];
    if (parts.some((m) => m.kind === "opaque")) return [opaque];
    // Nothing is two different primitives, two literals, or `null` and a value.
    const scalars: Member[] = parts.filter((m) => m.kind !== "object" && m.kind !== "array");
    if (new Set(scalars.map((m) => m.kind)).size > 1) return [];
    if (scalars.some((m) => m.kind === "null") && scalars.length < parts.length) return [];
    if (new Set(scalars.flatMap((m) => ("literal" in m ? [m.literal] : []))).size > 1) return [];
    // Beside anything else, `{}` adds nothing to what a type accepts.
    const meaningful = parts.filter((m) => !(m.kind === "object" && isEmpty(m.shape)));
    parts = meaningful.length ? meaningful : parts.slice(0, 1);
    if (parts.length === 1) return parts;
    if (parts.every((m) => scalars.includes(m)))
      return [scalars.find((m) => "literal" in m) ?? scalars[0]!];
    // TypeScript's rules for other intersections are not followed here.
    return parts.every((m) => isObject(m) && !m.shape.index)
      ? [{ kind: "intersection", parts: parts.filter(isObject) }]
      : [opaque];
  }

  /** A schema for the intersection of several, the same one every time. */
  function all(schemas: Json[]): Json {
    const unique = [...new Set(schemas.flatMap((s) => (intersections.has(s.key) ? s.allOf : [s])))];
    if (unique.length === 1) return unique[0]!;
    const key = unique
      .map((schema) => {
        if (!ids.has(schema)) ids.set(schema, ids.size);
        return ids.get(schema)!;
      })
      .sort((a, b) => a - b)
      .join(" ");
    let result = intersections.get(key);
    if (!result) {
      intersections.set(key, (result = { allOf: unique, key }));
      // Recursive intersections can have very many distinct combinations.
      if (intersections.size > maxIntersections)
        cache.set(result, [{ kind: "opaque", schema: result }]);
    }
    return result;
  }

  function merge(parts: ObjectMember[]): ObjectMember {
    const grouped = new Map<string, Property[]>();
    for (const { shape } of parts)
      for (const [name, property] of shape.properties)
        grouped.set(name, [...(grouped.get(name) ?? []), property]);
    const properties = new Map(
      [...grouped].map(([name, list]) => {
        const required = list.some((p) => p.required);
        return [name, { schema: all(list.map((p) => p.schema)), required }];
      }),
    );
    return { kind: "object", shape: { properties } };
  }

  function fits(source: Member, target: Member, checkWeak = true): Condition {
    if (source === target) return true;
    if (source.kind === "opaque" || target.kind === "opaque") return false;
    if (target.kind === "intersection") {
      const whole = merge(target.parts).shape;
      const own =
        source.kind === "intersection"
          ? merge(source.parts).shape
          : source.kind === "object"
            ? source.shape
            : undefined;
      if (isWeak(whole) && (!own || sharesNone(own, whole))) return false;
      return every(target.parts.map((part) => fits(source, part, false)));
    }
    // An intersection of objects has the properties of all of them.
    if (source.kind === "intersection") return fits(merge(source.parts), target, checkWeak);
    if (source.kind === "null") return target.kind === "null";
    if (target.kind === "object") {
      // `{}` accepts everything else.
      if (isEmpty(target.shape)) return true;
      // Within an intersection, where the weak type rule is off, so does a type
      // whose properties are all optional and unknown to the value.
      if (source.kind !== "object" && !checkWeak && isWeak(target.shape)) {
        const value = Object(source.kind === "array" ? [] : samples[source.kind]);
        return ![...target.shape.properties.keys()].some((name) => name in value);
      }
    }
    if (source.kind === "array") return target.kind === "array" && pair(source.items, target.items);
    if (source.kind === "object")
      return target.kind === "object" && objectFits(source.shape, target.shape, checkWeak);
    return (
      target.kind === source.kind &&
      (!("literal" in target) || ("literal" in source && source.literal === target.literal))
    );
  }

  /** An optional property that nothing fits has the type `undefined`. */
  const onlyUndefined = ({ schema, required }: Property) => !required && !members(schema).length;

  function objectFits(source: Shape, target: Shape, checkWeak: boolean): Condition {
    if (checkWeak && isWeak(target) && sharesNone(source, target)) return false;
    const conditions: Condition[] = [];
    for (const [name, expected] of target.properties) {
      const actual = source.properties.get(name);
      if (expected.required && !actual?.required) return false;
      if (!actual) continue;
      if (onlyUndefined(expected) && !onlyUndefined(actual)) return false;
      if (!onlyUndefined(actual)) conditions.push(pair(actual.schema, expected.schema));
    }
    const index = target.index;
    if (!index) return every(conditions);
    if (!source.index)
      for (const property of source.properties.values()) {
        if (onlyUndefined(property)) return false;
        conditions.push(pair(property.schema, index));
      }
    else {
      // Only the index signatures are compared. The source's lists each property
      // that does not fit its own schema, and `undefined` for an optional one.
      conditions.push(pair(source.index, index));
      for (const { schema, required } of source.properties.values()) {
        if (!required) return false;
        conditions.push(some([pair(schema, source.index), pair(schema, index)]));
      }
    }
    return every(conditions);
  }

  /**
   * TypeScript also accepts an object in a union that tells its members apart by
   * a literal property, when the object may have any of several of the literals.
   */
  function discriminated(source: Member, targets: Member[]): Condition {
    if (source.kind !== "object") return false;
    const objects = targets.filter(isObject);
    for (const [name, property] of source.shape.properties) {
      const values = members(property.schema);
      if (!property.required || values.length < 2 || !values.every(isUnit)) continue;
      const accepted = objects.map((target) => {
        const expected = target.shape.properties.get(name);
        const list = expected?.required ? members(expected.schema) : [];
        return list.length && list.every(isUnit) ? list : undefined;
      });
      if (accepted.some((list) => !list)) continue;
      return every(
        values.map((value) => {
          const matching = objects.filter((_, at) =>
            accepted[at]!.some((other) => evaluate(fits(value, other))),
          );
          if (!matching.length) return false;
          const properties = new Map(source.shape.properties);
          properties.delete(name);
          return every(
            matching.map((target) => {
              const rest = new Map(target.shape.properties);
              rest.delete(name);
              return objectFits(
                { ...source.shape, properties },
                { ...target.shape, properties: rest },
                false,
              );
            }),
          );
        }),
      );
    }
    return false;
  }

  function solve() {
    const built: Pair[] = [];
    const depend = (condition: Condition, on: Pair) => {
      if (typeof condition === "boolean") return;
      if ("every" in condition) for (const part of condition.every) depend(part, on);
      else if ("some" in condition) for (const part of condition.some) depend(part, on);
      else condition.dependents.push(on);
    };
    // Building a condition asks for more pairs, which join the queue.
    for (let next = 0; next < unbuilt.length; next++) {
      const { pair: current, source, target } = unbuilt[next]!;
      const targets = members(target);
      current.condition = every(
        members(source).map((member) =>
          some([...targets.map((other) => fits(member, other)), discriminated(member, targets)]),
        ),
      );
      depend(current.condition, current);
      built.push(current);
    }
    unbuilt = [];
    // All are assumed to hold. Each failure re-examines only what relied on it.
    for (let next = built.pop(); next; next = built.pop()) {
      if (!next.holds || evaluate(next.condition)) continue;
      next.holds = false;
      built.push(...next.dependents);
    }
  }

  return (source: Json, target: Json): boolean => {
    const result = pair(source, target);
    solve();
    return evaluate(result);
  };
}
