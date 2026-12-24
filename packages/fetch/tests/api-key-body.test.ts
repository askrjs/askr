import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { openAsBlob } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { blob, createFetch, multipart, text } from "../src";
import { apiKeyAuth, bearerAuth, retry } from "../src/middleware";
import type { Codec, Middleware } from "../src/types";

const size = 64 * 1024 * 1024;
let root: string;
let file: Blob;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "askr-fetch-body-"));
  await writeFile(join(root, "large"), Buffer.alloc(size, "a"));
  file = await openAsBlob(join(root, "large"), { type: "application/x-large" });
});
afterAll(() => rm(root, { recursive: true, force: true }));

const auth = apiKeyAuth({ key: "key", value: "k", in: "query" });

const form = () => {
  const value = new FormData();
  value.append("file", file, "large");
  return value;
};

/** Sends a request and reports the memory taken by the time it reaches the transport. */
async function send(body: unknown, codec: Codec, middleware: readonly Middleware[]) {
  let taken = 0;
  let sent: Request | undefined;
  const before = process.memoryUsage().arrayBuffers;
  const result = await createFetch({
    middleware,
    fetch: async (request) => {
      taken = process.memoryUsage().arrayBuffers - before;
      sent = request as Request;
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    },
  })({ url: "http://app.test/", method: "PUT", body, bodyCodec: codec, response: text() });
  expect(result).toMatchObject({ ok: true });
  return { taken, request: sent! };
}

describe("apiKeyAuth in the query with a large body", () => {
  it.each([
    ["alone", [auth]],
    ["after other middleware", [bearerAuth({ token: "t" }), retry(), auth]],
  ])("should not read a blob into memory %s", async (_name, middleware) => {
    const { taken, request } = await send(file, blob(), middleware);

    expect(taken).toBeLessThan(size / 4);
    expect(new URL(request.url).search).toBe("?key=k");
    expect(request.headers.get("content-type")).toBe("application/x-large");
    expect((await request.arrayBuffer()).byteLength).toBe(size);
  });

  it("should not read the files of a multipart body into memory", async () => {
    const { taken, request } = await send(form(), multipart(), [auth]);

    expect(taken).toBeLessThan(size / 4);
    expect((await request.formData()).get("file")).toHaveProperty("size", size);
  });

  it("should send a body that another middleware put in its place", async () => {
    const replace: Middleware = (context, next) =>
      next({ ...context, request: new Request(context.request, { body: "replaced" }) });
    const { request } = await send(new Blob(["original"]), blob(), [replace, auth]);

    expect(await request.text()).toBe("replaced");
  });

  it("should send the blob with its length, again on a retry", async () => {
    const received: { length?: string; body: string }[] = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        received.push({ length: request.headers["content-length"], body });
        response.statusCode = received.length === 1 ? 503 : 200;
        response.setHeader("content-type", "text/plain");
        response.end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const result = await createFetch({ middleware: [retry({ delay: () => 0 }), auth] })({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
        method: "PUT",
        body: new Blob(["payload"]),
        bodyCodec: blob(),
        response: text(),
      });
      expect(result).toMatchObject({ ok: true });
      expect(received).toEqual([
        { length: "7", body: "payload" },
        { length: "7", body: "payload" },
      ]);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
