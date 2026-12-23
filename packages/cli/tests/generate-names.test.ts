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
