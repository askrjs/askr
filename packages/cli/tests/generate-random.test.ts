import { describe, expect, it } from "vite-plus/test";
import {
  expectClientsToTypecheck,
  generateFromDocuments,
  jsonContent,
  responseChecker,
  returns,
  type Files,
  type Json,
} from "./helpers/openapi-client";

// Raise the count to search further, for example ASKR_OPENAPI_SEEDS=500.
const seeds = Number(process.env.ASKR_OPENAPI_SEEDS ?? 16);
const first = Number(process.env.ASKR_OPENAPI_FIRST_SEED ?? 1);
const batch = 4;

// Names that clash with each other, with generated types and with globals.
const names = [
  "User",
  "user",
  "User2",
  "UserRequest",
  "Array",
  "Record",
  "Promise",
  "Response",
  "Error",
  "ClientOptions",
  "FetchClientOptions",
  "CreateUserBody",
  "C0Response200",
];
const files = ["openapi.json", "a.json", "b.json", "sub/c.json"];
const relativeFiles: Record<string, Record<string, string>> = {
  "openapi.json": { "a.json": "./a.json", "b.json": "./b.json", "sub/c.json": "sub/c.json" },
  "a.json": { "openapi.json": "openapi.json", "b.json": "./sub/../b.json" },
  "b.json": { "openapi.json": "./openapi.json", "a.json": "a.json" },
  "sub/c.json": { "openapi.json": "../openapi.json", "a.json": "../a.json" },
};

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit: number) => Math.floor(next() * limit);
  return {
    below,
    chance: (probability: number) => next() < probability,
    pick: <T>(values: readonly T[]) => values[below(values.length)]!,
  };
}
type Random = ReturnType<typeof random>;

interface Component {
  file: string;
  name: string;
  schema: Json;
}

const refTo = (from: string, target: Component) =>
  `${target.file === from ? "" : relativeFiles[from]![target.file]}#/components/schemas/${target.name}`;
const reachable = (from: string, target: Component) =>
  target.file === from || relativeFiles[from]![target.file] !== undefined;

const scalar = (rng: Random): Json =>
  rng.pick([
    { type: "string" },
    { type: "integer" },
    { type: "boolean" },
    { type: "string", enum: ["x", "y"] },
    { type: ["string", "null"] },
  ]);

/**
 * A schema for component `index`. References outside an object or array only go
 * to later components, so that no type is a plain alias of itself.
 */
function schema(
  rng: Random,
  all: Component[],
  index: number,
  depth: number,
  direct: boolean,
): Json {
  const own = all[index]!;
  const targets = all.filter(
    (target, at) => (!direct || at > index) && reachable(own.file, target),
  );
  const choice = rng.below(depth > 1 ? 2 : 8);
  if (choice === 7) {
    const part = (key: string) => ({
      type: "object",
      properties: { [key]: schema(rng, all, index, depth + 1, false) },
      required: [key],
    });
    return { allOf: [{ anyOf: [part("a"), part("b")] }, part("c")] };
  }
  if (choice === 1 && targets.length) return { $ref: refTo(own.file, rng.pick(targets)) };
  if (choice === 2) return { type: "array", items: schema(rng, all, index, depth + 1, false) };
  if (choice === 3)
    return {
      [rng.pick(["oneOf", "anyOf"])]: [
        schema(rng, all, index, depth + 1, direct),
        schema(rng, all, index, depth + 1, direct),
      ],
    };
  if (choice >= 4) {
    const properties: Json = {};
    const required: string[] = [];
    for (const key of ["a", "b", "c"]) {
      if (!rng.chance(0.5)) continue;
      properties[key] = schema(rng, all, index, depth + 1, false);
      if (rng.chance(0.6)) required.push(key);
    }
    return {
      type: "object",
      properties,
      required,
      ...(rng.chance(0.5)
        ? { additionalProperties: schema(rng, all, index, depth + 1, false) }
        : {}),
    };
  }
  return scalar(rng);
}

interface Case {
  documents: Record<string, Json>;
  components: Component[];
}

function createCase(rng: Random): Case {
  const components: Component[] = [];
  for (const file of files) {
    const used = new Set<string>();
    for (let count = 1 + rng.below(3); count > 0; count--) {
      const name = rng.pick(names);
      // Root component names must differ beyond their case.
      if (used.has(name.toLowerCase())) continue;
      used.add(name.toLowerCase());
      components.push({ file, name, schema: {} });
    }
  }
  components.forEach((component, index) => {
    const twins = components.filter(
      (target, at) =>
        at > index && target.name === component.name && reachable(component.file, target),
    );
    component.schema =
      twins.length && rng.chance(0.4)
        ? { $ref: refTo(component.file, rng.pick(twins)) }
        : schema(rng, components, index, 0, true);
  });
  // Some external schemas are copies of the root schema of their name.
  for (const component of components) {
    const root = components.find(
      (other) => other.file === "openapi.json" && other.name === component.name,
    );
    if (root && root !== component && !JSON.stringify(root.schema).includes("$ref"))
      if (rng.chance(0.5)) component.schema = root.schema;
  }

  const documents: Record<string, Json> = {};
  for (const file of files)
    documents[file] = {
      components: {
        schemas: Object.fromEntries(
          components.filter((c) => c.file === file).map((c) => [c.name, c.schema]),
        ),
      },
    };
  const paths: Json = {};
  components.forEach((component, index) => {
    const target = { $ref: refTo("openapi.json", component) };
    paths[`/c${index}`] = returns(`c${index}`, target);
    if (rng.chance(0.3))
      paths[`/p${index}`] = {
        post: {
          operationId: rng.pick(["createUser", "create_user", "CreateUser"]) + index,
          requestBody: jsonContent(target),
          responses: { "200": jsonContent({ type: "array", items: target }) },
        },
      };
  });
  for (const [at, operationId] of ["createUser", "create_user"].entries())
    paths[`/u${at}`] = {
      post: {
        operationId,
        requestBody: jsonContent({ type: "string" }),
        responses: { "200": jsonContent({ type: "string" }) },
      },
    };
  Object.assign(documents["openapi.json"]!, {
    openapi: "3.1.0",
    info: { title: "Random", version: "1" },
    paths,
  });
  return { documents, components };
}

function targetOf(all: Component[], file: string, reference: string): Component {
  return all.find((target) => reachable(file, target) && refTo(file, target) === reference)!;
}

/** What the document itself says, without any of the generator's code. */
function accepts(all: Component[], file: string, value: unknown, rule: Json): boolean {
  const check = (next: unknown, child: Json) => accepts(all, file, next, child);
  if (rule.$ref) {
    const target = targetOf(all, file, rule.$ref);
    return accepts(all, target.file, value, target.schema);
  }
  if (rule.oneOf) return rule.oneOf.filter((child: Json) => check(value, child)).length === 1;
  if (rule.anyOf) return rule.anyOf.some((child: Json) => check(value, child));
  if (rule.allOf) return rule.allOf.every((child: Json) => check(value, child));
  if (Array.isArray(rule.type))
    return rule.type.some((type: string) => check(value, { ...rule, type }));
  if (rule.enum) return rule.enum.includes(value);
  if (rule.type === "null") return value === null;
  if (rule.type === "string") return typeof value === "string";
  if (rule.type === "boolean") return typeof value === "boolean";
  if (rule.type === "integer") return Number.isInteger(value);
  if (rule.type === "array")
    return Array.isArray(value) && value.every((item) => check(item, rule.items));
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (rule.required.some((key: string) => !Object.hasOwn(value, key))) return false;
  return Object.entries(value).every(([key, item]) => {
    const child = Object.hasOwn(rule.properties, key)
      ? rule.properties[key]
      : rule.additionalProperties;
    return child === undefined || check(item, child);
  });
}

/** A value that is usually valid, or `undefined` if recursion did not end. */
function sample(rng: Random, all: Component[], file: string, rule: Json, depth: number): unknown {
  if (depth > 8) return undefined;
  if (rule.$ref) {
    const target = targetOf(all, file, rule.$ref);
    return sample(rng, all, target.file, target.schema, depth + 1);
  }
  if (rule.allOf) {
    const parts = rule.allOf.map((part: Json) => sample(rng, all, file, part, depth + 1));
    return parts.includes(undefined) ? undefined : Object.assign({}, ...parts);
  }
  const union = rule.oneOf ?? rule.anyOf;
  if (union) return sample(rng, all, file, rng.pick<Json>(union), depth + 1);
  const type = Array.isArray(rule.type) ? rng.pick<string>(rule.type) : rule.type;
  if (rule.enum) return rng.pick(rule.enum);
  if (type === "null") return null;
  if (type === "string") return "s";
  if (type === "boolean") return true;
  if (type === "integer") return 1;
  if (type === "array") {
    if (depth > 3 || rng.chance(0.4)) return [];
    const item = sample(rng, all, file, rule.items, depth + 1);
    return item === undefined ? undefined : [item];
  }
  const value: Json = {};
  const keys = Object.keys(rule.properties).filter(
    (key) => rule.required.includes(key) || (depth < 4 && rng.chance(0.6)),
  );
  if (rule.additionalProperties && depth < 4 && rng.chance(0.6)) keys.push("extra");
  for (const key of keys) {
    const child = Object.hasOwn(rule.properties, key)
      ? rule.properties[key]
      : rule.additionalProperties;
    const item = sample(rng, all, file, child, depth + 1);
    if (item === undefined) return undefined;
    value[key] = item;
  }
  return value;
}

/** Changes one part of a value, so that it is often invalid. */
function mutate(rng: Random, value: unknown): unknown {
  const other = () => rng.pick<unknown>(["s", "x", 1, 1.5, true, null, [], {}, { a: 1 }]);
  if (!value || typeof value !== "object" || rng.chance(0.2)) return other();
  if (Array.isArray(value)) return [...value.map((item) => mutate(rng, item)), other()];
  const keys = Object.keys(value);
  const copy: Json = { ...value };
  if (!keys.length || rng.chance(0.2)) copy[rng.pick(["a", "b", "extra"])] = other();
  else {
    const key = rng.pick(keys);
    if (rng.chance(0.3)) delete copy[key];
    else copy[key] = mutate(rng, copy[key]);
  }
  return copy;
}

/**
 * Whether a component uses one that has both kinds of property and leads back to
 * itself. TypeScript cannot always resolve such a type: the client may then not
 * type-check, or reject a valid value.
 */
function unresolvable(all: Component[], component: Component): boolean {
  const reached = (from: Component, seen = new Set<Component>()): Set<Component> => {
    for (const [, reference] of JSON.stringify(from.schema).matchAll(/"\$ref":"([^"]+)"/g)) {
      const to = targetOf(all, from.file, reference!);
      if (!seen.has(to)) reached(to, seen.add(to));
    }
    return seen;
  };
  const mixed = (schema: unknown): boolean =>
    !!schema &&
    typeof schema === "object" &&
    (("additionalProperties" in schema &&
      Object.keys((schema as Json).properties ?? {}).length > 0) ||
      Object.values(schema).some(mixed));
  return [component, ...reached(component)].some(
    (used) => mixed(used.schema) && reached(used).has(used),
  );
}

/** The type `operations.ts` gives the response of an operation. */
const responseType = (generated: Files, operation: number) =>
  `C${operation}Response200` +
  (generated["operations.ts"].includes(`type C${operation}Response200_2 =`) ? "_2" : "");

/** The client with each index signature typed as `additionalProperties` alone. */
const indexOnly = (generated: Files) =>
  Object.fromEntries(
    Object.entries(generated).map(([name, content]) => [
      name,
      content.replace(/(type With\$Properties<P, T> =)[^;]*;/, "$1 T;"),
    ]),
  ) as Files;

/** Whether a client type-checks. TypeScript can also fail while reporting why not. */
const typechecks = (generated: Files) =>
  expectClientsToTypecheck([{ files: generated }]).then(
    () => true,
    () => false,
  );

async function checkSeeds(from: number, count: number) {
  const clients: { files: Files; consumer: string }[] = [];
  for (let seed = from; seed < from + count; seed++) {
    const rng = random(seed);
    const { documents, components } = createCase(rng);
    const generated = await generateFromDocuments(documents);
    expect(await generateFromDocuments(documents), `seed ${seed}`).toEqual(generated);
    const check = await responseChecker(generated);
    const assignments: string[] = [];
    for (const [index, component] of components.entries()) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const value = sample(rng, components, component.file, component.schema, 0);
        for (const candidate of value === undefined
          ? [mutate(rng, {})]
          : [value, mutate(rng, value), mutate(rng, value)]) {
          const expected = accepts(components, component.file, candidate, component.schema);
          expect(
            await check(`c${index}`, candidate),
            `seed ${seed}, ${component.file} ${component.name}: ${JSON.stringify(candidate)}`,
          ).toBe(expected);
          // Every valid document must fit the type. Its own type is taken first,
          // because TypeScript also rejects unlisted keys in an object literal.
          if (expected && candidate === value) {
            const at = assignments.length / 2;
            assignments.push(
              `const d${at} = [${JSON.stringify(candidate)}] as const;`,
              `export const v${at}: T.${responseType(generated, index)} = null! as Writable<typeof d${at}>[0];`,
            );
          }
        }
      }
    }
    // Left out of the type check, not of the checks above: a recursive document
    // that does not type-check, and does not with the `additionalProperties`
    // types alone either.
    const recursive = components.some((component) => unresolvable(components, component));
    if (recursive && !(await typechecks(generated)) && !(await typechecks(indexOnly(generated))))
      continue;
    clients.push({
      files: generated,
      consumer: `import type * as T from "./operations";\ntype Writable<V> = { -readonly [K in keyof V]: Writable<V[K]> };\n${assignments.join("\n")}\nexport type Used = [typeof T, Writable<null>];\n`,
    });
  }
  await expectClientsToTypecheck(clients);
}

describe("clients of random documents with colliding names", () => {
  // One test for each batch, so that the time limit covers a few documents.
  for (let done = 0; done < seeds; done += batch) {
    const from = first + done;
    const count = Math.min(batch, seeds - done);
    it(`type-check, and validate what the document says (seeds ${from} to ${from + count - 1})`, async () => {
      await checkSeeds(from, count);
    }, 60_000);
  }
});
