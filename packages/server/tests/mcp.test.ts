import { schema } from "@askrjs/schema";
import { describe, expect, it } from "vite-plus/test";
import { createMcpServer } from "../src/mcp/server";

const anonymous = { authenticated: false, principal: null, session: null, tenant: null } as const;
const environment = {
  dependencies: { prefix: "hello" },
  auth: anonymous,
  transport: "stdio" as const,
};
const request = (id: number, method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params ? { params } : {}),
});

describe("MCP server", () => {
  it("should negotiate both supported revisions and derive push capabilities", async () => {
    const server = createMcpServer({ name: "test", version: "1.0.0" });
    for (const protocolVersion of ["2025-11-25", "2025-06-18"]) {
      const result = (await server.handle(
        request(1, "initialize", {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "client", version: "1" },
        }),
        environment,
      )) as any;
      expect(result.result.protocolVersion).toBe(protocolVersion);
      expect(result.result.capabilities.tools.listChanged).toBe(false);
    }
    const pushed = (await server.handle(
      request(1, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "client", version: "1" },
      }),
      { ...environment, supportsPush: true },
    )) as any;
    expect(pushed.result.capabilities.tools.listChanged).toBe(true);

    const fallback = (await server.handle(
      request(2, "initialize", {
        protocolVersion: "2099-01-01",
        capabilities: {},
        clientInfo: { name: "future-client", version: "1" },
      }),
      environment,
    )) as any;
    expect(fallback.result.protocolVersion).toBe("2025-11-25");
  });

  it("should require complete initialization parameters without responding to notifications", async () => {
    const server = createMcpServer({ name: "test", version: "1" });
    const incomplete = (await server.handle(
      request(1, "initialize", { protocolVersion: "2025-11-25" }),
      environment,
    )) as any;
    expect(incomplete.error).toMatchObject({
      code: -32602,
      message: "Client capabilities are required",
    });
    await expect(
      server.handle(
        {
          jsonrpc: "2.0",
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "client", version: "1" },
          },
        },
        environment,
      ),
    ).resolves.toBeUndefined();
  });

  it("should reject repeated initialization for a stateful session", async () => {
    const server = createMcpServer({ name: "test", version: "1" });
    const stateful = { ...environment, sessionId: "session" };
    const message = request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "client", version: "1" },
    });
    await server.handle(message, stateful);
    const repeated = (await server.handle(message, stateful)) as any;
    expect(repeated.error).toMatchObject({
      code: -32600,
      message: "Session is already initialized",
    });
  });

  it("should ignore initialized notifications for unknown stateful sessions", async () => {
    const messages: unknown[] = [];
    const server = createMcpServer({ name: "test", version: "1" });
    await server.handle(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { ...environment, sessionId: "missing", send: (message) => messages.push(message) },
    );
    await server.notifyToolsChanged();
    expect(messages).toEqual([]);
  });

  it("should notify a client once however often it says it is initialized", async () => {
    const server = createMcpServer({ name: "test", version: "1" });
    const first: unknown[] = [];
    const second: unknown[] = [];
    const send = (message: unknown) => void second.push(message);
    const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
    await server.handle(
      request(1, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "client", version: "1" },
      }),
      { ...environment, sessionId: "a" },
    );
    for (let index = 0; index < 3; index += 1) {
      // A transport may pass a new environment, and a new send, for every message.
      await server.handle(initialized, {
        ...environment,
        sessionId: "a",
        send: (message) => void first.push(message),
      });
      await server.handle(initialized, { ...environment, send });
    }
    await server.notifyToolsChanged();
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);

    server.terminateSession("a");
    await server.notifyToolsChanged();
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
  });

  it.each([
    "resources/subscribe",
    "resources/unsubscribe",
    "resources/templates/read",
    "prompts/run",
    "prompts/",
  ])("should answer %s with method not found and run no handler", async (method) => {
    const calls: string[] = [];
    const server = createMcpServer({ name: "test", version: "1" })
      .resource("item://one", {}, () => {
        calls.push("resource");
        return { type: "text", text: "one" };
      })
      .prompt("greet", { arguments: schema.object({}) }, () => {
        calls.push("prompt");
        return { messages: [] };
      });
    const params = { uri: "item://one", name: "greet" };

    await expect(server.handle(request(1, method, params), environment)).resolves.toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32601, message: "Method not found" },
    });
    await expect(
      server.handle({ jsonrpc: "2.0", method, params }, environment),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "should reject invalid page size %s during construction",
    (pageSize) => {
      expect(() => createMcpServer({ name: "test", version: "1", pageSize })).toThrow(/pageSize/);
    },
  );

  it("should reject duplicate primitive registrations during construction", () => {
    const server = createMcpServer({ name: "test", version: "1" }).tool(
      "duplicate",
      { input: schema.object({}) },
      () => ({ content: [] }),
    );
    expect(() =>
      server.tool("duplicate", { input: schema.object({}) }, () => ({ content: [] })),
    ).toThrow(/Duplicate MCP tool/);
  });

  it("should validate tools and separate tool failures from protocol failures", async () => {
    const server = createMcpServer<typeof environment.dependencies>({ name: "test", version: "1" })
      .tool(
        "greet",
        {
          input: schema.object({ name: schema.string() }),
          output: schema.object({ greeting: schema.string() }),
        },
        (context, input) => ({
          content: [{ type: "text", text: `${context.dependencies.prefix} ${input.name}` }],
          structuredContent: { greeting: input.name },
        }),
      )
      .tool("explode", { input: schema.object({}) }, () => {
        throw new Error("boom");
      });
    const invalid = (await server.handle(
      request(2, "tools/call", { name: "greet", arguments: {} }),
      environment,
    )) as any;
    expect(invalid.error.code).toBe(-32602);
    const failed = (await server.handle(
      request(3, "tools/call", { name: "explode" }),
      environment,
    )) as any;
    expect(failed.result).toMatchObject({ isError: true, content: [{ text: "boom" }] });
  });

  it("should paginate and filter listings using primitive authorization", async () => {
    const server = createMcpServer({ name: "test", version: "1", pageSize: 1 })
      .tool("visible", { input: schema.object({}) }, () => ({ content: [] }))
      .tool(
        "hidden",
        { input: schema.object({}), auth: () => ({ allowed: false, reason: "forbidden" }) },
        () => ({ content: [] }),
      );
    const result = (await server.handle(request(1, "tools/list"), environment)) as any;
    expect(result.result.tools.map((tool: any) => tool.name)).toEqual(["visible"]);
    expect(result.result.nextCursor).toBeUndefined();

    const invalid = (await server.handle(
      request(2, "tools/list", { cursor: "999999999999999999999999999" }),
      environment,
    )) as any;
    expect(invalid.error).toMatchObject({ code: -32602, message: "Invalid cursor" });
  });

  it("should list each tool schema once, as the protocol names it", async () => {
    const server = createMcpServer({ name: "test", version: "1" }).tool(
      "greet",
      {
        description: "Greets",
        input: schema.object({ name: schema.string() }),
        output: schema.object({ text: schema.string() }),
      },
      () => ({ structuredContent: { text: "hi" } }),
    );
    const result = (await server.handle(request(1, "tools/list"), environment)) as any;
    const [tool] = JSON.parse(JSON.stringify(result.result.tools));

    expect(Object.keys(tool).sort()).toEqual([
      "description",
      "inputSchema",
      "name",
      "outputSchema",
    ]);
  });

  it("should report malformed resource URIs as invalid parameters", async () => {
    const server = createMcpServer({ name: "test", version: "1" }).resourceTemplate(
      "file:///{path}",
      {},
      () => ({ uri: "file:///value", text: "value" }),
    );
    const result = (await server.handle(
      request(1, "resources/read", { uri: "file:///%E0%A4%A" }),
      environment,
    )) as any;
    expect(result.error).toMatchObject({ code: -32602, message: "Resource not found" });
  });

  it("should match multi-variable resource templates without backtracking", async () => {
    const server = createMcpServer({ name: "test", version: "1" }).resourceTemplate(
      "repo://{owner}-{name}-{ref}",
      {},
      (_context, uri, variables) => ({ uri: uri.href, text: JSON.stringify(variables) }),
    );
    const read = (uri: string) =>
      server.handle(request(1, "resources/read", { uri }), environment) as Promise<any>;

    const matched = await read("repo://a-b-c-d%20e");
    expect(JSON.parse(matched.result.contents[0].text)).toEqual({
      owner: "a-b",
      name: "c",
      ref: "d e",
    });
    await expect(read(`repo://${"-".repeat(4_000)}/`)).resolves.toMatchObject({
      error: { message: "Resource not found" },
    });
  }, 5_000);

  it("should match long template literals in time linear in the URI", async () => {
    const literal = "a".repeat(2_000);
    const server = createMcpServer({ name: "test", version: "1" }).resourceTemplate(
      `x://{head}${literal}b{tail}`,
      {},
      (_context, uri) => ({ uri: uri.href, text: "found" }),
    );
    const read = (uri: string) =>
      server.handle(request(1, "resources/read", { uri }), environment) as Promise<any>;

    await expect(read(`x://1${literal}b2`)).resolves.toHaveProperty("result");
    const started = performance.now();
    await expect(read(`x://${"a".repeat(1_000_000)}`)).resolves.toMatchObject({
      error: { message: "Resource not found" },
    });
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("should authorize resource templates before running completion handlers", async () => {
    let completionCalls = 0;
    const server = createMcpServer({ name: "test", version: "1" }).resourceTemplate(
      "secret://items/{id}",
      {
        auth: () => ({ allowed: false, reason: "forbidden" }),
        complete: () => {
          completionCalls += 1;
          return ["secret"];
        },
      },
      () => ({ uri: "secret://items/1", text: "secret" }),
    );
    const result = (await server.handle(
      request(1, "completion/complete", {
        ref: { type: "ref/resource", uri: "secret://items/{id}" },
        argument: { name: "id", value: "" },
      }),
      environment,
    )) as any;
    expect(result.error).toMatchObject({
      code: -32602,
      message: "Resource template not found",
    });
    expect(completionCalls).toBe(0);
  });

  it("should deliver progress and list change notifications", async () => {
    const messages: unknown[] = [];
    const server = createMcpServer({ name: "test", version: "1" }).tool(
      "work",
      { input: schema.object({}) },
      async (context) => {
        await context.progress(1, 2, "half");
        return { content: [] };
      },
    );
    const stateful = {
      ...environment,
      sessionId: "session",
      supportsPush: true,
      send: (message: unknown) => {
        messages.push(message);
      },
    };
    await server.handle(
      request(1, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "client", version: "1" },
      }),
      stateful,
    );
    await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" }, stateful);
    await server.handle(
      request(2, "tools/call", { name: "work", arguments: {}, _meta: { progressToken: "p" } }),
      stateful,
    );
    await server.notifyToolsChanged();
    expect(messages).toEqual([
      {
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progressToken: "p", progress: 1, total: 2, message: "half" },
      },
      { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
    ]);
  });
});
