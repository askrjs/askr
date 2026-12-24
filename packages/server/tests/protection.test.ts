import type { AuthContext } from "@askrjs/auth";
import { describe, expect, it, vi } from "vite-plus/test";
import { createServerApp } from "./test-app";
import { createApi } from "../src/openapi/index";
import { schema } from "@askrjs/schema";
import {
  cors,
  createCsrfToken,
  createMemoryRateLimitStore,
  csrf,
  rateLimit,
} from "../src/middleware/index";

const user: AuthContext = {
  authenticated: true,
  principal: { id: "user-1" },
  session: { id: "session-1", subject: "user-1" },
  tenant: null,
};

describe("request protection", () => {
  const csrfForms = async (token: string) => {
    const urlEncoded = new URLSearchParams({ _csrf: token, name: "Ada" });
    const multipart = new FormData();
    multipart.set("_csrf", token);
    multipart.set("name", "Ada");
    return [urlEncoded, multipart] as const;
  };

  it("should rate limit with a private memory store when no store is supplied", async () => {
    const app = createServerApp({
      middleware: [rateLimit({ limit: 1, windowMs: 1_000, key: () => "anonymous" })],
      routes: [{ path: "/", handler: () => new Response("ok") }],
    });
    expect((await app.fetch(new Request("http://example.test/"))).status).toBe(200);
    const rejected = await app.fetch(new Request("http://example.test/"));
    expect(rejected.status).toBe(429);
    expect(rejected.headers.get("RateLimit-Remaining")).toBe("0");
  });

  it("should reset memory rate limit windows with an injected clock", async () => {
    let now = 10;
    const store = createMemoryRateLimitStore({ now: () => now });
    expect((await store.consume("key", 1, 100)).allowed).toBe(true);
    expect((await store.consume("key", 1, 100)).allowed).toBe(false);
    now = 110;
    expect((await store.consume("key", 1, 100)).allowed).toBe(true);
  });

  it("should evict the least recently used key at the memory-store capacity", async () => {
    const store = createMemoryRateLimitStore({ maxEntries: 2, now: () => 10 });
    await store.consume("oldest", 1, 100);
    await store.consume("recent", 1, 100);
    expect((await store.consume("oldest", 1, 100)).allowed).toBe(false);

    await store.consume("new", 1, 100);

    expect((await store.consume("oldest", 1, 100)).allowed).toBe(false);
    expect((await store.consume("recent", 1, 100)).allowed).toBe(true);
  });

  it("should prune an expired key behind live keys with longer windows", async () => {
    let now = 0;
    const store = createMemoryRateLimitStore({ maxEntries: 3, now: () => now });
    await store.consume("long", 1, 100);
    await store.consume("other", 1, 100);
    await store.consume("short", 1, 10);

    now = 20;
    await store.consume("new", 1, 100);

    expect((await store.consume("long", 1, 100)).allowed).toBe(false);
    expect((await store.consume("other", 1, 100)).allowed).toBe(false);
  });

  it("should not evict a blocked key while expired keys remain after the clock steps back", async () => {
    let now = 100_000;
    const store = createMemoryRateLimitStore({ maxEntries: 3, now: () => now });
    await store.consume("later", 1, 1_000);
    now = 50_000;
    await store.consume("earlier", 1, 1_000);
    await store.consume("blocked", 1, 60_000);
    await store.consume("later", 1, 1_000);
    await store.consume("earlier", 1, 1_000);

    now = 52_000;
    await store.consume("new", 1, 1_000);

    expect((await store.consume("blocked", 1, 60_000)).allowed).toBe(false);
  });

  it("should prune every expired key before a live one, whatever the windows", async () => {
    let now = 0;
    const size = 64;
    const store = createMemoryRateLimitStore({ maxEntries: size, now: () => now });
    // Lengths 1 to 64 in a scrambled order, so creation order is not expiry order.
    const windowOf = (index: number) => ((index * 37) % size) + 1;
    for (let index = 0; index < size; index += 1)
      await store.consume(`key-${index}`, 1, windowOf(index));

    now = size / 2;
    for (let index = 0; index < size / 2; index += 1) await store.consume(`new-${index}`, 1, 1_000);

    for (let index = 0; index < size; index += 1) {
      if (windowOf(index) <= now) continue;
      expect((await store.consume(`key-${index}`, 1, windowOf(index))).allowed).toBe(false);
    }
  });

  it("should prune expired keys before evicting an active key", async () => {
    let now = 0;
    const store = createMemoryRateLimitStore({ maxEntries: 2, now: () => now });
    await store.consume("expired", 1, 10);
    await store.consume("active", 1, 100);

    now = 20;
    await store.consume("new", 1, 100);

    expect((await store.consume("active", 1, 100)).allowed).toBe(false);
    expect((await store.consume("expired", 1, 100)).allowed).toBe(true);
  });

  it.each([0, -1, 1.5, Number.POSITIVE_INFINITY])(
    "should reject invalid memory-store capacity %s",
    (maxEntries) => {
      expect(() => createMemoryRateLimitStore({ maxEntries })).toThrow(
        new TypeError("Memory rate-limit maxEntries must be a positive safe integer."),
      );
    },
  );

  it("should accept a session-bound HMAC token from a native form", async () => {
    const secret = "test-secret";
    const token = await createCsrfToken(secret, "session-1");
    const app = createServerApp({
      auth: { resolve: async () => user },
      middleware: [csrf({ secret })],
      routes: [{ method: "POST", path: "/action", handler: (context) => context.noContent() }],
    });
    const response = await app.fetch(
      new Request("http://example.test/action", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ _csrf: token }),
      }),
    );
    expect(response.status).toBe(204);
  });

  it.each([
    ["without a boundary", "multipart/form-data", "name=Ada"],
    ["with a broken part", "multipart/form-data; boundary=x", "--x\r\nbroken"],
  ])("should answer a multipart body %s with 400", async (_name, type, body) => {
    const handler = vi.fn();
    const app = createServerApp({
      auth: { resolve: async () => user },
      middleware: [csrf({ secret: "test-secret" })],
      routes: [{ method: "POST", path: "/action", handler }],
    });
    const response = await app.fetch(
      new Request("http://example.test/action", {
        method: "POST",
        headers: { "content-type": type },
        body,
      }),
    );
    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it("should let bind reuse URL-encoded and multipart bytes buffered by csrf", async () => {
    const secret = "test-secret";
    const token = await createCsrfToken(secret, "session-1");
    const app = createServerApp({
      auth: { resolve: async () => user },
      middleware: [csrf({ secret })],
      routes: [
        {
          method: "POST",
          path: "/action",
          handler: async (context) => context.json(await context.bind()),
        },
      ],
    });
    for (const body of await csrfForms(token)) {
      const response = await app.fetch(
        new Request("http://example.test/action", { method: "POST", body }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ _csrf: token, name: "Ada" });
    }
  });

  it("should let declared OpenAPI input reuse form bytes buffered by csrf", async () => {
    const secret = "test-secret";
    const token = await createCsrfToken(secret, "session-1");
    const api = createApi({ info: { title: "CSRF composition", version: "1" } });
    api
      .post("/action", {
        input: {
          body: {
            schema: schema.object({ _csrf: schema.string(), name: schema.string() }),
            mediaTypes: ["application/x-www-form-urlencoded", "multipart/form-data"],
          },
        },
        handler: (context, input) => context.ok(input.body),
      })
      .operationId("csrfAction")
      .summary("CSRF action")
      .ok(schema.object({ _csrf: schema.string(), name: schema.string() }));
    const app = createServerApp({
      auth: { resolve: async () => user },
      middleware: [csrf({ secret })],
      router: api.createRouter(),
    });
    for (const body of await csrfForms(token)) {
      const response = await app.fetch(
        new Request("http://example.test/action", { method: "POST", body }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ _csrf: token, name: "Ada" });
    }
  });

  it("should reject a token signed for another session", async () => {
    const secret = "test-secret";
    const token = await createCsrfToken(secret, "session-2");
    const handler = vi.fn((context) => context.noContent());
    const app = createServerApp({
      auth: { resolve: async () => user },
      middleware: [csrf({ secret })],
      routes: [{ method: "POST", path: "/action", handler }],
    });
    const response = await app.fetch(
      new Request("http://example.test/action", {
        method: "POST",
        headers: { "x-askr-csrf-token": token },
      }),
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      detail: "CSRF token validation failed.",
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("should reject a missing CSRF session without reading the form body", async () => {
    const request = new Request("http://example.test/action", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ _csrf: "unused" }),
    });
    const app = createServerApp({
      middleware: [csrf({ secret: "test-secret" })],
      routes: [{ method: "POST", path: "/action", handler: (context) => context.noContent() }],
    });

    const response = await app.fetch(request);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      detail: "A session is required for this request.",
    });
    expect(request.bodyUsed).toBe(false);
  });

  it("should return standard limit headers and avoid mutating immutable responses", async () => {
    const now = 1_000;
    const app = createServerApp({
      middleware: [
        rateLimit({
          limit: 2,
          windowMs: 10_000,
          key: () => "trusted-client",
          now: () => now,
          store: { consume: async () => ({ allowed: true, remaining: 1, reset: 6_000 }) },
        }),
      ],
      routes: [{ path: "/", handler: () => Response.redirect("http://example.test/next") }],
    });
    const response = await app.fetch(new Request("http://example.test/"));
    expect(response.status).toBe(302);
    expect(response.headers.get("ratelimit-limit")).toBe("2");
    expect(response.headers.get("ratelimit-remaining")).toBe("1");
    expect(response.headers.get("ratelimit-reset")).toBe("5");
  });

  it("should return 429 with Retry-After given a rejected store decision", async () => {
    const app = createServerApp({
      middleware: [
        rateLimit({
          limit: 1,
          windowMs: 10_000,
          key: () => "trusted-client",
          now: () => 1_000,
          store: { consume: async () => ({ allowed: false, remaining: 0, reset: 3_100 }) },
        }),
      ],
      routes: [{ path: "/", handler: (context) => context.ok() }],
    });
    const response = await app.fetch(new Request("http://example.test/"));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3");
    expect(response.headers.get("ratelimit-remaining")).toBe("0");
  });

  it.each(["rate-first", "cors-first"] as const)(
    "should keep CORS preflight quota-neutral with %s middleware order",
    async (order) => {
      const key = vi.fn(() => "browser-client");
      const consume = vi.fn(async () => ({ allowed: true, remaining: 0, reset: 2_000 }));
      const limiter = rateLimit({
        limit: 1,
        windowMs: 1_000,
        key,
        now: () => 1_000,
        store: { consume },
      });
      const corsMiddleware = cors({ origin: "https://client.test", methods: ["POST"] });
      const app = createServerApp({
        middleware: order === "rate-first" ? [limiter, corsMiddleware] : [corsMiddleware, limiter],
        routes: [{ method: "POST", path: "/messages", handler: (context) => context.ok() }],
      });

      const preflight = await app.fetch(
        new Request("http://example.test/messages", {
          method: "OPTIONS",
          headers: {
            origin: "https://client.test",
            "access-control-request-method": "POST",
          },
        }),
      );
      const actual = await app.fetch(
        new Request("http://example.test/messages", {
          method: "POST",
          headers: { origin: "https://client.test" },
        }),
      );

      expect(preflight.status).toBe(204);
      expect(actual.status).toBe(200);
      expect(key).toHaveBeenCalledOnce();
      expect(consume).toHaveBeenCalledOnce();
    },
  );

  it("should rate limit near-miss OPTIONS requests that are not CORS preflight", async () => {
    const key = vi.fn(() => "browser-client");
    const consume = vi.fn(async () => ({ allowed: true, remaining: 9, reset: 2_000 }));
    const app = createServerApp({
      middleware: [
        rateLimit({
          limit: 10,
          windowMs: 1_000,
          key,
          now: () => 1_000,
          store: { consume },
        }),
        cors({ origin: "https://client.test", methods: ["POST"] }),
      ],
      routes: [{ method: "POST", path: "/messages", handler: (context) => context.ok() }],
    });

    await app.fetch(
      new Request("http://example.test/messages", {
        method: "OPTIONS",
        headers: { origin: "https://client.test" },
      }),
    );
    await app.fetch(
      new Request("http://example.test/messages", {
        method: "OPTIONS",
        headers: { "access-control-request-method": "POST" },
      }),
    );

    expect(key).toHaveBeenCalledTimes(2);
    expect(consume).toHaveBeenCalledTimes(2);
  });
});
