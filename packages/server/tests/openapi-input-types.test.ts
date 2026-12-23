import { schema } from "@askrjs/schema";
import { describe, expect, it } from "vite-plus/test";
import { createApi } from "../src/openapi/index";
import type { ApiInput, ObjectSchema } from "../src/openapi/types";
import { createServerApp } from "../src/index";

type Declare = (api: ReturnType<typeof createApi>) => ApiInput;

/** Builds `GET /items/{id}` with the declared input and returns what its handler received. */
function operation(declare: Declare) {
  const api = createApi({ info: { title: "inputs", version: "1" } });
  api.get("/items/{id}", {
    input: declare(api),
    handler: (context, input) => context.ok(input),
  });
  const app = createServerApp(api.createRouter());
  return async (url: string, headers?: HeadersInit) => {
    const response = await app.fetch(new Request(`http://app.test${url}`, { headers }));
    return { status: response.status, body: await response.json() };
  };
}

const query = (value: Parameters<typeof schema.object>[0]) =>
  operation(() => ({
    params: schema.object({ id: schema.string() }),
    query: schema.object(value) as ObjectSchema,
  }));

describe("declared transport input types", () => {
  it("should accept integer, number and boolean params, query and headers", async () => {
    const send = operation(() => ({
      params: schema.object({ id: schema.integer() }),
      query: schema.object({ ratio: schema.number(), on: schema.boolean() }),
      headers: schema.object({ "x-page": schema.integer(), "x-dry": schema.boolean() }),
    }));
    const response = await send("/items/-5?ratio=-1.5e2&on=false", {
      "x-page": "3",
      "x-dry": "true",
      "x-unrelated": "ignored",
    });
    expect(response).toEqual({
      status: 200,
      body: {
        params: { id: -5 },
        query: { ratio: -150, on: false },
        headers: { "x-page": 3, "x-dry": true },
      },
    });
  });

  it.each([
    "",
    "%205",
    "5%20",
    "+5",
    "05",
    "0x10",
    "1e3",
    "5.0",
    "Infinity",
    "NaN",
    "null",
    "9007199254740992",
  ])("should reject %j for an integer", async (value) => {
    const response = await query({ n: schema.integer() })(`/items/1?n=${value}`);
    expect(response.status).toBe(422);
    expect(response.body.issues).toEqual([expect.objectContaining({ path: ["query", "n"] })]);
  });

  it.each(["", ".5", "5.", "0x10", "1e999", "Infinity", "NaN"])(
    "should reject %j for a number",
    async (value) => {
      expect((await query({ n: schema.number() })(`/items/1?n=${value}`)).status).toBe(422);
    },
  );

  it.each(["TRUE", "False", "1", "0", "on", "yes", ""])(
    "should reject %j for a boolean",
    async (value) => {
      expect((await query({ b: schema.boolean() })(`/items/1?b=${value}`)).status).toBe(422);
    },
  );

  it("should reject a repeated scalar parameter", async () => {
    expect((await query({ n: schema.integer() })("/items/1?n=1&n=2")).status).toBe(422);
  });

  it("should leave string inputs unchanged", async () => {
    const send = operation(() => ({
      params: schema.object({ id: schema.string() }),
      query: schema.object({ a: schema.string(), b: schema.nullable(schema.string()) }),
      headers: schema.object({ "x-list": schema.string() }),
    }));
    const response = await send("/items/%2535?a=007&b=null", { "x-list": "1, 2" });
    expect(response.body).toEqual({
      params: { id: "%35" },
      query: { a: "007", b: "null" },
      headers: { "x-list": "1, 2" },
    });
  });

  it("should wrap a single value and convert every item of an array", async () => {
    const send = query({
      tag: schema.optional(schema.array(schema.string())),
      id: schema.optional(schema.array(schema.integer())),
    });
    expect((await send("/items/1?tag=a")).body.query).toEqual({ tag: ["a"] });
    expect((await send("/items/1?tag=a,b")).body.query).toEqual({ tag: ["a,b"] });
    expect((await send("/items/1?id=1&id=2")).body.query).toEqual({ id: [1, 2] });
    expect((await send("/items/1?id=1&id=x")).status).toBe(422);
    expect((await send("/items/1?id=1,2")).status).toBe(422);
  });

  it("should split array headers and path params on commas", async () => {
    const send = operation(() => ({
      params: schema.object({ id: schema.array(schema.integer()) }),
      headers: schema.object({ "x-ids": schema.array(schema.integer()) }),
    }));
    const response = await send("/items/1,2", { "x-ids": "3, 4" });
    expect(response.body).toEqual({ params: { id: [1, 2] }, headers: { "x-ids": [3, 4] } });
  });

  it("should convert through optional, nullable, enum, literal, union and default", async () => {
    const send = query({
      optional: schema.optional(schema.integer()),
      nullable: schema.optional(schema.nullable(schema.integer({ default: 1 }))),
      choice: schema.optional(schema.enum([1, 2, "all"])),
      literal: schema.optional(schema.literal(true)),
      either: schema.optional(schema.anyOf(schema.integer(), schema.boolean())),
      one: schema.optional(schema.oneOf(schema.integer(), schema.literal("all"))),
      text: schema.optional(schema.anyOf(schema.integer(), schema.string())),
      list: schema.optional(schema.nullable(schema.array(schema.boolean()))),
    });
    const response = await send(
      "/items/1?optional=1&nullable=2&choice=2&literal=true&either=false&one=7&text=8&list=true",
    );
    expect(response.body.query).toEqual({
      optional: 1,
      nullable: 2,
      choice: 2,
      literal: true,
      either: false,
      one: 7,
      text: "8",
      list: [true],
    });
    expect((await send("/items/1?choice=all&one=all")).body.query).toEqual({
      choice: "all",
      one: "all",
    });
    expect((await send("/items/1?choice=3")).status).toBe(422);
    expect((await send("/items/1")).body.query).toEqual({});
  });

  it("should convert inputs declared through named schema components", async () => {
    const send = operation((api) => ({
      params: schema.object({ id: api.schema("ItemId", schema.integer()) }),
      query: schema.object({ ids: schema.array(api.schema("Flag", schema.boolean())) }),
    }));
    const response = await send("/items/9?ids=true");
    expect(response.body).toEqual({ params: { id: 9 }, query: { ids: [true] } });
  });

  it("should not coerce JSON body values", async () => {
    const api = createApi({ info: { title: "inputs", version: "1" } });
    api.post("/", {
      input: {
        body: {
          schema: schema.object({ n: schema.integer() }),
          mediaTypes: ["application/json"],
        },
      },
      handler: (context) => context.ok(),
    });
    const response = await createServerApp(api.createRouter()).fetch(
      new Request("http://app.test/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"n":"5"}',
      }),
    );
    expect(response.status).toBe(422);
  });
});
