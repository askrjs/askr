import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import {
  connect,
  constants,
  createSecureServer,
  createServer as createH2cServer,
} from "node:http2";
import { request as httpsRequest, createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { createNodeHandler } from "../src/index.js";

let tls: { key: Buffer; cert: Buffer };
let tlsRoot: string;
beforeAll(() => {
  tlsRoot = mkdtempSync(join(tmpdir(), "askr-node-h2-"));
  const key = join(tlsRoot, "key.pem");
  const cert = join(tlsRoot, "cert.pem");
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
      ...["-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
      ...["-keyout", key, "-out", cert],
    ],
    { stdio: "ignore" },
  );
  tls = { key: readFileSync(key), cert: readFileSync(cert) };
});
afterAll(() => rmSync(tlsRoot, { recursive: true, force: true }));

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const echo = createNodeHandler(
  {
    fetch: async (request) =>
      new Response(
        JSON.stringify({
          url: request.url,
          host: request.headers.get("host"),
          body: await request.text(),
        }),
        { headers: { "content-type": "application/json", connection: "keep-alive" } },
      ),
  },
  { allowedHosts: ["localhost"] },
);

async function listen(server: Pick<Server, "listen" | "close" | "address">): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return (server.address() as AddressInfo).port;
}

function h2(
  origin: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; text: string }> {
  const session = connect(origin, { ca: tls.cert });
  cleanups.push(() => session.destroy());
  return new Promise((resolve, reject) => {
    session.on("error", reject);
    const stream = session.request(
      {
        [constants.HTTP2_HEADER_PATH]: "/page?q=1",
        [constants.HTTP2_HEADER_METHOD]: body === undefined ? "GET" : "POST",
        ...headers,
      },
      { endStream: body === undefined },
    );
    let status = 0;
    let text = "";
    stream.setEncoding("utf8");
    stream.on("response", (received) => (status = Number(received[":status"])));
    stream.on("data", (chunk) => (text += chunk));
    stream.on("end", () => resolve({ status, text }));
    stream.on("error", reject);
    if (body !== undefined) stream.end(body);
  });
}

describe("HTTP/2 and TLS requests", () => {
  it.each(["http", "https"])("should serve an %s HTTP/2 request by :authority", async (scheme) => {
    const handler = echo as unknown as Parameters<typeof createH2cServer>[1];
    const server =
      scheme === "https" ? createSecureServer(tls, handler) : createH2cServer({}, handler);
    const port = await listen(server as unknown as Server);
    const origin = `${scheme}://localhost:${port}`;

    const warnings: string[] = [];
    const warn = (warning: Error) => warnings.push(warning.message);
    process.on("warning", warn);
    cleanups.push(() => process.off("warning", warn));

    const page = await h2(origin, {});
    expect(page.status).toBe(200);
    expect(JSON.parse(page.text)).toEqual({
      url: `${origin}/page?q=1`,
      host: `localhost:${port}`,
      body: "",
    });
    // A body without content-length still reaches the application.
    expect(JSON.parse((await h2(origin, {}, "payload")).text).body).toBe("payload");

    expect((await h2(origin, { ":authority": "attacker.test" })).status).toBe(400);
    expect((await h2(origin, { host: "attacker.test" })).status).toBe(400);
    expect(warnings).toEqual([]);
  });

  it.each([constants.NGHTTP2_CANCEL, constants.NGHTTP2_NO_ERROR])(
    "should fail the body of an upload that the client cancels with code %i",
    async (code) => {
      let read: (value: string) => void;
      const started = new Promise<void>((resolve) => {
        read = resolve as () => void;
      });
      let finish: (value: { body: string; aborted: boolean }) => void;
      const outcome = new Promise<{ body: string; aborted: boolean }>((resolve) => {
        finish = resolve;
      });
      const handler = createNodeHandler(
        {
          fetch: async (request) => {
            read("");
            const body = await request.text().catch(() => "failed");
            finish({ body, aborted: request.signal.aborted });
            return new Response("done");
          },
        },
        { allowedHosts: ["localhost"] },
      );
      const port = await listen(
        createH2cServer(
          {},
          handler as unknown as Parameters<typeof createH2cServer>[1],
        ) as unknown as Server,
      );
      const session = connect(`http://localhost:${port}`);
      cleanups.push(() => session.destroy());
      const stream = session.request({ ":method": "POST", ":path": "/" }, { endStream: false });
      stream.on("error", () => undefined);
      stream.write("abc");
      await started;
      stream.close(code);

      expect(await outcome).toEqual({ body: "failed", aborted: true });
    },
  );

  it("should use https in the URL of an HTTP/1.1 request received over TLS", async () => {
    const port = await listen(createHttpsServer(tls, echo));
    const text = await new Promise<string>((resolve, reject) => {
      httpsRequest(
        {
          port,
          host: "127.0.0.1",
          path: "/page",
          ca: tls.cert,
          headers: { host: "localhost" },
        },
        (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => (body += chunk));
          response.on("end", () => resolve(body));
        },
      )
        .on("error", reject)
        .end();
    });
    expect(JSON.parse(text).url).toBe("https://localhost/page");

    const plain = await listen(createHttpServer(echo));
    const response = await fetch(`http://127.0.0.1:${plain}/page`);
    expect(response.status).toBe(400);
  });
});
