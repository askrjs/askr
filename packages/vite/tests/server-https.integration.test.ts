import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { createServer } from "vite-plus";
import { askrServer } from "../src/server/index.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("should render a page requested over HTTP/2 from an HTTPS dev server", async () => {
  const root = await mkdtemp(join(tmpdir(), "askr-vite-https-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const key = join(root, "key.pem");
  const cert = join(root, "cert.pem");
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
      ...["-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
      ...["-keyout", key, "-out", cert],
    ],
    { stdio: "ignore" },
  );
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
    server: {
      host: "127.0.0.1",
      port: 0,
      ws: false,
      https: { key: await readFile(key), cert: await readFile(cert) },
    },
  });
  cleanups.push(() => vite.close());
  await vite.listen();
  const origin = `https://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;

  const session = connect(origin, { ca: await readFile(cert) });
  cleanups.push(() => session.destroy());
  const page = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    session.on("error", reject);
    const stream = session.request({ ":path": "/page" });
    let status = 0;
    let body = "";
    stream.setEncoding("utf8");
    stream.on("response", (headers) => (status = Number(headers[":status"])));
    stream.on("data", (chunk) => (body += chunk));
    stream.on("end", () => resolve({ status, body }));
    stream.on("error", reject);
  });

  expect(page.status).toBe(200);
  expect(page.body).toContain(`<main>${origin}/page</main>`);
}, 60_000);
