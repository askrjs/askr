import { describe, expect, it } from "vite-plus/test";
import { generateFiles } from "../src/generate/generator";
import {
  expectClientsToTypecheck,
  jsonContent,
  loadClient,
  ref,
  responseChecker,
  returns,
  spec,
  type Files,
  type Json,
} from "./helpers/openapi-client";

const string = { type: "string" };
const object = (properties: Json, required = Object.keys(properties)) => ({
  type: "object",
  required,
  properties,
});
const union = (names: string[], mapping?: Json) => ({
  oneOf: names.map(ref),
  discriminator: { propertyName: "kind", ...(mapping ? { mapping } : {}) },
});
const shapes = (schemas: Json) => spec(schemas, { "/shape": returns("shape", ref("Shape")) });

describe("discriminator over members of several forms", () => {
  it("leaves a member that is a union to its own leaves", async () => {
    const files = generateFiles(
      shapes({
        Tri: object({ kind: { enum: ["tri"] } }),
        Sq: object({ kind: { enum: ["sq"] } }),
        Poly: { oneOf: [ref("Tri"), ref("Sq")] },
        Circle: object({ kind: string }),
        Shape: union(["Poly", "Circle"]),
      }),
    );

    const accepts = await responseChecker(files);
    for (const kind of ["tri", "sq", "Circle"]) expect(await accepts("shape", { kind })).toBe(true);
    for (const kind of ["Poly", "cow"]) expect(await accepts("shape", { kind })).toBe(false);
  }, 30_000);

  it("sees a limit behind allOf", async () => {
    const files = generateFiles(
      shapes({
        Kind: { type: "string", enum: ["c"] },
        Circle: object({ kind: { allOf: [ref("Kind")] } }),
        Square: object({ kind: string }),
        Shape: union(["Circle", "Square"]),
      }),
    );

    const accepts = await responseChecker(files);
    expect(await accepts("shape", { kind: "c" })).toBe(true);
    expect(await accepts("shape", { kind: "Square" })).toBe(true);
    expect(await accepts("shape", { kind: "Circle" })).toBe(false);
  }, 30_000);

  it("accepts null for a nullable member as well as its tag", async () => {
    const files = generateFiles(
      shapes({
        Cat: { ...object({ kind: string }), nullable: true },
        Dog: object({ kind: string }),
        Shape: union(["Cat", "Dog"]),
      }),
    );

    const accepts = await responseChecker(files);
    expect(await accepts("shape", null)).toBe(true);
    expect(await accepts("shape", { kind: "Cat" })).toBe(true);
    expect(await accepts("shape", { kind: "cow" })).toBe(false);
  }, 30_000);

  it.each<[string, Json]>([
    [
      "a union of members that take any tag",
      {
        Tri: object({ kind: string }),
        Poly: { oneOf: [ref("Tri")] },
        Circle: object({ kind: string }),
        Shape: union(["Poly", "Circle"]),
      },
    ],
    [
      "a property limited by a pattern",
      {
        Poly: object({ kind: { type: "string", pattern: "^p" } }),
        Circle: object({ kind: string }),
        Shape: union(["Poly", "Circle"]),
      },
    ],
    [
      "an optional property",
      {
        Poly: object({ kind: string }, []),
        Circle: object({ kind: string }),
        Shape: union(["Poly", "Circle"]),
      },
    ],
    [
      "two nullable members",
      {
        Poly: { ...object({ kind: string }), nullable: true },
        Circle: { ...object({ kind: string }), nullable: true },
        Shape: union(["Poly", "Circle"]),
      },
    ],
    [
      "a tag that another member lists",
      {
        Poly: object({ kind: { const: "Circle" } }),
        Circle: object({ kind: string }),
        Shape: union(["Poly", "Circle"]),
      },
    ],
  ])("refuses %s, which it cannot tell apart", (_case, schemas) => {
    expect(() => generateFiles(shapes(schemas))).toThrow(
      "#/components/schemas/Shape/discriminator",
    );
  });
});

describe("discriminator refusals", () => {
  it("say what to change", () => {
    const schemas = {
      Poly: object({ kind: string }, []),
      Circle: object({ kind: string }),
      Shape: union(["Poly", "Circle"]),
    };

    expect(() => generateFiles(shapes(schemas))).toThrow(
      /make "kind" required.*string.*const or enum/,
    );
  });

  it("locate a bad mapping in a nested union", () => {
    const schemas = {
      Tri: object({ kind: { const: "tri" } }),
      Poly: union(["Tri"], { x: "Missing" }),
      Circle: object({ kind: string }),
      Shape: union(["Poly", "Circle"]),
    };

    expect(() => generateFiles(shapes(schemas))).toThrow(
      "#/components/schemas/Poly/discriminator/mapping/x",
    );
  });
});

/** A small generator with a fixed sequence (mulberry32). */
function random(seed: number) {
  return (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % below;
  };
}

/** A union of members of random forms, with every value one member allows. */
function randomDocument(next: ReturnType<typeof random>) {
  const schemas: Json = { Base: object({ kind: string }) };
  const values: unknown[] = [];
  const mapping: Json = {};
  let count = 0;
  let nullable = false;
  const leaf = (inUnion: boolean): string => {
    const name = `M${count++}`;
    // A leaf of a union has to limit its tag, or nothing could tell it apart.
    const form = inUnion ? 1 + next(3) : next(4);
    const literal = `v${name}`;
    const own = { [`own${name}`]: { type: "integer" } };
    let schema: Json;
    let tags = [literal];
    if (form === 0) {
      schema = object({ kind: string, ...own });
      const mapped = next(3);
      tags = mapped ? [`t${name}`, `u${name}`].slice(0, mapped) : [name];
      if (mapped) for (const tag of tags) mapping[tag] = name;
    } else if (form === 1) schema = object({ kind: { const: literal }, ...own });
    else if (form === 2) {
      schemas[`K${name}`] = { type: "string", enum: [literal] };
      schema = object({ kind: { allOf: [ref(`K${name}`)] }, ...own });
    } else
      schema = {
        allOf: [ref("Base"), object({ kind: { enum: [literal] }, ...own })],
      };
    const withNull = !nullable && next(4) === 0;
    if (withNull) {
      nullable = true;
      schema.nullable = true;
      values.push(null);
    }
    schemas[name] = schema;
    for (const kind of tags) values.push({ kind, [`own${name}`]: next(100) });
    return name;
  };
  const member = (depth: number): string => {
    if (depth > 1 || next(3)) return leaf(depth > 0);
    const name = `U${count++}`;
    schemas[name] = { oneOf: [member(depth + 1), member(depth + 1)].map(ref) };
    return name;
  };
  const members = Array.from({ length: 2 + next(3) }, () => member(0));
  schemas.Shape = union(members, Object.keys(mapping).length ? mapping : undefined);
  return { schemas, values };
}

describe("random discriminated unions", () => {
  it("decode and encode every value of a member, and no unknown tag", async () => {
    const next = random(20261223);
    const clients: { files: Files }[] = [];
    for (let index = 0; index < 25; index += 1) {
      const { schemas, values } = randomDocument(next);
      const shape = jsonContent(ref("Shape"));
      const files = generateFiles(
        spec(schemas, {
          "/shape": {
            ...returns("shape", ref("Shape")),
            post: {
              operationId: "send",
              requestBody: { required: true, ...shape },
              responses: { "200": shape },
            },
          },
        }),
      );
      clients.push({ files });
      const createApiClient = await loadClient(files);
      let response: unknown;
      const client = createApiClient({
        baseUrl: "https://example.test",
        fetch: async () => Response.json(response),
      });
      const document = JSON.stringify(schemas);
      for (const value of values) {
        response = value;
        expect([document, value, (await client.shape()).ok]).toEqual([document, value, true]);
        const sent = await client.send({ body: value });
        expect([document, value, sent.ok]).toEqual([document, value, true]);
      }
      response = { kind: "unknown" };
      expect((await client.shape()).ok).toBe(false);
      expect((await client.send({ body: response })).kind).toBe("request");
    }
    await expectClientsToTypecheck(clients.slice(0, 8), [false]);
  }, 120_000);
});
