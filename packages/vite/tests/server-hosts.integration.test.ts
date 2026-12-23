import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createServer } from "vite-plus";
import { askrServer } from "../src/server/index.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A dev server behind a loopback listener, whatever `server.host` is set to. */
async function listen(serverOptions: Record<string, unknown>): Promise<number> {
  const root = await mkdtemp(join(tmpdir(), "askr-vite-hosts-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "index.html"),
    "<html><head><!--askr-head--></head><body><!--askr-app--></body></html>",
  );
  await writeFile(
    join(root, "server.js"),
    `export const app = { fetch: async (request) => new Response(
      "<main>" + request.url + "</main>",
      { headers: { "content-type": "text/html; charset=utf-8; askr-fragment=1" } },
    ) };`,
  );
  const vite = await createServer({
    configFile: false,
    root,
    plugins: [askrServer({ entry: "./server.js" })],
    logLevel: "silent",
    server: { ...serverOptions, middlewareMode: true, ws: false },
  });
  cleanups.push(() => vite.close());
  const http: Server = createHttpServer(vite.middlewares);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => http.close(resolve)));
  return (http.address() as { port: number }).port;
}

function get(port: number, path: string, host: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    request({ port, host: "127.0.0.1", path, headers: { host } }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode!, body }));
    })
      .on("error", reject)
      .end();
  });
}

const always = ["localhost", "app.localhost", "127.0.0.1", "192.168.1.20", "[::1]", "[fe80::1]"];
const foreign = ["attacker.test", "localhost.attacker.test", "127.0.0.1.attacker.test"];

describe.each([
  ["no server.host", {}, [], ["example.test"]],
  ['server.host "127.0.0.1"', { host: "127.0.0.1" }, [], ["example.test"]],
  ['server.host "0.0.0.0"', { host: "0.0.0.0" }, [], ["example.test"]],
  ['server.host "::"', { host: "::" }, [], ["example.test"]],
  ["server.host true", { host: true }, [], ["example.test"]],
  ["a named server.host", { host: "devbox.test" }, ["devbox.test"], ["example.test"]],
  [
    "an allowedHosts list",
    { allowedHosts: ["example.test"] },
    ["example.test"],
    ["sub.example.test"],
  ],
  [
    "a leading-dot allowedHosts entry",
    { allowedHosts: [".example.test"] },
    ["example.test", "sub.example.test"],
    ["badexample.test"],
  ],
  ["allowedHosts true", { allowedHosts: true }, ["example.test", ...foreign], []],
])("Askr page requests with %s", (_label, options, allowed, refused) => {
  it("should accept and refuse the same hosts as Vite", async () => {
    const port = await listen(options);
    const accepted = [...always, ...allowed];
    const rejected = "allowedHosts" in options && options.allowedHosts === true ? [] : [...foreign];
    rejected.push(...refused);

    for (const name of accepted) {
      for (const host of [name, `${name}:${port}`]) {
        const page = await get(port, "/page", host);
        expect([host, page.status]).toEqual([host, 200]);
        expect(page.body).toContain(`<main>http://${host === `${name}:80` ? name : host}/page`);
        expect((await get(port, "/@vite/client", host)).status).toBe(200);
      }
    }
    for (const host of rejected) {
      expect([host, (await get(port, "/page", host)).status]).toEqual([host, 403]);
      expect((await get(port, "/@vite/client", host)).status).toBe(403);
    }
  }, 60_000);
});

it("should use server.origin for request URLs without opening the dev server to other hosts", async () => {
  const port = await listen({ origin: "http://public.test:8080" });

  for (const host of [`localhost:${port}`, "public.test:8080"]) {
    const page = await get(port, "/page", host);
    expect(page.status).toBe(200);
    expect(page.body).toContain("<main>http://public.test:8080/page</main>");
  }
  expect((await get(port, "/page", "attacker.test")).status).toBe(403);
}, 60_000);
