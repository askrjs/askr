import { pascal } from "./external-schemas";
import { sameSchema } from "./same-schema";

type Json = Record<string, any>;

export const pointerPart = (value: string): string =>
  decodeURIComponent(value).replace(/~1/g, "/").replace(/~0/g, "~");

export const componentRef = (name: string) =>
  `#/components/schemas/${name.replace(/%/g, "%25").replace(/~/g, "~0").replace(/\//g, "~1")}`;

/** What a reference into the component schemas points to, at any depth. */
export function referenced(document: Json, ref: unknown): Json | undefined {
  if (typeof ref !== "string" || !ref.startsWith("#/components/schemas/")) return undefined;
  let value: any = document;
  for (const part of ref.slice(2).split("/")) {
    const key = pointerPart(part);
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value && typeof value === "object" ? value : undefined;
}

/**
 * Rewrites each reference to a part of a component schema, such as
 * `#/components/schemas/User/properties/Name`, so that it can be typed. It takes
 * the component named after that part if the two are identical, and a copy of the
 * part otherwise. The document is returned unchanged if it has none.
 */
export function resolvePartReferences(document: Json): Json {
  const schemas: Json = document.components?.schemas ?? {};
  const follow = (schema: Json) => referenced(document, schema.$ref);
  const open = new Set<string>();
  const visit = (value: any): any => {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      const items = value.map(visit);
      return items.some((item, at) => item !== value[at]) ? items : value;
    }
    const ref: unknown = value.$ref;
    if (typeof ref === "string" && /^#\/components\/schemas\/[^/]+\/./.test(ref)) {
      const target = referenced(document, ref);
      if (target && !open.has(ref)) {
        const part = pascal(pointerPart(ref.split("/").at(-1)!));
        const name = Object.keys(schemas).find((key) => pascal(key) === part);
        if (name !== undefined && sameSchema(target, schemas[name], follow))
          return { ...value, $ref: componentRef(name) };
        const { $ref: _ref, ...siblings } = value;
        open.add(ref);
        const copy = visit({ ...target, ...siblings });
        open.delete(ref);
        return copy;
      }
    }
    let changed = false;
    const entries = Object.entries(value).map(([key, child]) => {
      const next = key === "x-adapter-group" ? child : visit(child);
      changed ||= next !== child;
      return [key, next];
    });
    return changed ? Object.fromEntries(entries) : value;
  };
  return visit(document);
}
