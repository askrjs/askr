import { describe, expect, it } from "vite-plus/test";
import { generateFiles } from "../src/generate/generator";
import {
  expectClientsToTypecheck,
  generateFromDocuments,
  jsonContent,
  ref,
  responseChecker,
  returns,
  spec,
  type Json,
} from "./helpers/openapi-client";

const object = (properties: Json, extra: Json = {}) => ({ type: "object", properties, ...extra });
const string = { type: "string" };
const integer = { type: "integer" };

describe("documents without schemas or operations", () => {
  it("generates an index that type-checks", async () => {
    await expectClientsToTypecheck(
      [
        { openapi: "3.1.0", paths: {} },
        { openapi: "3.1.0", paths: { "/a": returns("a", string) } },
        spec({ A: string }),
      ].map((document) => ({
        files: generateFiles(document),
        consumer: `import { createApiClient } from "./index"; void createApiClient();`,
      })),
    );
  }, 30_000);
});
describe("additionalProperties beside declared properties", () => {
  const document = spec(
    {
      Mixed: object(
        { id: integer, name: string },
        { required: ["id"], additionalProperties: string },
      ),
      Optional: object({ note: string }, { additionalProperties: string }),
      Nested: object(
        { child: ref("Mixed") },
        { required: ["child"], additionalProperties: object({ a: integer }) },
      ),
      Directional: object(
        { id: { type: "integer", readOnly: true }, secret: { type: "string", writeOnly: true } },
        { required: ["id", "secret"], additionalProperties: string },
      ),
    },
    {
      "/mixed": returns("mixed", ref("Mixed")),
      "/optional": returns("optional", ref("Optional")),
      "/nested": returns("nested", ref("Nested")),
      "/directional": {
        post: {
          operationId: "save",
          requestBody: jsonContent(ref("Directional")),
          responses: { "200": jsonContent(ref("Directional")) },
        },
      },
    },
  );

  it("types every valid document and validates each property with its own schema", async () => {
    const files = generateFiles(document);
    await expectClientsToTypecheck([
      {
        files,
        consumer: `
          import type { Mixed, Nested, Optional } from "./schemas";
          export const mixed: Mixed = { id: 1, name: "a", other: "b" };
          export const bare: Mixed = { id: 1 };
          export const optional: Optional = {};
          export const nested: Nested = { child: mixed, other: { a: 1 } };
        `,
      },
    ]);
    const valid = await responseChecker(files);
    expect(await valid("mixed", { id: 1, name: "a", other: "b" })).toBe(true);
    expect(await valid("mixed", { id: "1" })).toBe(false);
    expect(await valid("mixed", { id: 1, other: 2 })).toBe(false);
    expect(await valid("optional", {})).toBe(true);
    expect(await valid("optional", { note: 1 })).toBe(false);
    expect(await valid("nested", { child: { id: 1 }, other: { a: 1 } })).toBe(true);
    expect(await valid("nested", { child: { id: 1 }, other: { a: "1" } })).toBe(false);
  }, 30_000);
});
describe("a root component that refers to an external schema by another name", () => {
  it("is never turned into a reference to itself", async () => {
    const external = "./a.json#/components/schemas/User";
    const files = await generateFromDocuments({
      "openapi.json": spec(
        { User: { type: "string" }, User2: { $ref: external } },
        { "/a": returns("read", { $ref: external }) },
      ),
      "a.json": { components: { schemas: { User: { type: "integer" } } } },
    });
    await expectClientsToTypecheck([
      {
        files,
        consumer: 'import type { User2 } from "./schemas";\nexport const id: User2 = 1;\n',
      },
    ]);
  }, 30_000);
});

describe("index signatures TypeScript accepts as written", () => {
  const base = object({ x: string }, { required: ["x"] });
  const derived = object({ x: string, y: string }, { required: ["x"] });

  it.each<[string, Json, Json]>([
    ["a type with more properties", ref("Derived"), ref("Base")],
    ["an object in an empty object", ref("Base"), { type: "object" }],
    ["an allOf", { allOf: [ref("Base"), object({ z: string })] }, ref("Base")],
    ["both booleans", { type: "boolean", enum: [true, false] }, { type: "boolean" }],
    ["a missing optional property", ref("Base"), ref("Derived")],
    ["a nullable value", ref("Derived"), { ...base, nullable: true }],
    [
      "a discriminated union",
      object({ k: { type: "string", enum: ["a", "b"] } }, { required: ["k"] }),
      {
        anyOf: ["a", "b"].map((value) =>
          object({ k: { type: "string", enum: [value] } }, { required: ["k"] }),
        ),
      },
    ],
  ])(
    "reads the index of %s as the additionalProperties type",
    async (_label, property, other) => {
      const x = object({ a: property }, { required: ["a"], additionalProperties: other });
      const files = generateFiles(spec({ Base: base, Derived: derived, Other: other, X: x }));
      await expectClientsToTypecheck([
        {
          files,
          consumer:
            'import type { Other, X } from "./schemas";\nexport const read: Other = null! as X["zz"];\n',
        },
      ]);
    },
    30_000,
  );

  it("reads an optional member that a fitting property does not declare", async () => {
    const x = object(
      { a: object({ x: string }, { required: ["x"] }) },
      {
        required: ["a"],
        additionalProperties: object({ x: string, y: string }, { required: ["x"] }),
      },
    );
    const map = object(
      { a: object({ x: string }, { required: ["x"] }) },
      { required: ["a"], additionalProperties: { type: "object", additionalProperties: string } },
    );
    await expectClientsToTypecheck([
      {
        files: generateFiles(spec({ X: x, M: map })),
        consumer: [
          'import type { M, X } from "./schemas";',
          'export const y = (x: X) => x["k"]!.y;',
          'export const zz = (m: M) => m["k"]!["zz"];',
          "",
        ].join("\n"),
      },
    ]);
  }, 30_000);

  it("rejects an unknown property that the additionalProperties type lacks", async () => {
    const x = object(
      { a: object({ x: string, z: integer }, { required: ["x", "z"] }) },
      { required: ["a"], additionalProperties: object({ x: string }, { required: ["x"] }) },
    );
    await expectClientsToTypecheck([
      {
        files: generateFiles(spec({ X: x })),
        consumer: [
          'import type { X } from "./schemas";',
          "export const write = (x: X) => {",
          "  // @ts-expect-error excess property",
          '  x["k"] = { x: "", z: 1 };',
          "};",
          "",
        ].join("\n"),
      },
    ]);
  }, 30_000);

  it("reads a member of a recursive schema that a property does not declare", async () => {
    const menu = object(
      { submenu: ref("Menu"), more: object({ submenu: ref("Menu") }) },
      { additionalProperties: ref("Menu") },
    );
    const consumer =
      'import type { Menu } from "./schemas";\nexport const more = (m: Menu) => m["k"]!.more;\n';
    // Only with `exactOptionalPropertyTypes` does this compile without the property types.
    await expectClientsToTypecheck(
      [{ files: generateFiles(spec({ Menu: menu })), consumer }],
      [true],
    );
  }, 30_000);

  it("accepts literals and variables whose types are similar objects", async () => {
    const string = { type: "string" };
    const x = object(
      {
        f1: object({ s: string, p: { type: "array", items: string } }, { required: ["s"] }),
        f0: object({ p: string }),
      },
      { required: ["f1", "f0"], additionalProperties: object({ s: string }) },
    );
    await expectClientsToTypecheck([
      {
        files: generateFiles(spec({ X: x })),
        consumer: [
          'import type { X } from "./schemas";',
          'export const literal: X = { f1: { s: "", p: ["a"] }, f0: { p: "" }, zz: { s: "" } };',
          'const variable = { f1: { s: "", p: ["a"] }, f0: { p: "" }, zz: { s: "" } };',
          "export const assigned: X = variable;",
          "",
        ].join("\n"),
      },
    ]);
  }, 30_000);

  it("names a long property type that the index signature repeats", async () => {
    const string = { type: "string" };
    const long = (keys: string[]) =>
      object(Object.fromEntries(keys.map((key) => [key.repeat(40), string])), {
        required: keys.map((key) => key.repeat(40)),
      });
    const inline = object(
      { nested: long(["a", "b", "c"]) },
      { required: ["nested"], additionalProperties: string },
    );
    const files = generateFiles(
      spec(
        { X: inline },
        {
          "/x": {
            post: {
              operationId: "send",
              requestBody: jsonContent(inline),
              responses: { "200": jsonContent(inline) },
            },
          },
        },
      ),
    );
    const names = new Set<string>();
    for (const file of ["schemas.ts", "operations.ts", "api.ts"] as const) {
      const [name] = /Shared\$[0-9a-f]{16}/.exec(files[file])!;
      expect(files[file].split(`type ${name} = `)).toHaveLength(2);
      expect(files[file].split("a".repeat(40) + '": string')).toHaveLength(2);
      names.add(name!);
    }
    expect(names.size).toBe(1);
    const reordered = generateFiles(
      spec({
        X: {
          ...inline,
          properties: {
            nested: long(["c", "b", "a"]),
          },
        },
      }),
    );
    expect(reordered["schemas.ts"]).toContain([...names][0]);
    await expectClientsToTypecheck([{ files }]);
  }, 30_000);

  it("treats an empty additionalProperties schema as true", () => {
    const document = (additional: unknown) =>
      spec(
        { X: object({ a: string }, { required: ["a"], additionalProperties: additional }) },
        { "/x": returns("x", ref("X")) },
      );
    expect(generateFiles(document({}))).toEqual(generateFiles(document(true)));
  });

  it.each(["oneOf", "anyOf"])(
    "keeps a %s together inside an allOf",
    async (keyword) => {
      const one = (name: string) => object({ [name]: string }, { required: [name] });
      const files = generateFiles(
        spec({ X: { allOf: [{ [keyword]: [one("a"), one("b")] }, one("c")] } }),
      );
      await expectClientsToTypecheck([
        {
          files,
          consumer: `
            import type { X } from "./schemas";
            export const x: X = { a: "", c: "" };
            // @ts-expect-error c is required beside either choice
            export const y: X = { a: "" };
          `,
        },
      ]);
    },
    30_000,
  );
});

describe("references to a property of a schema", () => {
  const target = { $ref: "#/components/schemas/W/properties/Name" };
  const document = (schemas: Json) =>
    spec(
      {
        W: object({ Name: string }, { required: ["Name"] }),
        ...schemas,
        V: object({ n: target }),
      },
      { "/v": returns("v", ref("V")) },
    );

  it("uses an identical schema of the property's name", async () => {
    const files = generateFiles(document({ Name: string }));
    expect(files["schemas.ts"]).toContain('"n"?: Name;');
    await expectClientsToTypecheck([{ files }]);
  }, 30_000);

  it.each<[string, Json]>([
    ["no schema has the property's name", {}],
    ["the schema of that name differs", { Name: integer }],
  ])(
    "writes the property's schema when %s",
    async (_label, schemas) => {
      const files = generateFiles(document(schemas));
      await expectClientsToTypecheck([{ files }]);
      const valid = await responseChecker(files);
      expect(await valid("v", { n: "" })).toBe(true);
      expect(await valid("v", { n: 1 })).toBe(false);
    },
    30_000,
  );
});

describe("declaration names", () => {
  const body = jsonContent(object({ name: string }, { required: ["name"] }));
  const operation = (operationId: string, schema: Json) => ({
    post: {
      operationId,
      requestBody: jsonContent(schema),
      responses: { "200": jsonContent(schema), "404": jsonContent(schema) },
    },
  });

  it("keeps schema names and renames operation types that would repeat them", async () => {
    const files = generateFiles(
      spec(
        { CreateUserBody: object({ id: integer }), GetUserResponse200: string },
        {
          "/a": operation("createUser", ref("CreateUserBody")),
          "/b": { post: { operationId: "getUser", requestBody: body, responses: { "200": body } } },
          "/c": {
            post: { operationId: "get_user", requestBody: body, responses: { "200": body } },
          },
        },
      ),
    );
    await expectClientsToTypecheck([
      {
        files,
        consumer: `
          import { createApiClient, type CreateUserBody } from "./index";
          const schema: CreateUserBody = { id: 1 };
          const client = createApiClient();
          void client.createUser({ body: schema });
          void client.getUser({ body: { name: "a" } });
          void client.get_user({ body: { name: "a" } });
        `,
      },
    ]);
  }, 30_000);

  it.each(["Array", "Record", "Promise", "Response", "Error", "ClientOptions", "Schema", "String"])(
    "generates a client for a schema named %s",
    async (name) => {
      const files = generateFiles(
        spec(
          {
            [name]: object({ a: string }, { required: ["a"] }),
            List: { type: "array", items: ref(name) },
          },
          {
            "/a": {
              post: {
                operationId: "save",
                parameters: [
                  { in: "query", name: "q", schema: { type: "array", items: ref(name) } },
                ],
                requestBody: jsonContent({ type: "array", items: ref(name) }),
                responses: { "200": jsonContent(ref("List")) },
              },
            },
            "/b": returns("one", ref(name)),
          },
        ),
      );
      await expectClientsToTypecheck([
        {
          files,
          consumer: `
          import { createApiClient } from "./index";
          void createApiClient().save({ query: { q: [{ a: "" }] }, body: [{ a: "" }] });
          // @ts-expect-error the schema keeps its own shape
          void createApiClient().save({ query: { q: [{ a: 1 }] }, body: [{ a: "" }] });
        `,
        },
      ]);
      const valid = await responseChecker(files);
      expect(await valid("one", { a: "" })).toBe(true);
      expect(await valid("one", { a: 1 })).toBe(false);
    },
    30_000,
  );

  it.each([
    ["an alias of itself", { A: ref("A") }],
    ["two aliases of each other", { A: ref("B"), B: ref("A") }],
    ["a union that contains itself", { A: { anyOf: [ref("A"), string] } }],
  ])("names the schema that is %s", (_label, schemas) => {
    expect(() => generateFiles(spec(schemas))).toThrow(/itself.*#\/components\/schemas\/A/);
  });

  it.each(["#/components/schemas/Missing", "#/components/schemas/A/properties/missing"])(
    "names the place of the unusable reference %s",
    (target) => {
      expect(() =>
        generateFiles(spec({ A: object({ id: string }), B: object({ a: { $ref: target } }) })),
      ).toThrow("#/components/schemas/B/properties/a");
    },
  );
});
const external = (schemas: Json) => ({ components: { schemas } });
const from = (file: string, name: string) => ({ $ref: `./${file}#/components/schemas/${name}` });

describe("external references", () => {
  const user = object({ external: string }, { required: ["external"] });

  it.each(["components first", "paths first"])(
    "gives a root alias the external schema, with %s",
    async (order) => {
      const components = { schemas: { User: from("models.json", "User") } };
      const paths = {
        "/a": returns("a", from("models.json", "User")),
        "/b": returns("b", ref("User")),
      };
      const files = await generateFromDocuments({
        "openapi.json": {
          openapi: "3.1.0",
          ...(order === "components first" ? { components, paths } : { paths, components }),
        },
        "models.json": external({ User: user }),
      });
      await expectClientsToTypecheck([
        {
          files,
          consumer: `import type { User } from "./schemas"; export const a: User = { external: "" };`,
        },
      ]);
      const valid = await responseChecker(files);
      for (const id of ["a", "b"]) {
        expect(await valid(id, { external: "" })).toBe(true);
        expect(await valid(id, {})).toBe(false);
      }
    },
    30_000,
  );

  it("does not replace an external schema with a different root schema", async () => {
    const files = await generateFromDocuments({
      "openapi.json": spec(
        {
          User: object({ root: string }, { required: ["root"] }),
          User2: object({ second: string }, { required: ["second"] }),
          Wrapper: object({ user: from("models.json", "User") }, { required: ["user"] }),
        },
        { "/root": returns("root", ref("User")), "/ext": returns("ext", ref("Wrapper")) },
      ),
      "models.json": external({ User: user }),
    });
    await expectClientsToTypecheck([{ files }]);
    const valid = await responseChecker(files);
    expect(await valid("root", { root: "" })).toBe(true);
    expect(await valid("root", { external: "" })).toBe(false);
    expect(await valid("ext", { user: { external: "" } })).toBe(true);
    expect(await valid("ext", { user: { root: "" } })).toBe(false);
    expect(await valid("ext", { user: { second: "" } })).toBe(false);
  }, 30_000);

  it("compares what schemas refer to before treating them as the same", async () => {
    const holder = object({ address: ref("Address") }, { required: ["address"] });
    const files = await generateFromDocuments({
      "openapi.json": spec(
        { User: holder, Address: integer, W: object({ user: from("models.json", "User") }) },
        { "/w": returns("w", ref("W")) },
      ),
      "models.json": external({ User: holder, Address: string }),
    });
    await expectClientsToTypecheck([{ files }]);
    const valid = await responseChecker(files);
    expect(await valid("w", { user: { address: "" } })).toBe(true);
    expect(await valid("w", { user: { address: 1 } })).toBe(false);
  }, 30_000);

  it("uses the root schema for an identical external copy", async () => {
    const files = await generateFromDocuments({
      "openapi.json": spec({
        User: user,
        W: object({ user: from("models.json", "User") }),
      }),
      "models.json": external({ User: { ...user, description: "copy" } }),
    });
    expect(files["schemas.ts"]).not.toContain("User2");
    await expectClientsToTypecheck([{ files }]);
  }, 30_000);

  it.each(["the schema itself", "what it refers to"])(
    "uses an identical root schema when the document reaches %s first",
    async (first) => {
      const text = object({ s: string });
      const paths = [
        ["/address", returns("address", from("models.json", "Address"))],
        ["/item", returns("item", from("models.json", "Item"))],
      ];
      if (first === "the schema itself") paths.reverse();
      const files = await generateFromDocuments({
        "openapi.json": spec({ Item: object({ a: text }) }, Object.fromEntries(paths)),
        "models.json": external({ Item: object({ a: ref("Address") }), Address: text }),
      });
      expect(files["schemas.ts"]).not.toContain("Item2");
    },
  );

  it.each<[string, Json, Json]>([
    ["enum", { type: "string", enum: ["a", "b"] }, { type: "string", enum: ["b", "a"] }],
    ["anyOf", { anyOf: [string, integer] }, { anyOf: [integer, string] }],
  ])("treats a reordered %s as the same schema", async (_label, one, other) => {
    const files = await generateFromDocuments({
      "openapi.json": spec({ C: one, W: object({ c: from("models.json", "C") }) }),
      "models.json": external({ C: other }),
    });
    expect(files["schemas.ts"]).not.toContain("C2");
  });

  it("keeps same-named schemas of different files, chains, cycles and repeated paths apart", async () => {
    const files = await generateFromDocuments({
      "openapi.json": spec(
        {
          W: object({
            a: from("a.json", "Node"),
            again: from("sub/../a.json", "Node"),
            b: from("sub/b.json", "Node"),
            chain: from("a.json", "Chain"),
          }),
        },
        {
          "/w": returns("w", ref("W")),
          "/list": returns("list", {
            anyOf: [from("a.json", "Leaf"), from("sub/b.json", "Leaf")],
          }),
        },
      ),
      "a.json": external({
        Node: object({ a: string, next: from("sub/b.json", "Node") }),
        Chain: from("sub/b.json", "Chain"),
        Leaf: object({ x: string }, { required: ["x"] }),
      }),
      "sub/b.json": external({
        Node: object({ b: integer, next: from("../a.json", "Node") }),
        Chain: from("../c.json", "Chain"),
        Leaf: object({ y: string }, { required: ["y"] }),
      }),
      "c.json": external({ Chain: integer }),
    });
    await expectClientsToTypecheck([{ files }]);
    const valid = await responseChecker(files);
    expect(await valid("w", { a: { next: { next: { a: "" }, b: 1 } } })).toBe(true);
    expect(await valid("w", { a: { next: { b: "" } } })).toBe(false);
    expect(await valid("w", { again: { a: 1 } })).toBe(false);
    expect(await valid("w", { b: { b: 1, next: { a: "" } } })).toBe(true);
    expect(await valid("w", { b: { b: "" } })).toBe(false);
    expect(await valid("w", { chain: 1 })).toBe(true);
    expect(await valid("w", { chain: "" })).toBe(false);
    expect(await valid("list", { x: "" })).toBe(true);
    expect(await valid("list", { y: "" })).toBe(true);
    expect(await valid("list", {})).toBe(false);
  }, 30_000);

  it("keeps an external schema that only a root schema refers to", async () => {
    const files = await generateFromDocuments({
      "openapi.json": {
        openapi: "3.1.0",
        components: { schemas: { W: object({ u: from("models.json", "Other") }) } },
        paths: {},
      },
      "models.json": external({ Other: string }),
    });
    await expectClientsToTypecheck([{ files }]);
  }, 30_000);

  it("follows a reference from an external file back into the root document", async () => {
    const files = await generateFromDocuments({
      "openapi.json": spec(
        { Id: string, W: object({ item: from("models.json", "Item") }) },
        { "/w": returns("w", ref("W")) },
      ),
      "models.json": external({ Item: object({ id: from("openapi.json", "Id") }) }),
    });
    await expectClientsToTypecheck([{ files }]);
    const valid = await responseChecker(files);
    expect(await valid("w", { item: { id: "" } })).toBe(true);
    expect(await valid("w", { item: { id: 1 } })).toBe(false);
  }, 30_000);
});
