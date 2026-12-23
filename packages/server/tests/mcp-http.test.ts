import { describe, expect, it, vi } from "vite-plus/test";
import { createServerApp } from "./test-app";
import { registerMcpRoutes } from "../src/mcp/http";
import { createMcpServer } from "../src/mcp/server";
import { createRouter } from "../src/router/router";

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};

function application(
  stateful = false,
  limits: { maxSessions?: number; sessionTtlMs?: number; now?: () => number } = {},
  mcp = createMcpServer({ name: "http", version: "1" }),
) {
  const router = createRouter();
  registerMcpRoutes(router, "/mcp", mcp, {
    dependencies: undefined,
    stateful,
    allowedOrigins: ["https://client.example"],
    allowedHosts: ["server.example"],
    resource: "https://server.example/mcp",
    heartbeatInterval: 60_000,
    ...limits,
  });
  return createServerApp(router);
}

function post(body: unknown, headers: HeadersInit = {}) {
  return new Request("https://server.example/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      origin: "https://client.example",
      host: "server.example",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("MCP Streamable HTTP", () => {
  it.each([
    { application: undefined, mcp: undefined, size: 1_000, status: 200 },
    { application: undefined, mcp: undefined, size: 2 * 1024 * 1024, status: 413 },
    { application: undefined, mcp: 8 * 1024 * 1024, size: 2 * 1024 * 1024, status: 200 },
    { application: 4_096, mcp: undefined, size: 8_192, status: 413 },
    { application: 4_096, mcp: 16_384, size: 8_192, status: 200 },
    { application: undefined, mcp: 4_096, size: 8_192, status: 413 },
  ])(
    "should answer $status to $size bytes with limits $application and $mcp",
    async ({ application: maximum, mcp, size, status }) => {
      const router = createRouter();
      registerMcpRoutes(router, "/mcp", createMcpServer({ name: "http", version: "1" }), {
        dependencies: undefined,
        allowedOrigins: ["https://client.example"],
        allowedHosts: ["server.example"],
        ...(mcp === undefined ? {} : { maxRequestBytes: mcp }),
      });
      const app = createServerApp({
        router,
        ...(maximum === undefined ? {} : { maxRequestBytes: maximum }),
      });
      const body = { ...initialize, padding: "x".repeat(size) };
      const declared = { "content-length": String(JSON.stringify(body).length) };

      expect((await app.fetch(post(body, declared))).status).toBe(status);
      expect((await app.fetch(post(body))).status).toBe(status);
    },
  );

  it("should enforce negotiation, request limits, Origin, and Host", async () => {
    const app = application();
    expect(
      (
        await app.fetch(
          new Request("https://server.example/mcp", { headers: { host: "server.example" } }),
        )
      ).status,
    ).toBe(403);
    expect((await app.fetch(post(initialize, { origin: "https://evil.example" }))).status).toBe(
      403,
    );
    expect((await app.fetch(post(initialize, { "content-type": "text/plain" }))).status).toBe(415);
    expect((await app.fetch(post(initialize, { accept: "application/json" }))).status).toBe(406);
    expect(
      (
        await app.fetch(
          post(initialize, {
            accept: "application/json, text/event-stream;q=0",
          }),
        )
      ).status,
    ).toBe(406);
    expect(
      (await app.fetch(post(initialize, { "mcp-protocol-version": "2099-01-01" }))).status,
    ).toBe(400);
    const response = await app.fetch(post(initialize));
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).result.protocolVersion).toBe("2025-11-25");
    expect(
      (
        await app.fetch(
          post(initialize, {
            "content-type": "Application/JSON; Charset=UTF-8",
            accept: "Application/JSON, Text/Event-Stream",
          }),
        )
      ).status,
    ).toBe(200);
  });

  it("should create, stream, and delete stateful sessions", async () => {
    const app = application(true);
    const initialized = await app.fetch(post(initialize));
    const sessionId = initialized.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    const sessionHeaders = { "mcp-session-id": sessionId!, "mcp-protocol-version": "2025-11-25" };
    const stream = await app.fetch(
      new Request("https://server.example/mcp", {
        headers: {
          accept: "text/event-stream",
          host: "server.example",
          origin: "https://client.example",
          ...sessionHeaders,
        },
      }),
    );
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reader = stream.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(": connected\n\n");
    await reader.cancel();
    const removed = await app.fetch(
      new Request("https://server.example/mcp", {
        method: "DELETE",
        headers: {
          host: "server.example",
          origin: "https://client.example",
          ...sessionHeaders,
        },
      }),
    );
    expect(removed.status).toBe(204);
    expect(
      (
        await app.fetch(
          new Request("https://server.example/mcp", {
            method: "DELETE",
            headers: {
              host: "server.example",
              origin: "https://client.example",
              ...sessionHeaders,
            },
          }),
        )
      ).status,
    ).toBe(404);
  });

  it("should create sessions only after successful initialization and bound capacity", async () => {
    const app = application(true, { maxSessions: 1 });
    const invalid = await app.fetch(
      post({ ...initialize, params: { ...initialize.params, protocolVersion: undefined } }),
    );
    expect(invalid.headers.get("mcp-session-id")).toBeNull();
    const first = await app.fetch(post(initialize));
    expect(first.status).toBe(200);
    const second = await app.fetch(post(initialize));
    expect(second.status).toBe(503);
    expect(await second.text()).not.toContain("capacity is exhausted");
  });

  it("should expire default-store sessions after the configured TTL", async () => {
    let now = 1_000;
    const mcp = createMcpServer({ name: "http", version: "1" });
    const terminate = vi.spyOn(mcp, "terminateSession");
    const app = application(
      true,
      {
        sessionTtlMs: 100,
        now: () => now,
      },
      mcp,
    );
    const initialized = await app.fetch(post(initialize));
    const sessionId = initialized.headers.get("mcp-session-id")!;
    now += 101;
    const response = await app.fetch(
      post({ jsonrpc: "2.0", id: 2, method: "ping" }, { "mcp-session-id": sessionId }),
    );
    expect(response.status).toBe(404);
    expect(terminate).toHaveBeenCalledWith(sessionId);
  });

  it("should publish RFC 9728 protected-resource metadata", async () => {
    const response = await application().fetch(
      new Request("https://server.example/.well-known/oauth-protected-resource"),
    );
    expect(await response.json()).toMatchObject({
      resource: "https://server.example/mcp",
      bearer_methods_supported: ["header"],
    });
  });
});
