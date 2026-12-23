import { once } from "node:events";
import { Agent, request as nodeRequest, Server, type IncomingMessage } from "node:http";
import { createConnection, type AddressInfo } from "node:net";
import { createServerApp, type ServerApp } from "@askrjs/server";
import { createEventStream } from "@askrjs/server/http";
import { createMcpServer, registerMcpRoutes } from "@askrjs/server/mcp";
import { createRouter } from "@askrjs/server/router";
import { describe, expect, it, vi } from "vite-plus/test";
import { listen, serve, type ListenOptions } from "../src/index.js";

interface Running {
  readonly port: number;
  close(): Promise<void>;
}

const hosts = [
  [
    "serve",
    async (app: ServerApp, options: ListenOptions): Promise<Running> => {
      const served = await serve(app, { ...options, signals: false });
      return { port: Number(new URL(served.url).port), close: served.close };
    },
  ],
  [
    "listen",
    async (app: ServerApp, options: ListenOptions): Promise<Running> => {
      const server = await listen(app, options);
      return {
        port: (server.address() as AddressInfo).port,
        close: () =>
          new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          ),
      };
    },
  ],
] as const;

function open(
  port: number,
  path = "/",
  headers: Record<string, string> = {},
  agent?: Agent,
  method = "GET",
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    nodeRequest({ host: "127.0.0.1", port, path, headers, agent, method }, resolve)
      .once("error", reject)
      .end();
  });
}

async function text(response: IncomingMessage): Promise<string> {
  let body = "";
  response.setEncoding("utf8");
  for await (const chunk of response) body += chunk;
  return body;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe.each(hosts)("%s shutdown", (_name, start) => {
  it("should end an open event stream and abort its signal as soon as shutdown starts", async () => {
    let signal!: AbortSignal;
    const app = createServerApp({
      router: createRouter().get("/", async (context) => {
        signal = context.signal;
        const stream = context.sse({ heartbeatInterval: 20 });
        await stream.comment("connected");
        return stream.response;
      }),
    });
    const running = await start(app, { shutdownTimeout: 60_000 });
    const response = await open(running.port);
    const body = text(response);

    await running.close();

    expect(signal.aborted).toBe(true);
    await expect(body).resolves.toContain(": connected");
    expect(response.complete).toBe(true);
  });

  it("should destroy a stream that ignores the abort signal", async () => {
    let cancelled = false;
    const app = createServerApp({
      router: createRouter().get(
        "/",
        () =>
          new Response(
            new ReadableStream({
              start: (controller) => controller.enqueue(new TextEncoder().encode("open")),
              cancel: () => void (cancelled = true),
            }),
          ),
      ),
    });
    const running = await start(app, { shutdownTimeout: 50 });
    const response = await open(running.port);
    response.on("error", () => undefined).resume();

    await running.close();

    await expect.poll(() => cancelled).toBe(true);
  });

  it("should end an open MCP notification stream", async () => {
    const allowedHosts: string[] = [];
    const router = createRouter();
    registerMcpRoutes(router, "/mcp", createMcpServer({ name: "test", version: "1" }), {
      dependencies: undefined,
      stateful: true,
      allowedOrigins: ["http://client.test"],
      allowedHosts,
    });
    const running = await start(createServerApp(router), { shutdownTimeout: 60_000 });
    const url = `http://127.0.0.1:${running.port}/mcp`;
    allowedHosts.push(`127.0.0.1:${running.port}`);
    const headers = { origin: "http://client.test", accept: "application/json, text/event-stream" };
    const initialized = await fetch(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "c", version: "1" },
        },
      }),
    });
    await initialized.text();
    const response = await open(running.port, "/mcp", {
      ...headers,
      "mcp-session-id": initialized.headers.get("mcp-session-id")!,
    });
    expect(response.statusCode).toBe(200);
    const body = text(response);

    await running.close();

    await expect(body).resolves.toContain(": connected");
  });

  it("should end an event stream that the application returns while draining", async () => {
    const started = deferred();
    const released = deferred();
    let signal!: AbortSignal;
    const running = await start(
      {
        async fetch(request) {
          signal = request.signal;
          started.resolve();
          await released.promise;
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(": late\n\n"));
                request.signal.addEventListener("abort", () => controller.close(), { once: true });
              },
            }),
            { headers: { "content-type": "Text/Event-Stream; charset=utf-8" } },
          );
        },
      },
      { shutdownTimeout: 60_000 },
    );
    const response = open(running.port);
    await started.promise;
    const closing = running.close();
    expect(signal.aborted).toBe(false);
    released.resolve();
    await expect(text(await response)).resolves.toBe(": late\n\n");
    await closing;
    expect(signal.aborted).toBe(true);
  });

  it("should destroy only the event streams that ignore the abort signal", async () => {
    const started = deferred();
    const released = deferred();
    let ordinary!: AbortSignal;
    const running = await start(
      {
        async fetch(request) {
          if (new URL(request.url).pathname === "/events")
            return new Response(
              new ReadableStream({
                start: (controller) => controller.enqueue(new TextEncoder().encode(": open\n\n")),
              }),
              { headers: { "content-type": "text/event-stream" } },
            );
          ordinary = request.signal;
          started.resolve();
          await released.promise;
          return new Response("done");
        },
      },
      { shutdownTimeout: 60_000 },
    );
    const events = await open(running.port, "/events");
    const dropped = new Promise((resolve) => events.once("close", resolve));
    events.on("error", () => undefined).resume();
    const slow = open(running.port, "/slow");
    await started.promise;
    const closing = running.close();
    await dropped;
    expect(events.complete).toBe(false);
    expect(ordinary.aborted).toBe(false);
    released.resolve();
    await expect(text(await slow)).resolves.toBe("done");
    await closing;
  });

  it("should abort an ordinary request after 5 seconds by default", async () => {
    const started = deferred();
    let signal!: AbortSignal;
    const running = await start(
      {
        async fetch(request) {
          signal = request.signal;
          started.resolve();
          await once(request.signal, "abort");
          return new Response("aborted");
        },
      },
      {},
    );
    const response = open(running.port);
    await started.promise;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let closing: Promise<void>;
    try {
      closing = running.close();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await expect(text(await response)).resolves.toBe("aborted");
    await closing;
  });

  it.each(["POST", "PUT"])("should let an event stream answering a %s finish", async (method) => {
    let signal!: AbortSignal;
    let answer!: ReadableStreamDefaultController<Uint8Array>;
    const encode = (value: string) => new TextEncoder().encode(value);
    const running = await start(
      {
        async fetch(request) {
          signal = request.signal;
          return new Response(
            new ReadableStream({
              start(controller) {
                answer = controller;
                controller.enqueue(encode("data: one\n\n"));
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
      { shutdownTimeout: 60_000 },
    );
    const response = await open(running.port, "/", {}, undefined, method);
    const body = text(response);
    const closing = running.close();
    expect(signal.aborted).toBe(false);
    answer.enqueue(encode("data: two\n\n"));
    answer.close();
    await expect(body).resolves.toBe("data: one\n\ndata: two\n\n");
    await closing;
  });

  it("should abort an event stream answering a POST after the grace period", async () => {
    let signal!: AbortSignal;
    const app = createServerApp({
      router: createRouter().post("/", async (context) => {
        signal = context.signal;
        const stream = context.sse();
        await stream.comment("connected");
        return stream.response;
      }),
    });
    const running = await start(app, {});
    const response = await open(running.port, "/", {}, undefined, "POST");
    const body = text(response);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let closing: Promise<void>;
    try {
      closing = running.close();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await expect(body).resolves.toContain(": connected");
    await closing;
  });

  it("should let an in-flight request finish and then close its connection", async () => {
    const started = deferred();
    const released = deferred();
    let signal!: AbortSignal;
    const running = await start(
      {
        async fetch(request) {
          signal = request.signal;
          started.resolve();
          await released.promise;
          return new Response("done");
        },
      },
      {},
    );
    const agent = new Agent({ keepAlive: true });
    try {
      const response = open(running.port, "/", {}, agent);
      await started.promise;
      const closing = running.close();
      expect(signal.aborted).toBe(false);
      released.resolve();
      const incoming = await response;
      expect(incoming.headers.connection).toBe("close");
      expect(await text(incoming)).toBe("done");
      await closing;
    } finally {
      agent.destroy();
    }
  });

  it("should not wait for keep-alive once a response already streaming completes", async () => {
    let finish!: () => void;
    const running = await start(
      {
        fetch: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("a"));
                finish = () => controller.close();
              },
            }),
          ),
      },
      { keepAliveTimeout: 60_000, shutdownTimeout: 60_000 },
    );
    const agent = new Agent({ keepAlive: true });
    try {
      const response = await open(running.port, "/", {}, agent);
      const body = text(response);
      const closing = running.close();
      finish();
      await expect(body).resolves.toBe("a");
      await closing;
    } finally {
      agent.destroy();
    }
  });

  it("should answer every pipelined request that was in flight at close", async () => {
    const releases: (() => void)[] = [];
    const running = await start(
      {
        async fetch(request) {
          await new Promise<void>((resolve) => releases.push(resolve));
          return new Response(new URL(request.url).pathname);
        },
      },
      { keepAliveTimeout: 60_000, shutdownTimeout: 60_000 },
    );
    const socket = createConnection({ host: "127.0.0.1", port: running.port });
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => (received += chunk));
    try {
      await once(socket, "connect");
      for (const path of ["/first", "/second"])
        socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
      await expect.poll(() => releases.length).toBe(2);
      const closed = once(socket, "close");
      const closing = running.close();
      for (const release of releases) release();
      await closed;
      await closing;
      expect(received.match(/\/(first|second)/gu)).toEqual(["/first", "/second"]);
    } finally {
      socket.destroy();
    }
  });

  it("should answer a request that was still arriving when close began", async () => {
    const running = await start(
      { fetch: async () => new Response("ok") },
      { keepAliveTimeout: 60_000, shutdownTimeout: 60_000 },
    );
    const socket = createConnection({ host: "127.0.0.1", port: running.port });
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => (received += chunk));
    try {
      await once(socket, "connect");
      // Answered first, so the server is known to be reading this connection.
      socket.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\nGET / HTTP/1.1\r\n");
      await expect.poll(() => received).toContain("ok");
      const closed = once(socket, "close");
      const closing = running.close();
      socket.write("Host: 127.0.0.1\r\n\r\n");
      await closed;
      await closing;
      expect(received.match(/HTTP\/1\.1 200/gu)).toHaveLength(2);
      expect(received).toContain("Connection: close");
    } finally {
      socket.destroy();
    }
  });

  it("should close idle and unfinished connections", async () => {
    const running = await start(
      { fetch: async () => new Response("ok") },
      { keepAliveTimeout: 60_000, shutdownTimeout: 50 },
    );
    const agent = new Agent({ keepAlive: true });
    const partial = createConnection({ host: "127.0.0.1", port: running.port });
    partial.on("error", () => undefined);
    try {
      await once(partial, "connect");
      partial.write("GET / HTTP/1.1\r\n");
      await text(await open(running.port, "/", {}, agent));
      const closed = once(partial, "close");
      partial.resume();
      await running.close();
      await closed;
    } finally {
      partial.destroy();
      agent.destroy();
    }
  });

  it.each([-1, 1.5, Number.POSITIVE_INFINITY, 2 ** 31])(
    "should reject a shutdownTimeout of %s",
    async (shutdownTimeout) => {
      await expect(
        (async () => start({ fetch: async () => new Response() }, { shutdownTimeout }))(),
      ).rejects.toThrow("shutdownTimeout");
    },
  );
});

describe("shutdown before listening", () => {
  it("should reject listen when its server closes before it is listening", async () => {
    const spy = vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server) {
      return this.close();
    });
    try {
      await expect(listen({ fetch: async () => new Response() })).rejects.toThrow(
        "closed before it started listening",
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe("repeated shutdown", () => {
  const stream = {
    async fetch() {
      const events = createEventStream();
      await events.comment("connected");
      return events.response;
    },
  };

  it("should settle every serve close call once", async () => {
    let closes = 0;
    const served = await serve(
      { ...stream, close: () => void (closes += 1) },
      { signals: false, shutdownTimeout: 50 },
    );
    const response = await open(Number(new URL(served.url).port));
    response.on("error", () => undefined).resume();
    const first = served.close();
    expect(served.close()).toBe(first);
    await first;
    await served.close();
    expect(closes).toBe(1);
  });

  it("should call back every listen close call", async () => {
    const server = await listen(stream, { shutdownTimeout: 50 });
    const response = await open((server.address() as AddressInfo).port);
    response.on("error", () => undefined).resume();
    const close = () => new Promise((resolve) => server.close(resolve));
    await Promise.all([close(), close()]);
    expect(server.listening).toBe(false);
  });

  it("should keep draining when a signal arrives during close", async () => {
    const signal = "SIGUSR2";
    const before = process.listenerCount(signal);
    let closes = 0;
    const served = await serve(
      { ...stream, close: () => void (closes += 1) },
      { signals: [signal], shutdownTimeout: 50 },
    );
    const response = await open(Number(new URL(served.url).port));
    response.on("error", () => undefined).resume();
    const closing = served.close();
    expect(process.listenerCount(signal)).toBe(before + 1);
    process.emit(signal, signal);
    await closing;
    expect(closes).toBe(1);
    expect(process.listenerCount(signal)).toBe(before);
  });
});
