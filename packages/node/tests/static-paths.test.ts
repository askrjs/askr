import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { request as nodeRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { serve, type ServedApplication } from "../src/index.js";

let root: string;
let served: ServedApplication;
let excluded: string[] = [];

async function file(path: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), path);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "askr-node-paths-"));
  for (const path of [
    "page.txt",
    "files/x.txt",
    ".env.local",
    ".git/config.json",
    "nested/.cache/data.json",
    "nested/.secrets.json",
    ".well-known/security.txt",
    ".well-known/.hidden.txt",
  ])
    await file(path);
  served = await serve(
    { fetch: async () => new Response("app") },
    {
      assets: {
        root,
        exclude: (pathname) => {
          excluded.push(pathname);
          return pathname.startsWith("/files/");
        },
      },
      signals: false,
    },
  );
});

afterAll(async () => {
  await served.close();
  await rm(root, { recursive: true, force: true });
});

/** Sends the path exactly as written, without the client resolving it first. */
function get(path: string, method = "GET", headers: Record<string, string> = {}) {
  const { hostname, port } = new URL(served.url);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = nodeRequest({ host: hostname, port, path, method, headers }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (body += chunk));
      response.once("end", () => resolve({ status: response.statusCode!, body }));
    });
    request.once("error", reject);
    request.end();
  });
}

const missing = { status: 404, body: "Not Found" };

describe("static file paths", () => {
  it("should give exclude the path of the file that would be served", async () => {
    for (const path of [
      "/files/x.txt",
      "/assets%2F..%2Ffiles%2Fx.txt",
      "/assets%2f%2e%2e%2ffiles/x.txt",
      "/%2Ffiles%2Fx.txt",
      "/.%2Ffiles%2F%2Fx.txt",
    ]) {
      excluded = [];
      expect(await get(path), path).toEqual({ status: 200, body: "app" });
      expect(excluded, path).toEqual(["/files/x.txt"]);
    }
    expect(await get("/files%2F..%2Fpage.txt")).toEqual({ status: 200, body: "page.txt" });
  });

  it("should not serve a file under a trailing slash", async () => {
    expect(await get("/page.txt/")).toEqual(missing);
    expect(await get("/page.txt%2F")).toEqual(missing);
  });

  it("should treat a path encoded twice as a file name", async () => {
    expect(await get("/assets%252F..%252Ffiles%252Fx.txt")).toEqual(missing);
  });

  it("should serve no dotfiles", async () => {
    for (const path of [
      "/.env.local",
      "/%2Eenv.local",
      "/.git/config.json",
      "/.git%2Fconfig.json",
      "/nested/.cache/data.json",
      "/nested/.secrets.json",
      "/.well-known/.hidden.txt",
      "/.well-known%2F..%2F.env.local",
    ]) {
      expect(await get(path), path).toEqual(missing);
      expect(await get(path, "HEAD"), path).toEqual({ status: 404, body: "" });
      expect(await get(path, "GET", { "if-none-match": "*" }), path).toEqual(missing);
      expect(await get(path, "GET", { range: "bytes=0-1" }), path).toEqual(missing);
    }
  });

  it("should serve files under .well-known", async () => {
    expect(await get("/.well-known/security.txt")).toEqual({
      status: 200,
      body: ".well-known/security.txt",
    });
  });

  it.runIf(process.platform !== "win32")(
    "should serve no dotfile that a link points to",
    async () => {
      await symlink(join(root, ".env.local"), join(root, "linked.txt"));
      await symlink(join(root, ".git"), join(root, "repository"));
      expect(await get("/linked.txt")).toEqual(missing);
      expect(await get("/repository/config.json")).toEqual(missing);
    },
  );

  it.runIf(process.platform !== "win32")(
    "should serve files that are linked from a mounted volume's data directory",
    async () => {
      // Kubernetes publishes mounted files as links into a directory whose name starts with "..".
      await file("config/..2026_12_23/runtime.json");
      await symlink("..2026_12_23", join(root, "config/..data"));
      await symlink("..data/runtime.json", join(root, "config/runtime.json"));
      expect(await get("/config/runtime.json")).toEqual({
        status: 200,
        body: "config/..2026_12_23/runtime.json",
      });
      expect(await get("/config/..data/runtime.json")).toEqual(missing);
    },
  );
});
