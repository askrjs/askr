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
  type Json,
} from "./helpers/openapi-client";

const object = (properties: Json, extra: Json = {}) => ({ type: "object", properties, ...extra });
const string = { type: "string" };

describe("OpenAPI annotations", () => {
  it("accepts discriminator and externalDocs, which do not change what is valid", async () => {
    const externalDocs = { url: "https://example.test/docs" };
    const files = generateFiles(
      spec(
        {
          Cat: object({ kind: { const: "cat" } }, { required: ["kind"], externalDocs }),
          Dog: object({ kind: { const: "dog" } }, { required: ["kind"] }),
          Pet: {
            oneOf: [ref("Cat"), ref("Dog")],
            discriminator: { propertyName: "kind" },
            externalDocs,
          },
        },
        { "/pet": returns("pet", ref("Pet")) },
      ),
    );

    await expectClientsToTypecheck([{ files }]);
    const accepts = await responseChecker(files);
    expect(await accepts("pet", { kind: "cat" })).toBe(true);
    expect(await accepts("pet", { kind: "cow" })).toBe(false);
  }, 30_000);
});

describe("type object beside allOf", () => {
  it("accepts what the members accept and is still an object", async () => {
    const files = generateFiles(
      spec(
        {
          Named: object({ name: string }, { required: ["name"] }),
          Maybe: { anyOf: [ref("Named"), { type: "null" }] },
          User: {
            type: "object",
            allOf: [ref("Named"), object({ id: string }, { additionalProperties: true })],
          },
          Present: { type: "object", allOf: [ref("Maybe")] },
          Closed: {
            type: "object",
            allOf: [object({ id: string }, { additionalProperties: false })],
          },
        },
        {
          "/user": returns("user", ref("User")),
          "/present": returns("present", ref("Present")),
          "/closed": returns("closed", ref("Closed")),
        },
      ),
    );

    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type { Present } from "./schemas";
// @ts-expect-error not an object
export const present: Present = null;`,
      },
    ]);
    const accepts = await responseChecker(files);
    expect(await accepts("user", { name: "Ada", id: "1" })).toBe(true);
    expect(await accepts("user", { id: "1" })).toBe(false);
    expect(await accepts("present", { name: "Ada" })).toBe(true);
    expect(await accepts("present", null)).toBe(false);
    expect(await accepts("closed", { id: "1" })).toBe(true);
    expect(await accepts("closed", { id: "1", extra: 1 })).toBe(false);
  }, 30_000);
});

describe("application/octet-stream without a schema", () => {
  it("types the content as an ArrayBuffer", async () => {
    const binary = { content: { "application/octet-stream": {} } };
    const files = generateFiles(
      spec(
        { ArrayBuffer: string },
        {
          "/file": {
            post: {
              operationId: "copy",
              requestBody: { required: true, ...binary },
              responses: { "200": binary, "400": jsonContent(ref("ArrayBuffer")) },
            },
          },
        },
      ),
    );

    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type { CopyBody, CopyResponse200 } from "./operations";
export const body: CopyBody = new globalThis.ArrayBuffer(1);
export const response: CopyResponse200 = body;`,
      },
    ]);
    const createApiClient = await loadClient(files);
    const client = createApiClient({
      baseUrl: "https://example.test",
      fetch: async () =>
        new Response("ab", { headers: { "content-type": "application/octet-stream" } }),
    });
    const result = await client.copy({ body: new ArrayBuffer(1) });
    expect(result.ok && result.data.byteLength).toBe(2);
  }, 30_000);
});

describe("schema names without Latin letters", () => {
  it("keeps names apart and uses them for the types", async () => {
    const files = generateFiles(
      spec(
        {
          Пользователь: object({ name: string }, { required: ["name"] }),
          Заказ: object({ owner: ref("Пользователь") }),
          用户2: string,
          商品2: string,
        },
        { "/order": returns("order", ref("Заказ")) },
      ),
    );

    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type { Заказ, Пользователь, 用户2, 商品2 } from "./schemas";
export const order: Заказ = { owner: { name: "a" } satisfies Пользователь };
export const names: [用户2, 商品2] = ["a", "b"];`,
      },
    ]);
    const accepts = await responseChecker(files);
    expect(await accepts("order", { owner: { name: "Ada" } })).toBe(true);
    expect(await accepts("order", { owner: {} })).toBe(false);
  }, 30_000);
});
