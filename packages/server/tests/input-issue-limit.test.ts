import { describe, expect, it } from "vite-plus/test";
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
