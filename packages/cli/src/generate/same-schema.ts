import { indexSchema } from "./assignable";
import { isAlias, isAnnotation } from "./external-schemas";

type Json = Record<string, any>;

// Keywords that change nothing when they hold their default.
const defaults: Json = { nullable: false, additionalProperties: true };

/**
 * Whether two schemas accept the same values and produce the same type, following
 * references to whatever they point to. `follow` returns the target of a `$ref`.
 */
export function sameSchema(
  left: unknown,
  right: unknown,
  follow: (schema: Json) => Json | undefined,
): boolean {
  // Recursive schemas are equal unless a difference turns up somewhere.
  const assumed = new Map<object, Set<object>>();
  const resolve = (schema: any) => {
    const seen = new Set<object>();
    while (isAlias(schema) && !seen.has(schema)) {
      seen.add(schema);
      const next = follow(schema);
      if (!next) break;
      schema = next;
    }
    return schema;
  };
  const list = (a: unknown, b: unknown) =>
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((v, i) => same(v, b[i]));
  // Choices, and the values of an enum, mean the same in any order. References
  // are left out of the order because their spelling says nothing.
  const sorted = (values: unknown[]) =>
    values
      .map((value) => ({
        value,
        key: JSON.stringify(value, (key, item) => (key === "$ref" ? "" : item)),
      }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(({ value }) => value);
  const same = (a: unknown, b: unknown): boolean => {
    const one = resolve(a);
    const other = resolve(b);
    if (one === other) return true;
    if (!one || !other || typeof one !== "object" || typeof other !== "object") return false;
    const pairs = assumed.get(one) ?? new Set<object>();
    if (pairs.has(other)) return true;
    assumed.set(one, pairs.add(other));
    const keys = (schema: Json) =>
      Object.keys(schema)
        .filter(
          (key) =>
            !isAnnotation(key) &&
            schema[key] !== defaults[key] &&
            !(key === "additionalProperties" && schema[key] !== false && !indexSchema(schema)),
        )
        .sort();
    const names = keys(one);
    if (JSON.stringify(names) !== JSON.stringify(keys(other))) return false;
    return names.every((key) => {
      const x = one[key];
      const y = other[key];
      if (key === "properties") {
        const properties = Object.keys(x).sort();
        return (
          JSON.stringify(properties) === JSON.stringify(Object.keys(y).sort()) &&
          properties.every((property) => same(x[property], y[property]))
        );
      }
      if (key === "items" || key === "additionalProperties") return same(x, y);
      if (key === "oneOf" || key === "anyOf" || key === "allOf") return list(sorted(x), sorted(y));
      if (key === "required")
        return JSON.stringify([...x].sort()) === JSON.stringify([...y].sort());
      if (Array.isArray(x) && Array.isArray(y))
        return JSON.stringify(sorted(x)) === JSON.stringify(sorted(y));
      return JSON.stringify(x) === JSON.stringify(y);
    });
  };
  return same(left, right);
}
