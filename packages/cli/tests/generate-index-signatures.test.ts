import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vite-plus/test";
import { generateFiles } from "../src/generate/generator";
import { ref, spec, type Json } from "./helpers/generated-client";

// Raise the count to search further, for example ASKR_OPENAPI_SEEDS=5000.
const seeds = Number(process.env.ASKR_OPENAPI_SEEDS ?? 300);
const first = Number(process.env.ASKR_OPENAPI_FIRST_SEED ?? 1);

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

const keys = ["a", "b", "c"];
const scalar = (rng: Random): Json =>
  rng.pick<Json>([
    { type: "string" },
    { type: "integer" },
    { type: "number" },
    { type: "boolean" },
    { type: "boolean", enum: [true, false] },
    { type: "boolean", enum: [true] },
    { type: "string", enum: ["x"] },
    { type: "string", enum: ["x", "y"] },
    { type: "integer", enum: [1, 2] },
    { type: "string", const: "y" },
    { type: ["string", "null"] },
    { type: "null" },
    { type: "object" },
  ]);

const plainObject = (rng: Random): Json => ({
  type: "object",
  properties: { [rng.pick(keys)]: scalar(rng) },
  required: [],
});

/**
 * References outside an object or array only go to earlier components, so that
 * no type is a plain alias of itself.
 */
function schema(
  rng: Random,
  count: number,
  at: number,
  depth: number,
  direct: boolean,
  anyIntersection: boolean,
): Json {
  const child = (nested: boolean) =>
    schema(rng, count, at, depth + 1, nested ? false : direct, anyIntersection);
  const reference = () => {
    const limit = direct ? at : count;
    return limit ? ref(`C${rng.below(limit)}`) : scalar(rng);
  };
  const object = (): Json => {
    const properties: Json = {};
    const required: string[] = [];
    for (const key of keys) {
      if (!rng.chance(0.4)) continue;
      properties[key] = child(true);
      if (rng.chance(0.7)) required.push(key);
    }
    return {
      type: "object",
      properties,
      required,
      ...(rng.chance(0.25) ? { additionalProperties: child(true) } : {}),
    };
  };
  switch (rng.below(depth > 2 ? 3 : 10)) {
    case 0:
    case 1:
      return scalar(rng);
    case 2:
      return reference();
    case 3:
      return { type: "array", items: child(true) };
    case 4:
      return { [rng.pick(["oneOf", "anyOf"])]: [child(false), child(false)] };
    case 5:
      if (anyIntersection)
        return { allOf: [rng.chance(0.5) ? reference() : object(), child(false)] };
      // Intersections of objects, which is what `allOf` is for.
      return {
        allOf: [
          rng.chance(0.5) ? ref("Plain") : plainObject(rng),
          rng.chance(0.3) ? { anyOf: [plainObject(rng), ref("Plain")] } : plainObject(rng),
        ],
      };
    case 6:
      return { ...object(), nullable: true };
    case 7:
      return {
        anyOf: ["x", "y"].map((value) => ({
          type: "object",
          properties: { k: { type: "string", enum: [value] }, a: scalar(rng) },
          required: ["k"],
        })),
      };
    default:
      return object();
  }
}

/** A schema that often, but not always, accepts what another one does. */
function near(rng: Random, value: Json): Json {
  if (value.$ref || value.nullable) return value;
  if (rng.chance(0.2)) return { ...value, nullable: true };
  if (value.enum) return { type: value.type };
  if (value.properties) {
    const properties: Json = {};
    const required: string[] = [];
    for (const [key, property] of Object.entries<Json>(value.properties)) {
      if (rng.chance(0.15)) continue;
      properties[key] = rng.chance(0.6) ? property : near(rng, property);
      if (value.required.includes(key) && rng.chance(0.8)) required.push(key);
    }
    if (rng.chance(0.2)) properties.d = scalar(rng);
    return { ...value, properties, required };
  }
  if (value.items) return { ...value, items: near(rng, value.items) };
  return value;
}

function createSchemas(rng: Random, anyIntersection: boolean): Json {
  const count = 2 + rng.below(3);
  const make = (at: number, depth: number) => schema(rng, count, at, depth, true, anyIntersection);
  const schemas: Json = { Plain: plainObject(rng) };
  for (let at = 0; at < count; at++) schemas[`C${at}`] = make(at, 0);
  const properties: Json = {};
  for (const key of keys.slice(0, 1 + rng.below(2)))
    properties[key] = rng.chance(0.6) ? ref(`C${rng.below(count)}`) : make(count, 1);
  const one = rng.pick<Json>(Object.values(properties));
  const target = one.$ref ? schemas[one.$ref.split("/").at(-1)] : one;
  schemas.X = {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: rng.pick([
      () => one,
      () => near(rng, target),
      () => near(rng, target),
      () => ref(`C${rng.below(count)}`),
      () => ({ anyOf: [near(rng, target), scalar(rng)] }),
      () => make(count, 1),
    ])(),
  };
  return schemas;
}

const isUnion = (value: Json): boolean => {
  if (value.nullable) return true;
  if (value.$ref) return false;
  if (Array.isArray(value.type)) return value.type.length > 1;
  if (value.const !== undefined) return false;
  if (value.enum) return value.enum.length > 1;
  if (value.oneOf || value.anyOf) return true;
  return value.allOf?.length === 1 && isUnion(value.allOf[0]);
};

/** The declarations with `additionalProperties` as the index signature's type. */
function plain(value: Json): string {
  if (value.nullable) return `(${plain({ ...value, nullable: false })}) | null`;
  if (value.$ref) return value.$ref.split("/").at(-1);
  if (Array.isArray(value.type))
    return [...value.type.filter((type: string) => type !== "null"), "null"]
      .map((type: string) => (type === "null" ? type : plain({ ...value, type })))
      .join(" | ");
  if (value.const !== undefined) return JSON.stringify(value.const);
  if (value.enum) return value.enum.map((item: unknown) => JSON.stringify(item)).join(" | ");
  if (value.oneOf || value.anyOf) return (value.oneOf ?? value.anyOf).map(plain).join(" | ");
  if (value.allOf)
    return value.allOf
      .map((item: Json) => (isUnion(item) ? `(${plain(item)})` : plain(item)))
      .join(" & ");
  if (value.type === "integer") return "number";
  if (["string", "number", "boolean", "null"].includes(value.type)) return value.type;
  if (value.items) return `Array<${plain(value.items)}>`;
  const lines = Object.entries<Json>(value.properties ?? {}).map(
    ([key, item]) =>
      `  ${JSON.stringify(key)}${value.required?.includes(key) ? "" : "?"}: ${plain(item)};`,
  );
  if (value.additionalProperties)
    lines.push(`  [key: string]: ${plain(value.additionalProperties)};`);
  return `{\n${lines.join("\n")}\n}`;
}

const declarations = (schemas: Json) =>
  `${Object.keys(schemas)
    .sort()
    .map((name) => `export type ${name} = ${plain(schemas[name])};`)
    .join("\n\n")}\n`;

/** The files among `sources` that do not type-check in strict mode. */
function failing(root: string, names: string[], exactOptionalPropertyTypes: boolean) {
  const program = ts.createProgram({
    rootNames: names.map((name) => join(root, name)),
    options: {
      strict: true,
      exactOptionalPropertyTypes,
      noEmit: true,
      types: [],
      lib: ["lib.es2022.d.ts"],
      target: ts.ScriptTarget.ES2022,
    },
  });
  return new Map(
    ts
      .getPreEmitDiagnostics(program)
      .map((diagnostic) => [
        diagnostic.file!.fileName.split("/").at(-1)!,
        ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      ]),
  );
}

describe("index signatures of random schemas", () => {
  it(
    "keep the additionalProperties type exactly when TypeScript accepts it",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "askr-index-signatures-"));
      try {
        const cases = [];
        for (let seed = first; seed < first + seeds; seed++) {
          // Every fourth document intersects arbitrary types. TypeScript's rules
          // for those are not all followed, so its output only has to compile.
          const exactly = seed % 4 !== 0;
          const schemas = createSchemas(random(seed), !exactly);
          const expected = declarations(schemas);
          const actual = generateFiles(spec(schemas))["schemas.ts"];
          await writeFile(join(root, `plain${seed}.ts`), expected);
          await writeFile(join(root, `generated${seed}.ts`), actual);
          cases.push({ seed, schemas, expected, actual, exactly });
        }
        const names = cases.flatMap(({ seed }) => [`plain${seed}.ts`, `generated${seed}.ts`]);
        const strict = failing(root, names, false);
        const exact = failing(
          root,
          cases.map(({ seed }) => `generated${seed}.ts`),
          true,
        );
        let accepted = 0;
        for (const { seed, schemas, expected, actual, exactly } of cases) {
          const what = `seed ${seed}: ${JSON.stringify(schemas)}`;
          expect(strict.get(`generated${seed}.ts`), what).toBeUndefined();
          expect(exact.get(`generated${seed}.ts`), what).toBeUndefined();
          if (!exactly || strict.has(`plain${seed}.ts`)) continue;
          accepted++;
          expect(actual, what).toBe(expected);
        }
        // Both outcomes must be well represented for the comparison to mean much.
        expect(accepted).toBeGreaterThan(seeds / 5);
        expect(accepted).toBeLessThan((seeds * 4) / 5);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    30_000 + seeds * 100,
  );
});
