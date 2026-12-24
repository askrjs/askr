import { schema } from "@askrjs/schema";
import { describe, expect, it } from "vite-plus/test";
import { defineServerActions, handleAction } from "../src/askr/actions";
import { createApi } from "../src/openapi/index";
import { createServerApp } from "../src/index";
import type { Schema } from "../src/openapi/types";

type Api = ReturnType<typeof createApi>;

function operation(declare: (api: Api) => Schema) {
  const api = createApi({ info: { title: "forms", version: "1" } });
  api.post("/items", {
    input: {
      body: {
        schema: declare(api),
        mediaTypes: [
          "application/json",
          "application/x-www-form-urlencoded",
          "multipart/form-data",
        ],
      },
    },
    handler: async (context, input) => {
      const body = input.body as Record<string, unknown>;
      const described: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(body)) {
        const describe = async (item: unknown) =>
          item instanceof File ? { file: item.name, text: await item.text() } : item;
        described[name] = Array.isArray(value)
          ? await Promise.all(value.map(describe))
          : await describe(value);
      }
      return context.ok(described);
    },
  });
  const app = createServerApp(api.createRouter());
  return async (body: BodyInit, headers?: HeadersInit) => {
    const response = await app.fetch(
      new Request("http://app.test/items", { method: "POST", body, headers }),
    );
    return { status: response.status, body: await response.json() };
  };
}

const fields = () =>
  schema.object({
    count: schema.integer(),
    ratio: schema.number(),
    on: schema.boolean(),
    name: schema.string(),
    sizes: schema.array(schema.integer()),
  });

const text: [string, string][] = [
  ["count", "-5"],
  ["ratio", "1.5e2"],
  ["on", "false"],
  ["name", "7"],
  ["sizes", "3"],
];
const typed = { count: -5, ratio: 150, on: false, name: "7", sizes: [3] };

const multipart = (entries: readonly (readonly [string, string | Blob])[]) => {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
};

describe.each([
  ["url-encoded", (entries: [string, string][]) => new URLSearchParams(entries)],
  ["multipart", multipart],
] as const)("declared %s body types", (_label, encode) => {
  it("should convert fields to the declared types", async () => {
    expect(await operation(fields)(encode(text))).toEqual({ status: 200, body: typed });
    const two = await operation(fields)(encode([...text, ["sizes", "4"]]));
    expect(two.body.sizes).toEqual([3, 4]);
  });

  it("should convert the fields of a named component", async () => {
    const send = operation((api) => api.schema("Fields", fields()));
    expect(await send(encode(text))).toEqual({ status: 200, body: typed });
  });

  it("should convert more items than a parse reports issues for", async () => {
    const many = Array.from({ length: 300 }, (_, index): [string, string] => ["sizes", `${index}`]);
    const response = await operation(fields)(encode([...text.slice(0, 4), ...many]));
    expect(response.status).toBe(200);
    expect(response.body.sizes).toHaveLength(300);
  });

  it.each([
    ["count", "05"],
    ["ratio", ""],
    ["on", "on"],
  ])("should answer 422 for %s=%j", async (name, value) => {
    const response = await operation(fields)(
      encode(text.map(([key, current]) => [key, key === name ? value : current])),
    );
    expect(response.status).toBe(422);
    expect(response.body.issues).toEqual([expect.objectContaining({ path: ["body", name] })]);
  });

  it("should not take a repeated field for a scalar", async () => {
    const response = await operation(fields)(encode([...text, ["count", "1"]]));
    expect(response.status).toBe(422);
  });
});

it("should leave uploaded files untouched and list a single one where an array is declared", async () => {
  const file = schema.raw<File>({ type: "string", format: "binary" }, (value) =>
    value instanceof File
      ? { success: true, data: value }
      : { success: false, issues: [{ path: [], code: "type", message: "File." }] },
  );
  const send = operation(() =>
    schema.object({ one: file, many: schema.array(file), count: schema.integer() }),
  );
  const form = multipart([["count", "2"]]);
  form.append("one", new File(["12"], "a.txt"));
  form.append("many", new File(["true"], "b.txt"));
  expect(await send(form)).toEqual({
    status: 200,
    body: {
      one: { file: "a.txt", text: "12" },
      many: [{ file: "b.txt", text: "true" }],
      count: 2,
    },
  });
});

it("should not convert a JSON body", async () => {
  const response = await operation(fields)(JSON.stringify({ ...typed, count: "-5" }), {
    "content-type": "application/json",
  });
  expect(response.status).toBe(422);
  expect(response.body.issues).toEqual([expect.objectContaining({ path: ["body", "count"] })]);
});

it("should convert the fields of a form posted to an action", async () => {
  const descriptor = Object.freeze({
    id: "order",
    input: schema.object({ count: schema.integer(), gift: schema.boolean() }),
    invalidates: Object.freeze([]),
  });
  const actions = defineServerActions(
    { dependencies: {}, csrf: false },
    handleAction(descriptor, (_context, input) => ({ result: input })),
  );
  const submit = async (body: BodyInit, type: string) => {
    const app = createServerApp({
      fallback: async (context) => {
        const execution = await actions.execute(context, { authorized: [descriptor] });
        if (execution?.kind === "response") return execution.response;
        return context.ok(execution?.kind === "success" ? execution.result : null);
      },
    });
    const response = await app.fetch(
      new Request("http://app.test/", {
        method: "POST",
        headers: {
          accept: "application/vnd.askr.action+json;v=1",
          "content-type": type,
          "x-askr-action": "order",
        },
        body,
      }),
    );
    return { status: response.status, body: await response.json() };
  };

  expect(await submit("count=2&gift=true", "application/x-www-form-urlencoded")).toMatchObject({
    status: 200,
    body: { result: { count: 2, gift: true } },
  });
  expect((await submit('{"count":"2","gift":true}', "application/json")).status).toBe(422);
});

it("should convert a form posted to an action whose input is a named component", async () => {
  const api = createApi({ info: { title: "forms", version: "1" } });
  const Count = api.schema("Count", schema.integer());
  const descriptor = Object.freeze({
    id: "order",
    input: api.schema("Order", schema.object({ count: Count, gift: schema.boolean() })),
    invalidates: Object.freeze([]),
  });
  const actions = defineServerActions(
    { dependencies: {}, csrf: false },
    handleAction(descriptor, (_context, input) => ({ result: input })),
  );
  const app = createServerApp({
    fallback: async (context) => {
      const execution = await actions.execute(context, { authorized: [descriptor] });
      return execution?.kind === "response" ? execution.response : context.ok(execution);
    },
  });
  const response = await app.fetch(
    new Request("http://app.test/", {
      method: "POST",
      headers: {
        accept: "application/vnd.askr.action+json;v=1",
        "content-type": "application/x-www-form-urlencoded",
        "x-askr-action": "order",
      },
      body: "count=2&gift=true",
    }),
  );

  expect(await response.json()).toMatchObject({ result: { count: 2, gift: true } });
});
