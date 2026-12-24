import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createConnection, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServerApp } from "@askrjs/server";
import { createRouter } from "@askrjs/server/router";
import { describe, expect, it } from "vite-plus/test";
import WebSocket from "ws";
import { listen, serve } from "../src/index.js";

const echo = {
  async fetch(request: Request): Promise<Response> {
    return new Response(`${request.method}:${await request.text()}`);
  },
};

/** The `Upgrade` offer `curl --http2` and Java's HttpClient make on plaintext connections. */
const h2c = [
  "Connection: Upgrade, HTTP2-Settings",
  "Upgrade: h2c",
  "HTTP2-Settings: AAMAAABkAAQCAAAAAAIAAAAA",
];

function message(method: string, path: string, headers: readonly string[], body = ""): string {
  return [`${method} ${path} HTTP/1.1`, "Host: 127.0.0.1", ...headers, "", body].join("\r\n");
}

/** Sends each request once the one before it is answered, and returns everything received. */
function exchange(server: Server, ...requests: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const { port } = server.address() as AddressInfo;
    const socket = createConnection({ host: "127.0.0.1", port });
    const pending = [...requests];
    let response = "";
    socket.setEncoding("utf8");
    socket.setTimeout(3_000, () => socket.destroy(new Error(`Timed out after: ${response}`)));
    socket.on("data", (chunk) => {
      response += chunk;
      // A chunked response ends with an empty chunk.
      if (pending.length && response.endsWith("0\r\n\r\n")) socket.write(pending.shift()!);
    });
    socket.once("error", reject);
    socket.once("close", () => resolve(response));
    socket.write(pending.shift()!);
  });
}

const closed = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

describe("an Upgrade offer for another protocol with WebSockets enabled", () => {
  it("should answer the request over HTTP/1.1 and keep the connection", async () => {
    const server = await listen(echo, { websocket: true });
    try {
      const response = await exchange(
        server,
        message("GET", "/", h2c),
        message("POST", "/", [...h2c, "Content-Length: 5"], "hello"),
        message("GET", "/", ["Connection: close"]),
      );
      expect(response.match(/HTTP\/1\.1 200 OK/gu)).toHaveLength(3);
      expect(response).toContain("GET:");
      expect(response).toContain("POST:hello");
    } finally {
      await closed(server);
    }
  });

  it("should serve static files and the application through serve", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-node-upgrade-"));
    await writeFile(join(root, "page.txt"), "static");
    const served = await serve(echo, { websocket: true, assets: { root }, signals: false });
    try {
      const file = await exchange(
        served.server,
        message("GET", "/page.txt", [...h2c, "Connection: close"]),
      );
      expect(file).toContain("200 OK");
      expect(file).toContain("static");
      const response = await exchange(
        served.server,
        message("PUT", "/", ["Connection: close, Upgrade", "Upgrade: h2c", "Content-Length: 2"]) +
          "hi",
      );
      expect(response).toContain("PUT:hi");
    } finally {
      await served.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("should still upgrade a WebSocket request whatever the case of its offer", async () => {
    const router = createRouter();
    router.ws("/", (socket) => socket.send("welcome"));
    const server = await listen(createServerApp({ router }), { websocket: true });
    try {
      const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      const client = new WebSocket(`ws://${origin}/`, { origin: `http://${origin}` });
      const [data] = await once(client, "message");
      expect(String(data)).toBe("welcome");
      client.close();
      await once(client, "close");
      const refused = await exchange(
        server,
        message("GET", "/", ["Connection: Upgrade", "Upgrade: WebSocket"]),
      );
      expect(refused).toContain("HTTP/1.1 403");
    } finally {
      await closed(server);
    }
  });

  it("should leave another protocol to an upgrade listener the application added", async () => {
    const server = await listen(echo, { websocket: true });
    server.on("upgrade", (request, socket) => {
      if (request.headers.upgrade !== "custom") return;
      setImmediate(() => socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\ncustom"));
    });
    try {
      const response = await exchange(
        server,
        message("GET", "/", ["Connection: Upgrade", "Upgrade: custom"]),
      );
      expect(response).toBe("HTTP/1.1 101 Switching Protocols\r\n\r\ncustom");
    } finally {
      await closed(server);
    }
  });
});
