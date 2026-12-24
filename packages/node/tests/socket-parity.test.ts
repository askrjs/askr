import { createServer } from "node:http";
import { createConnection, type AddressInfo, type Server } from "node:net";
import { schema } from "@askrjs/schema";
import { createServerApp } from "@askrjs/server";
import { createApi } from "@askrjs/server/openapi";
import { createRouter } from "@askrjs/server/router";
import { describe, expect, it } from "vite-plus/test";
import { createNodeHandler, listen } from "../src/index.js";

/** Reports whether the application saw a body, and what it contained. */
const echo = {
  async fetch(request: Request): Promise<Response> {
    const hasBody = request.body !== null;
    return Response.json({ hasBody, body: await request.text() });
  },
};

async function address(server: Server): Promise<number> {
  if (!server.listening) await new Promise<void>((resolve) => server.listen(0, resolve));
  return (server.address() as AddressInfo).port;
}

/** Sends exactly these bytes and returns everything the server answers. */
function exchange(port: number, message: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let response = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => (response += chunk));
    socket.once("error", reject);
    socket.once("close", () => resolve(response));
    socket.write(message);
  });
}

function head(method: string, headers: readonly string[] = [], version = "1.1"): string {
  return [
    `${method} / HTTP/${version}`,
    "Host: 127.0.0.1",
    "Connection: close",
    ...headers,
    "",
    "",
  ].join("\r\n");
}

function payload(response: string): unknown {
  return JSON.parse(response.slice(response.indexOf("{"), response.lastIndexOf("}") + 1));
}

async function withApp(
  app: Parameters<typeof listen>[0],
  run: (port: number) => Promise<void>,
): Promise<void> {
  const server = await listen(app);
  try {
    await run(await address(server));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("request body framing", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "should present no body given a %s request that carries none",
    async (method) => {
      await withApp(echo, async (port) => {
        for (const message of [
          head(method),
          head(method, ["Content-Length: 0"]),
          head(method, [], "1.0"),
          head(method, ["Content-Length: 0"], "1.0"),
        ]) {
          expect(payload(await exchange(port, message))).toEqual({ hasBody: false, body: "" });
        }
      });
    },
  );

  it.each(["POST", "DELETE"])("should deliver a framed %s body", async (method) => {
    await withApp(echo, async (port) => {
      const sized = head(method, ["Content-Length: 5"]) + "hello";
      const sized10 = head(method, ["Content-Length: 5"], "1.0") + "hello";
      const chunked = head(method, ["Transfer-Encoding: chunked"]) + "5\r\nhello\r\n0\r\n\r\n";
      for (const message of [sized, sized10, chunked]) {
        expect(payload(await exchange(port, message))).toEqual({ hasBody: true, body: "hello" });
      }
    });
  });

  it("should deliver a body announced with Expect: 100-continue", async () => {
    await withApp(echo, async (port) => {
      const response = await exchange(
        port,
        head("POST", ["Expect: 100-continue", "Content-Length: 5"]) + "hello",
      );
      expect(response).toContain("100 Continue");
      expect(payload(response.slice(response.indexOf("200 OK")))).toEqual({
        hasBody: true,
        body: "hello",
      });
    });
  });

  it("should reuse a connection after a request without a body", async () => {
    await withApp(echo, async (port) => {
      const first = "POST / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
      const response = await exchange(port, first + head("POST", ["Content-Length: 2"]) + "hi");
      expect(response.match(/HTTP\/1\.1 200 OK/gu)).toHaveLength(2);
      expect(response).toContain('"body":"hi"');
    });
  });

  it("should accept an optional declared body that is absent, as app.fetch does", async () => {
    const api = createApi({ info: { title: "bodies", version: "1" } });
    api.post("/", {
      input: {
        body: {
          schema: schema.object({ name: schema.optional(schema.string()) }),
          mediaTypes: ["application/json"],
        },
      },
      handler: (context) => context.ok({ accepted: true }),
    });
    const app = createServerApp(api.createRouter());
    expect((await app.fetch(new Request("http://127.0.0.1/", { method: "POST" }))).status).toBe(
      200,
    );

    await withApp(app, async (port) => {
      for (const headers of [[], ["Content-Length: 0"]]) {
        expect(await exchange(port, head("POST", headers))).toContain("HTTP/1.1 200 OK");
      }
    });
  });
});

describe("declared inputs over a socket", () => {
  it("should accept typed headers alongside the headers every client sends", async () => {
    const api = createApi({ info: { title: "inputs", version: "1" } });
    api.get("/", {
      input: { headers: schema.object({ "x-page": schema.integer() }) },
      handler: (context, input) => context.ok(input.headers),
    });
    await withApp(createServerApp(api.createRouter()), async (port) => {
      const response = await exchange(port, head("GET", ["X-Page: 2", "User-Agent: test"]));
      expect(payload(response)).toEqual({ "x-page": 2 });
    });
  });
});

describe("event stream headers", () => {
  const router = createRouter().get("/events", (context) => context.sse().response);

  it("should reach the client before the first event", async () => {
    await withApp(createServerApp(router), async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/events`, {
        signal: AbortSignal.timeout(2_000),
      });
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      await response.body!.cancel();
    });
  });

  it("should still let a writeHead hook in front add a header", async () => {
    const handle = createNodeHandler(createServerApp(router), {
      baseUrl: "http://127.0.0.1",
    });
    // As `compression` and `on-headers` do, decide about headers when they are written.
    const server = createServer((request, response) => {
      const writeHead = response.writeHead;
      response.writeHead = ((...args: Parameters<typeof writeHead>) => {
        response.setHeader("x-hooked", "yes");
        return writeHead.apply(response, args);
      }) as typeof writeHead;
      void handle(request, response);
    });
    try {
      const response = await fetch(`http://127.0.0.1:${await address(server)}/events`, {
        signal: AbortSignal.timeout(2_000),
      });
      expect(response.headers.get("x-hooked")).toBe("yes");
      await response.body!.cancel();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
