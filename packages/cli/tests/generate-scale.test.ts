import { Session } from "node:inspector/promises";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

type Json = Record<string, any>;
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const spec = (schemas: Json) => ({
  openapi: "3.1.0",
  info: { title: "t", version: "1" },
  paths: {
    "/a": {
      get: {
        operationId: "read",
        responses: { "200": { content: { "application/json": { schema: ref("X") } } } },
      },
    },
  },
  components: { schemas },
});

// Counting starts before the generator is loaded, so that V8 compiles none of it
// without counters.
const session = new Session();
let generateFiles: typeof import("../src/generate/generator").generateFiles;
beforeAll(async () => {
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  ({ generateFiles } = await import("../src/generate/generator"));
});
afterAll(() => session.disconnect());

/** How often V8 ran the blocks of the generator's code, which no machine changes. */
async function work(document: Json) {
  // Taking the counts also sets them back to zero.
  await session.post("Profiler.takePreciseCoverage");
  const files = generateFiles(document);
  const { result } = await session.post("Profiler.takePreciseCoverage");
  let blocks = 0;
  for (const script of result)
    if (script.url.includes("/src/generate/"))
      for (const { ranges } of script.functions) for (const { count } of ranges) blocks += count;
  return { blocks, length: Object.values(files).join("").length };
}

const string = { type: "string" };
const object = (properties: Json, additionalProperties?: Json | boolean) => ({
  type: "object",
  properties,
  ...(additionalProperties ? { additionalProperties } : {}),
});

const documents: [string, number, (size: number) => Json][] = [
  [
    "pairs of components that refer to each other",
    100,
    (size) => {
      // Comparing A0 with B0 leads to every pair of an A and a B.
      const schemas: Json = {};
      for (let i = 0; i < size; i++) {
        const next = (i + 1) % size;
        schemas[`A${i}`] = object({ x: ref(`A${next}`), y: ref(`A${i}`) });
        schemas[`B${i}`] = object({ x: ref(`B${i}`), y: ref(`B${next}`) });
      }
      schemas.X = object({ a: ref("A0") }, ref("B0"));
      return spec(schemas);
    },
  ],
  [
    "chains of allOf",
    200,
    (size) => {
      const schemas: Json = {};
      for (const side of ["A", "B"])
        for (let i = 0; i < size; i++)
          schemas[`${side}${i}`] = {
            allOf: [
              i + 1 < size ? ref(`${side}${i + 1}`) : object({ end: string }),
              object({ [`p${i}`]: string }),
            ],
          };
      schemas.X = object({ a: ref("A0") }, ref("B0"));
      return spec(schemas);
    },
  ],
  ...(["anyOf", "allOf"] as const).map((keyword): [string, number, (size: number) => Json] => [
    `chains of ${keyword} that refer to each component twice, in a closed allOf`,
    12,
    (size) => {
      const schemas: Json = {};
      for (let i = 0; i < size; i++)
        schemas[`C${i}`] = { [keyword]: [ref(`C${i + 1}`), ref(`C${i + 1}`)] };
      schemas[`C${size}`] = object({ a: string }, true);
      schemas.X = { type: "object", allOf: [ref("C0")], unevaluatedProperties: false };
      return spec(schemas);
    },
  ]),
  [
    "a oneOf of many members with a format that is not checked",
    200,
    (size) => {
      const schemas: Json = {};
      const members = [];
      for (let i = 0; i < size; i++) {
        schemas[`C${i}`] = object({
          kind: { type: "string", enum: [`k${i}`] },
          at: { type: "string", format: "custom" },
        });
        members.push(ref(`C${i}`));
      }
      schemas.X = { oneOf: members };
      return spec(schemas);
    },
  ],
  [
    "a oneOf of members that differ only deep inside",
    200,
    (size) => {
      const members = [];
      for (let i = 0; i < size; i++) {
        let member: Json = object({ kind: { type: "string", enum: [`k${i}`] } });
        for (let depth = 0; depth < 5; depth++) member = object({ data: member });
        members.push({
          ...member,
          properties: { ...member.properties, at: { type: "string", format: "custom" } },
        });
      }
      return spec({ X: { oneOf: members } });
    },
  ],
  [
    "objects nested inline that mix properties and maps",
    9,
    (size) => {
      let nested: Json = object({ a: string }, { type: "integer" });
      for (let i = 0; i < size; i++) nested = object({ a: nested }, { type: "integer" });
      return spec({ X: nested });
    },
  ],
];

describe("generating from larger documents", () => {
  it.each(documents)(
    "takes work and output in step with the size of %s",
    async (_kind, size, document) => {
      const small = await work(document(size));
      const large = await work(document(size * 2));
      expect(small.blocks).toBeGreaterThan(size);
      expect(large.blocks).toBeLessThan(small.blocks * 2.5);
      expect(large.length).toBeLessThan(small.length * 2.5);
    },
    60_000,
  );
});
