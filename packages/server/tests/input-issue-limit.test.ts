import { describe, expect, it, vi } from "vite-plus/test";
import { schema, type Schema } from "@askrjs/schema";
import { createRouteRegistry, route } from "@askrjs/askr/router";
import { defineServerActions, handleAction } from "../src/askr/actions";
import { createAskrPageHandler } from "../src/askr/page-handler";
import { createMcpServer } from "../src/mcp/server";
import { createApi } from "../src/openapi";
import { createServerApp } from "./test-app";

async function post(bodySchema: Schema, body: unknown): Promise<Response> {
  const api = createApi({ info: { title: "Inputs", version: "1" } });
  api.post("/items", {
    input: { body: { schema: bodySchema, mediaTypes: ["application/json"] } },
    handler: (context) => context.noContent(),
  });
  return createServerApp(api.createRouter()).fetch(
    new Request("https://example.test/items", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

const items = Array.from({ length: 200_000 }, () => "x");

describe("operation input issues", () => {
  it.each([
    ["top-level", schema.array(schema.number()), items],
    ["nested", schema.object({ items: schema.array(schema.number()) }), { items }],
  ] as const)("should answer many %s issues with a limited list", async (_name, value, body) => {
    const response = await post(value, body);
    const text = await response.text();

    expect(response.status).toBe(422);
    expect((JSON.parse(text) as { issues: unknown[] }).issues).toHaveLength(100);
    expect(text.length).toBeLessThan(20_000);
  });
});

const many = schema.object({ items: schema.array(schema.number()) });
const invalid = { items };

async function callMcp(method: string, args: unknown): Promise<{ error: unknown }> {
  const server = createMcpServer({ name: "test", version: "1" })
    .tool("input", { input: many }, () => ({ content: [] }))
    .tool("output", { input: schema.object({}), output: many }, () => ({
      content: [],
      structuredContent: invalid,
    }))
    .prompt("input", { arguments: many }, () => ({ messages: [] }));
  return (await server.handle(
    {
      jsonrpc: "2.0",
      id: 1,
      method,
      params: { name: args === undefined ? "output" : "input", arguments: args ?? {} },
    },
    {
      dependencies: undefined,
      auth: { authenticated: false, principal: null, session: null, tenant: null },
      transport: "stdio",
    },
  )) as { error: unknown };
}

describe("issues sent to clients", () => {
  it.each([
    ["MCP tool arguments", "tools/call", invalid],
    ["MCP tool output", "tools/call", undefined],
    ["MCP prompt arguments", "prompts/get", invalid],
  ] as const)("should be limited for %s", async (_name, method, args) => {
    const { error } = await callMcp(method, args);

    expect((error as { data: { issues: unknown[] } }).data.issues).toHaveLength(100);
  });

  it("should be limited for page actions", async () => {
    const descriptor = Object.freeze({ id: "save", input: many, invalidates: Object.freeze([]) });
    const actions = defineServerActions(
      { dependencies: {}, csrf: false },
      handleAction(descriptor, () => ({ result: true })),
    );
    const registry = createRouteRegistry(() =>
      route("/items", () => "items", { actions: [descriptor] }),
    );
    const response = await createServerApp({
      fallback: createAskrPageHandler({ registry, actions }),
    }).fetch(
      new Request("https://example.test/items", {
        method: "POST",
        headers: {
          accept: "application/vnd.askr.action+json;v=1",
          "content-type": "application/json",
          "x-askr-action": descriptor.id,
        },
        body: JSON.stringify(invalid),
      }),
    );
    const body = (await response.json()) as {
      issues: unknown[];
      fieldErrors: Record<string, unknown[]>;
    };

    expect(response.status).toBe(422);
    expect(body.issues).toHaveLength(100);
    expect(Object.values(body.fieldErrors).flat()).toHaveLength(100);
  });

  it("should be limited for response validation", async () => {
    const api = createApi({ info: { title: "Responses", version: "1" }, validateResponses: true });
    api.get("/items", { handler: (context) => context.ok(invalid) }).ok(many);
    const response = await createServerApp(api.createRouter()).fetch(
      new Request("https://example.test/items"),
    );

    expect(response.status).toBe(500);
    expect(((await response.json()) as { issues: unknown[] }).issues).toHaveLength(100);
  });
});

/** An array schema that records how many items it parsed. */
function countedItems() {
  const parse = vi.fn((value: unknown) => schema.number().safeParse(value));
  return {
    parse,
    many: schema.object({ items: schema.array(schema.raw<number>({ type: "number" }, parse)) }),
  };
}

describe("parsing request input", () => {
  it("should stop parsing a body once it has enough issues", async () => {
    const { many: value, parse } = countedItems();
    const response = await post(value, invalid);

    expect(response.status).toBe(422);
    expect(parse).toHaveBeenCalledTimes(100);
  });

  it("should stop parsing a named component body once it has enough issues", async () => {
    const { many: value, parse } = countedItems();
    const api = createApi({ info: { title: "Inputs", version: "1" } });
    api.post("/items", {
      input: { body: { schema: api.schema("Many", value), mediaTypes: ["application/json"] } },
      handler: (context) => context.noContent(),
    });
    const response = await createServerApp(api.createRouter()).fetch(
      new Request("https://example.test/items", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(invalid),
      }),
    );

    expect(response.status).toBe(422);
    expect(parse).toHaveBeenCalledTimes(100);
  });

  it("should stop parsing MCP tool arguments once it has enough issues", async () => {
    const { many: value, parse } = countedItems();
    const server = createMcpServer({ name: "test", version: "1" }).tool(
      "input",
      { input: value },
      () => ({ content: [] }),
    );
    await server.handle(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "input", arguments: invalid },
      },
      {
        dependencies: undefined,
        auth: { authenticated: false, principal: null, session: null, tenant: null },
        transport: "stdio",
      },
    );

    expect(parse).toHaveBeenCalledTimes(100);
  });

  it("should shorten long keys repeated in issue paths", async () => {
    const key = "k".repeat(100_000);
    const response = await post(schema.record(schema.array(schema.number())), { [key]: items });
    const text = await response.text();

    expect(response.status).toBe(422);
    expect(text.length).toBeLessThan(50_000);
    expect((JSON.parse(text) as { issues: { path: unknown[] }[] }).issues[0]!.path).toEqual([
      "body",
      `${"k".repeat(256)}...`,
      0,
    ]);
  });

  it("should report a later action field after one with many issues", async () => {
    const descriptor = Object.freeze({
      id: "save",
      input: schema.object({ items: schema.array(schema.number()), name: schema.string() }),
      invalidates: Object.freeze([]),
    });
    const actions = defineServerActions(
      { dependencies: {}, csrf: false },
      handleAction(descriptor, () => ({ result: true })),
    );
    const registry = createRouteRegistry(() =>
      route("/items", () => "items", { actions: [descriptor] }),
    );
    const response = await createServerApp({
      fallback: createAskrPageHandler({ registry, actions }),
    }).fetch(
      new Request("https://example.test/items", {
        method: "POST",
        headers: {
          accept: "application/vnd.askr.action+json;v=1",
          "content-type": "application/json",
          "x-askr-action": descriptor.id,
        },
        body: JSON.stringify(invalid),
      }),
    );
    const body = (await response.json()) as { fieldErrors: Record<string, string[]> };

    expect(body.fieldErrors.name).toEqual(["Required."]);
  });
});

describe("named components inside allOf", () => {
  it("should parse each member of a valid and an invalid body once", async () => {
    const parse = vi.fn((value: unknown) => schema.string().safeParse(value));
    const fields = Array.from({ length: 300 }, (_, index) => `field${index}`);
    const api = createApi({ info: { title: "Inputs", version: "1" } });
    const combined = schema.allOf(
      api.schema("A", schema.object({ a: schema.raw<string>({ type: "string" }, parse) })),
      api.schema(
        "B",
        schema.object(Object.fromEntries(fields.map((key) => [key, schema.string()]))),
      ),
    );
    api.post("/items", {
      input: { body: { schema: combined, mediaTypes: ["application/json"] } },
      handler: (context) => context.noContent(),
    });
    const response = await createServerApp(api.createRouter()).fetch(
      new Request("https://example.test/items", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ a: "a", ...Object.fromEntries(fields.map((key) => [key, "b"])) }),
      }),
    );

    expect(response.status).toBe(204);
    expect(parse).toHaveBeenCalledTimes(1);
  });
});
