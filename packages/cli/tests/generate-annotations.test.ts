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
    let sent: string | null = null;
    const client = createApiClient({
      baseUrl: "https://example.test",
      fetch: async (input: RequestInfo, init?: RequestInit) => {
        sent = new Request(input, init).headers.get("content-type");
        return new Response("ab", { headers: { "content-type": "application/octet-stream" } });
      },
    });
    const result = await client.copy({ body: new ArrayBuffer(1) });
    expect(sent).toBe("application/octet-stream");
    expect(result.ok && result.data.byteLength).toBe(2);
  }, 30_000);
});

describe("application/octet-stream with a binary schema", () => {
  it("types a response as the ArrayBuffer that the client returns", async () => {
    const binary = {
      content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    };
    const files = generateFiles(
      spec({}, { "/file": { get: { operationId: "download", responses: { "200": binary } } } }),
    );

    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type { DownloadResponse200 } from "./operations";
export const size = (response: DownloadResponse200) => response.byteLength;`,
      },
    ]);
    const createApiClient = await loadClient(files);
    const client = createApiClient({
      baseUrl: "https://example.test",
      fetch: async () =>
        new Response("ab", { headers: { "content-type": "application/octet-stream" } }),
    });
    const result = await client.download();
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

describe("discriminator beside oneOf", () => {
  const animal = (flag: string, extra: Json = {}) =>
    object({ petType: string, [flag]: { type: "boolean" } }, { required: ["petType"], ...extra });
  const pets = (discriminator: Json, extra: Json = {}) =>
    spec(
      {
        Cat: animal("meows", extra),
        Dog: animal("barks", extra),
        Pet: { oneOf: [ref("Cat"), ref("Dog")], discriminator },
      },
      { "/pet": returns("pet", ref("Pet")) },
    );

  it.each([{}, { additionalProperties: false }])(
    "picks the member that the tag maps to (%o)",
    async (extra) => {
      const files = generateFiles(
        pets(
          {
            propertyName: "petType",
            mapping: { cat: "#/components/schemas/Cat", kitten: "Cat", dog: "Dog" },
          },
          extra,
        ),
      );

      await expectClientsToTypecheck([{ files }]);
      const accepts = await responseChecker(files);
      expect(await accepts("pet", { petType: "cat", meows: true })).toBe(true);
      expect(await accepts("pet", { petType: "kitten" })).toBe(true);
      expect(await accepts("pet", { petType: "dog", barks: true })).toBe(true);
      expect(await accepts("pet", { petType: "Cat" })).toBe(false);
      expect(await accepts("pet", { petType: "cow" })).toBe(false);
      expect(await accepts("pet", { meows: true })).toBe(false);
      expect(await accepts("pet", { petType: "cat", meows: "yes" })).toBe(false);
      expect(await accepts("pet", { petType: "cat", extra: 1 })).toBe(
        !("additionalProperties" in extra),
      );
    },
    30_000,
  );

  it("uses the schema name where the mapping does not name the member", async () => {
    const files = generateFiles(pets({ propertyName: "petType", mapping: { kitty: "Cat" } }));

    const accepts = await responseChecker(files);
    expect(await accepts("pet", { petType: "kitty" })).toBe(true);
    expect(await accepts("pet", { petType: "Dog" })).toBe(true);
    expect(await accepts("pet", { petType: "Cat" })).toBe(false);
  }, 30_000);

  it("refuses a mapping to something that is not a member", () => {
    const document = pets({ propertyName: "petType", mapping: { cow: "Cow" } });

    expect(() => generateFiles(document)).toThrow(
      "#/components/schemas/Pet/discriminator/mapping/cow",
    );
  });
});

describe("generated validators", () => {
  it("passes options without spreading an object literal", () => {
    const files = generateFiles(
      spec(
        { A: object({ a: string }, { additionalProperties: false, maxProperties: 1 }) },
        { "/a": returns("a", ref("A")) },
      ),
    );

    expect(files["api.ts"]).not.toContain("...{");
  });
});

describe("schema names that mix scripts", () => {
  it("keeps apart names that share their Latin letters", async () => {
    const files = generateFiles(
      spec({ 用户ID: string, 订单ID: string, Café: string, Latency_µs: string }),
    );

    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type { 用户ID, 订单ID, Caf, LatencyS } from "./schemas";
export const names: [用户ID, 订单ID, Caf, LatencyS] = ["a", "b", "c", "d"];`,
      },
    ]);
  }, 30_000);
});
