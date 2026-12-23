import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vite-plus/test";
import { generateFiles } from "../src/generate/generator";
import { ref, spec, type Json } from "./helpers/openapi-client";

/** Lets a test generate what there would be without the repair. */
const repair = vi.hoisted(() => ({ off: false }));
vi.mock("../src/generate/index-signatures", async (original) => {
  const actual = await original<typeof import("../src/generate/index-signatures")>();
  return {
    repairIndexSignatures: <T extends Record<string, string>>(files: T) =>
      repair.off ? { files, unresolved: [] } : actual.repairIndexSignatures(files),
  };
});

// Raise the count to search further, for example ASKR_OPENAPI_SEEDS=5000.
const seeds = Number(process.env.ASKR_OPENAPI_SEEDS ?? 120);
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

/**
 * Objects that reach each other through properties, maps, arrays and unions,
 * where a property is often what the index accepts.
 */
function createRecursiveSchemas(rng: Random): Json {
  const count = 1 + rng.below(3);
  const any = () => ref(`C${rng.below(count)}`);
  const map = (of: Json): Json => ({ type: "object", additionalProperties: of });
  const nested = (depth: number): Json =>
    rng.pick<() => Json>([
      any,
      any,
      () => (depth > 1 ? any() : map(nested(depth + 1))),
      () => (depth > 1 ? any() : { type: "array", items: nested(depth + 1) }),
      () => (depth > 1 ? any() : { anyOf: [nested(depth + 1), scalar(rng)] }),
      () => ({ ...any(), nullable: true }),
      () => (depth > 1 ? scalar(rng) : object(depth + 1)),
      () => scalar(rng),
    ])();
  const object = (depth: number): Json => {
    const properties: Json = {};
    const required: string[] = [];
    for (const key of keys) {
      if (!rng.chance(0.35)) continue;
      properties[key] = nested(depth);
      if (rng.chance(0.6)) required.push(key);
    }
    const values = Object.values<Json>(properties);
    const index =
      values.length && rng.chance(0.5)
        ? rng.pick([
            () => rng.pick(values),
            () => map(rng.pick(values)),
            () => near(rng, rng.pick(values)),
          ])()
        : nested(depth);
    return {
      type: "object",
      properties,
      required,
      ...(rng.chance(0.7) ? { additionalProperties: index } : {}),
    };
  };
  const schemas: Json = {};
  for (let at = 0; at < count; at++) schemas[`C${at}`] = object(0);
  return schemas;
}

/** Whether a component with an index signature leads back to itself. */
function recursive(schemas: Json): boolean {
  const reached = (name: string, seen: Set<string>): Set<string> => {
    for (const [, next] of JSON.stringify(schemas[name]).matchAll(/schemas\/(\w+)"/g))
      if (!seen.has(next!)) reached(next!, seen.add(next!));
    return seen;
  };
  return Object.keys(schemas).some(
    (name) =>
      JSON.stringify(schemas[name]).includes('"additionalProperties"') &&
      reached(name, new Set()).has(name),
  );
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

/** A value the schema accepts, or `tooDeep` where it would not end. */
const tooDeep = Symbol();
function value(rng: Random, node: Json, schemas: Json, depth: number): unknown {
  const child = (next: Json) => value(rng, next, schemas, depth + 1);
  if (depth > 8) throw tooDeep;
  if (node.nullable && rng.chance(0.2)) return null;
  if (node.$ref) return child(schemas[node.$ref.split("/").at(-1)]);
  if (Array.isArray(node.type)) return child({ ...node, type: rng.pick<string>(node.type) });
  if (node.const !== undefined) return node.const;
  if (node.enum) return rng.pick<unknown>(node.enum);
  if (node.oneOf || node.anyOf) return child(rng.pick<Json>(node.oneOf ?? node.anyOf));
  if (node.allOf) {
    const parts: unknown[] = node.allOf.map(child);
    return parts.every((part) => part && typeof part === "object" && !Array.isArray(part))
      ? Object.assign({}, ...parts)
      : parts[0];
  }
  if (node.type === "string") return "s";
  if (node.type === "integer" || node.type === "number") return 1;
  if (node.type === "boolean") return true;
  if (node.type === "null") return null;
  if (node.items) return depth > 3 || rng.chance(0.2) ? [] : [child(node.items)];
  const result: Record<string, unknown> = {};
  for (const [key, property] of Object.entries<Json>(node.properties ?? {}))
    if (node.required?.includes(key) || (depth < 4 && rng.chance(0.6)))
      result[key] = child(property);
  if (node.additionalProperties)
    for (const key of ["yy", "zz"])
      if (depth < 4 && rng.chance(0.5)) result[key] = child(node.additionalProperties);
  return result;
}

/** Statements that read members through the index of each object type that has one. */
function memberReads(schemas: Json): string[] {
  return Object.keys(schemas)
    .sort()
    .filter((name) => schemas[name].additionalProperties)
    .flatMap((name, at) => {
      const item = `x${at}!["k"]!`;
      return [
        `declare const x${at}: T.${name};`,
        ...[...keys, "d", "k", "zz"].flatMap((key, i) => [
          `export const p${at}_${i} = ${item}.${key};`,
          `export function d${at}_${i}() { const { ${key}: found } = ${item}; return found; }`,
          `export const i${at}_${i} = ${item}["${key}"]?.["zz"];`,
          `export const n${at}_${i} = ${item}.${key}?.a;`,
        ]),
        `export const u${at}: T.${name} = { ...x${at}!, unknown: ${item} };`,
        `export const e${at}: T.${name} = { ...x${at}!, unknown: { unknown: 1 } };`,
      ];
    });
}

/** Programs that read, write and build each type, one statement to a line. */
function programs(rng: Random, schemas: Json, seed: number) {
  const names = Object.keys(schemas).sort();
  const lines = (from: string, statements: string[]) =>
    [`import type * as T from "./${from}${seed}";`, ...statements, ""].join("\n");
  const literals = names.flatMap((name, at) =>
    [0, 1, 2, 3, 4, 5].map((i) => {
      let built: unknown;
      try {
        built = value(rng, schemas[name], schemas, 0);
      } catch (error) {
        if (error !== tooDeep) throw error;
        return { valid: false, line: "export {};" };
      }
      // Some are made wrong, so that what is rejected is compared too.
      if (i > 3 && built && typeof built === "object" && !Array.isArray(built))
        Object.assign(built, { [rng.pick([...keys, "d", "zz"])]: rng.pick([1, "x", null, {}]) });
      const line = `export const v${at}_${i}: T.${name} = ${JSON.stringify(built)};`;
      return { valid: i <= 3, line };
    }),
  );
  const uses = {
    [`read${seed}.ts`]: lines(
      "generated",
      names.map(
        (name, at) => `export const r${at}: import("./plain${seed}").${name} = null! as T.${name};`,
      ),
    ),
    [`write${seed}.ts`]: lines(
      "generated",
      names.map(
        (name, at) => `export const w${at}: T.${name} = null! as import("./plain${seed}").${name};`,
      ),
    ),
    [`before${seed}.ts`]: lines(
      "plain",
      literals.map(({ line }) => line),
    ),
    [`after${seed}.ts`]: lines(
      "generated",
      literals.map(({ line }) => line),
    ),
    [`members-before${seed}.ts`]: lines("plain", memberReads(schemas)),
    [`members-after${seed}.ts`]: lines("generated", memberReads(schemas)),
  };
  // The lines whose value the schema accepts.
  return { uses, valid: literals.flatMap(({ valid }, at) => (valid ? [at + 1] : [])) };
}

/** The lines that do not type-check in strict mode, for each file. */
function failing(root: string, names: string[], exact: boolean) {
  const program = ts.createProgram({
    rootNames: names.map((name) => join(root, name)),
    options: {
      strict: true,
      exactOptionalPropertyTypes: exact,
      noUncheckedIndexedAccess: exact,
      noEmit: true,
      types: [],
      lib: ["lib.es2022.d.ts"],
      target: ts.ScriptTarget.ES2022,
    },
  });
  const result = new Map<string, Map<number, string>>();
  const codes = new Map<string, string[]>();
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    const file = diagnostic.file!;
    const name = file.fileName.split("/").at(-1)!;
    const { line } = file.getLineAndCharacterOfPosition(diagnostic.start!);
    if (!result.has(name)) result.set(name, new Map());
    result.get(name)!.set(line, ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    codes.set(name, [...(codes.get(name) ?? []), `line ${line}: TS${diagnostic.code}`]);
  }
  return { result, codes };
}

function unrepaired(schemas: Json): string {
  repair.off = true;
  try {
    return generateFiles(spec(schemas))["schemas.ts"];
  } finally {
    repair.off = false;
  }
}

describe("index signatures of random schemas", () => {
  it(
    "accept all the code that the additionalProperties type alone accepts",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "askr-index-signatures-"));
      try {
        const cases = [];
        for (let seed = first; seed < first + seeds; seed++) {
          // Odd seeds build recursive types, and every eighth seed intersects any types.
          const rng = random(seed);
          const schemas =
            seed % 2 ? createRecursiveSchemas(rng) : createSchemas(rng, seed % 8 === 0);
          const { valid, uses } = programs(rng, schemas, seed);
          const files = {
            [`plain${seed}.ts`]: declarations(schemas),
            [`generated${seed}.ts`]: generateFiles(spec(schemas))["schemas.ts"],
            [`unrepaired${seed}.ts`]: unrepaired(schemas),
            ...uses,
          };
          for (const [name, content] of Object.entries(files))
            await writeFile(join(root, name), content);
          cases.push({ seed, schemas, valid, names: Object.keys(files) });
        }
        let compared = 0;
        for (const exact of [false, true]) {
          const { result, codes } = failing(
            root,
            cases.flatMap((item) => item.names),
            exact,
          );
          for (const { seed, schemas, valid } of cases) {
            const what = `seed ${seed}, exact ${exact}: ${JSON.stringify(schemas)}`;
            const of = (name: string) => result.get(`${name}${seed}.ts`) ?? new Map();
            // What compiles without the repair is left as it is.
            if (!exact && !of("unrepaired").size)
              expect(await readFile(join(root, `generated${seed}.ts`), "utf8"), what).toBe(
                await readFile(join(root, `unrepaired${seed}.ts`), "utf8"),
              );
            // TypeScript cannot resolve every recursive type with
            // `exactOptionalPropertyTypes`, which the repair does not look at.
            if (exact && of("generated").size && of("plain").size && recursive(schemas)) continue;
            expect([...of("generated")], what).toEqual([]);
            const before = of("before");
            const rejected = [...of("after")].filter(([line]) => !before.has(line));
            // TypeScript cannot express every intersection.
            if (!JSON.stringify(schemas).includes("allOf"))
              expect(
                rejected.filter(([line]) => valid.includes(line)),
                what,
              ).toEqual([]);
            if (of("plain").size) continue;
            compared++;
            expect([...of("write")], what).toEqual([]);
            expect(rejected, what).toEqual([]);
            expect([...of("read")], what).toEqual([]);
            expect(codes.get(`members-after${seed}.ts`), what).toEqual(
              codes.get(`members-before${seed}.ts`),
            );
          }
        }
        // Enough of the documents must have type-checked without the property types.
        expect(compared).toBeGreaterThan(seeds / 3);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    60_000 + seeds * 500,
  );
});
