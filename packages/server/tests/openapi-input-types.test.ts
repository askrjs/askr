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

  describe("schemas that parse text themselves", () => {
    const ok = <T>(data: T) => ({ success: true as const, data });
    const fail = (message: string) => ({
      success: false as const,
      issues: [{ path: [], code: "custom", message }],
    });
    const silent = () => ({ success: false as const, issues: [] });
    /** Declares a numeric type but parses the transport text, as was required before. */
    const parsed = (minimum = 0) =>
      schema.raw<string>({ type: "integer" }, (value) => {
        if (typeof value !== "string") return silent();
        return Number(value.trim()) >= minimum ? ok(`parsed ${value}`) : fail("Too small.");
      });

    it("should keep the value the schema already accepted", async () => {
      const send = query({
        n: parsed(),
        plain: schema.integer(),
        either: schema.anyOf(
          schema.integer(),
          schema.raw({}, (value) => ok(`text ${value}`)),
        ),
        list: schema.array(parsed()),
      });
      const response = await send("/items/1?n=5&plain=6&either=7&list=8&list=9");
      expect(response.body.query).toEqual({
        n: "parsed 5",
        plain: 6,
        either: "text 7",
        list: ["parsed 8", "parsed 9"],
      });
    });

    it("should wrap a single value before converting it for a parsing item schema", async () => {
      const response = await query({ list: schema.array(parsed()) })("/items/1?list=8");
      expect(response.body.query).toEqual({ list: ["parsed 8"] });
    });

    it("should keep transforms, defaults and headers of a schema that accepts the request", async () => {
      const send = operation(() => ({
        params: schema.object({ id: parsed() }),
        headers: schema.raw<Record<string, unknown>>(
          { type: "object", properties: { "x-n": { type: "integer" } } },
          (value) => ok({ mode: "default", ...(value as object) }),
        ) as unknown as ObjectSchema,
      }));
      const response = await send("/items/3", { "x-n": "4", "x-other": "kept" });
      expect(response.body).toEqual({
        params: { id: "parsed 3" },
        headers: { mode: "default", "x-n": "4", "x-other": "kept" },
      });
    });

    it("should report the converted value's errors when neither spelling is accepted", async () => {
      const response = await query({ n: schema.integer({ minimum: 10 }) })("/items/1?n=5");
      expect(response.status).toBe(422);
      expect(response.body.issues).toEqual([
        expect.objectContaining({ path: ["query", "n"], code: "too_small" }),
      ]);
    });

    it("should answer 422, not 500, when a parser cannot take the converted value", async () => {
      expect((await query({ n: parsed(10) })("/items/1?n=5")).status).toBe(422);
      const throwing = schema.raw({ type: "integer" }, (value) => fail((value as string).trim()));
      expect((await query({ n: throwing })("/items/1?n=5")).status).toBe(422);
    });

    it.each([
      ["a property", () => query({ n: schema.raw({ type: "integer" }, silent) })],
      ["an array item", () => query({ n: schema.array(schema.raw({ type: "integer" }, silent)) })],
      [
        "a whole source",
        () =>
          operation(() => ({
            params: schema.object({ id: schema.string() }),
            query: schema.raw(
              { type: "object", properties: {} },
              silent,
            ) as unknown as ObjectSchema,
          })),
      ],
    ])("should reject %s that fails without issues", async (_name, declare) => {
      const response = await declare()("/items/1?n=5");
      expect(response.status).toBe(422);
      expect(response.body.issues.length).toBeGreaterThan(0);
    });
  });

  it("should convert values covered by additionalProperties", async () => {
    const send = operation(() => ({
      params: schema.object({ id: schema.string() }),
      query: schema.object({}, { additionalProperties: schema.integer() }),
    }));
    expect((await send("/items/1?n=5&m=6")).body.query).toEqual({ n: 5, m: 6 });
    expect((await send("/items/1?n=x")).status).toBe(422);
  });

  describe("cost of rejecting a request", () => {
    it.each(["query", "headers"] as const)(
      "should read each issue a bounded number of times for %s",
      async (source) => {
        const count = 3_000;
        let reads = 0;
        /** Rejects every key, and counts how often the issues are read. */
        const rejectAll = schema.raw({ type: "object", properties: {} }, (value) => ({
          success: false,
          issues: Object.keys(value as object).map((key) => ({
            get path() {
              reads += 1;
              return [key];
            },
            code: "unrecognized_key",
            message: "Unknown key.",
          })),
        })) as unknown as ObjectSchema;
        const send = operation(() => ({
          params: schema.object({ id: schema.string() }),
          [source]: rejectAll,
        }));
        const names = Array.from({ length: count }, (_, index) => `k${index}`);
        const response =
          source === "query"
            ? await send(`/items/1?${names.join("&")}`)
            : await send("/items/1", Object.fromEntries(names.map((name) => [name, "1"])));
        expect(response.status).toBe(422);
        expect(reads).toBeLessThan(count * 10);
      },
    );

    /** A parser that stops at the first item that is not a number. */
    const firstBad = (calls: { count: number }, textAt: readonly number[] = []) =>
      schema.raw<unknown[]>({ type: "array", items: { type: "integer" } }, (value) => {
        calls.count += 1;
        if (!Array.isArray(value))
          return { success: false, issues: [{ path: [], code: "type", message: "Array." }] };
        const index = value.findIndex(
          (item, at) => typeof item !== (textAt.includes(at) ? "string" : "number"),
        );
        return index < 0
          ? { success: true, data: value }
          : { success: false, issues: [{ path: [index], code: "type", message: "Item." }] };
      });

    it("should not run a first-error array parser once per item", async () => {
      const calls = { count: 0 };
      const send = query({ n: firstBad(calls) });
      const sent = Array.from({ length: 3_000 }, (_, index) => `n=${index}`).join("&");
      const response = await send(`/items/1?${sent}`);
      expect(response.body.query.n).toHaveLength(3_000);
      expect(response.body.query.n[2_999]).toBe(2_999);
      expect(calls.count).toBeLessThanOrEqual(4);
    });

    it("should keep text that a first-error array parser has already passed", async () => {
      const response = await query({ n: firstBad({ count: 0 }, [1]) })("/items/1?n=5&n=6&n=7&n=8");
      expect(response.body.query).toEqual({ n: [5, "6", 7, 8] });
    });

    it("should not run a first-error object parser once per property", async () => {
      let calls = 0;
      const names = Array.from({ length: 20 }, (_, index) => `p${index}`);
      const parser = schema.raw(
        {
          type: "object",
          properties: Object.fromEntries(names.map((name) => [name, { type: "integer" }])),
        },
        (value) => {
          calls += 1;
          const bad = names.find(
            (name) => typeof (value as Record<string, unknown>)[name] !== "number",
          );
          return bad === undefined
            ? { success: true, data: value }
            : { success: false, issues: [{ path: [bad], code: "type", message: "Number." }] };
        },
      ) as unknown as ObjectSchema;
      const send = operation(() => ({
        params: schema.object({ id: schema.string() }),
        query: parser,
      }));
      const response = await send(`/items/1?${names.map((name) => `${name}=1`).join("&")}`);
      expect(response.status).toBe(200);
      expect(calls).toBeLessThanOrEqual(4);
    });

    it("should give up on a parser that keeps finding something new", async () => {
      let calls = 0;
      const parser = schema.raw({ type: "object", properties: {} }, () => ({
        success: false,
        issues: [{ path: ["a", (calls += 1)], code: "never", message: "Never." }],
      })) as unknown as ObjectSchema;
      const send = operation(() => ({
        params: schema.object({ id: schema.string() }),
        query: parser,
      }));
      expect((await send("/items/1?a=1&a=2")).status).toBe(422);
      expect(calls).toBeLessThanOrEqual(6);
    });
  });
});
