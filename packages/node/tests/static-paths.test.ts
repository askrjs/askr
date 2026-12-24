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
    "should serve a linked package whose files live in a dot directory",
    async () => {
      // pnpm links node_modules/<name> into node_modules/.pnpm.
      await file("node_modules/.pnpm/p@1.0.0/node_modules/p/i.js");
      await symlink(".pnpm/p@1.0.0/node_modules/p", join(root, "node_modules/p"));
      expect(await get("/node_modules/p/i.js")).toEqual({
        status: 200,
        body: "node_modules/.pnpm/p@1.0.0/node_modules/p/i.js",
      });
      expect(await get("/node_modules/.pnpm/p@1.0.0/node_modules/p/i.js")).toEqual(missing);
    },
  );

  // A file system that ignores case or Unicode form finds these; others have no such file.
  it("should not find a file under another spelling", async () => {
    await file("caf\u00e9/menu.txt");
    for (const path of [
      "/FILES/x.txt",
      "/Files/x.txt",
      "/files%2F..%2FPAGE.txt",
      "/file%C5%BF/x.txt", // long s
      "/%EF%AC%81les/x.txt", // fi ligature
      "/cafe%CC%81/menu.txt", // decomposed form of a composed name
    ])
      expect(await get(path), path).toEqual(missing);
    expect((await get("/caf%C3%A9/menu.txt")).status).toBe(200);
  });

  it.runIf(process.platform !== "win32")(
    "should not find a file under another spelling behind a link",
    async () => {
      await file("linked/inner/caf\u00e9.txt");
      await symlink("linked", join(root, "shortcut"));
      await symlink("inner", join(root, "linked/alias"));
      await symlink("caf\u00e9.txt", join(root, "linked/inner/latest.txt"));
      for (const path of [
        "/shortcut/inner/caf%C3%A9.txt",
        "/shortcut/alias/latest.txt",
        "/linked/alias/caf%C3%A9.txt",
      ])
        expect((await get(path)).status, path).toBe(200);
      for (const path of [
        "/SHORTCUT/inner/caf%C3%A9.txt", // the link itself
        "/shortcut/INNER/caf%C3%A9.txt", // below a link
        "/shortcut/inner/CAF%C3%89.txt",
        "/shortcut/inner/cafe%CC%81.txt",
        "/shortcut/Alias/latest.txt",
        "/shortcut/alias/Latest.txt",
        "/LINKED/alias/caf%C3%A9.txt", // above a link
      ])
        expect(await get(path), path).toEqual(missing);
    },
  );

  it.runIf(process.platform === "linux")(
    "should serve a link whose name differs only by case from its target",
    async () => {
      await file("case/logo.txt");
      await symlink("logo.txt", join(root, "case/Logo.txt"));
      await symlink("case", join(root, "Case"));
      for (const path of ["/case/Logo.txt", "/Case/logo.txt"])
        expect(await get(path), path).toEqual({ status: 200, body: "case/logo.txt" });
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
