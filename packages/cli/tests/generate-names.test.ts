import { describe, expect, it } from "vite-plus/test";
import { generateFiles } from "../src/generate/generator";
import {
  expectClientsToTypecheck,
  jsonContent,
  ref,
  responseChecker,
  returns,
  spec,
  type Json,
} from "./helpers/generated-client";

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

  it("accepts a property with more keys than other properties may have", async () => {
    const files = generateFiles(
      spec({
        Wide: object(
          { a: object({ x: string, y: string }, { required: ["x"] }) },
          { required: ["a"], additionalProperties: object({ x: string }, { required: ["x"] }) },
        ),
      }),
    );
    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type { Wide } from "./schemas"; export const w: Wide = { a: { x: "", y: "" } };`,
      },
    ]);
  }, 30_000);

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

  it.each(["#/components/schemas/Missing", "#/components/schemas/A/properties/id"])(
    "names the place of the unusable reference %s",
    (target) => {
      expect(() =>
        generateFiles(spec({ A: object({ id: string }), B: object({ a: { $ref: target } }) })),
      ).toThrow("#/components/schemas/B/properties/a");
    },
  );
});
