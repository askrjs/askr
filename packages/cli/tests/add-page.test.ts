import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { runAddCli } from "../src/bin/add";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function project() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr add page "));
  roots.push(root);
  const directory = path.join(root, "src/pages/app");
  await fs.mkdir(directory, { recursive: true });
  const routes = path.join(directory, "_routes.tsx");
  await fs.writeFile(
    routes,
    "// askr:imports\n\nexport function routes() {\n  // askr:routes\n}\n",
  );
  const errors: string[] = [];
  const io = { log() {}, error: (message: string) => void errors.push(message) };
  return {
    routes,
    page: path.join(directory, "reports.tsx"),
    errors,
    add: (...args: string[]) => runAddCli(["page", "reports", "--cwd", root, ...args], io),
  };
}

describe("add page --force on a registered page", () => {
  it("replaces the page and leaves the route file as it is", async () => {
    const { add, page, routes, errors } = await project();
    expect(await add()).toBe(0);
    const registered = await fs.readFile(routes, "utf8");
    const generated = await fs.readFile(page, "utf8");
    await fs.writeFile(page, "edited");

    expect(await add()).toBe(1);
    expect(await fs.readFile(page, "utf8")).toBe("edited");

    errors.length = 0;
    expect(await add("--force")).toBe(0);
    expect(errors).toEqual([]);
    expect(await fs.readFile(page, "utf8")).toBe(generated);
    expect(await fs.readFile(routes, "utf8")).toBe(registered);
  });

  it("accepts a route file that a formatter has rewritten", async () => {
    const { add, routes } = await project();
    expect(await add()).toBe(0);
    const formatted = (await fs.readFile(routes, "utf8")).replace(
      /route\("([^"]+)", (\w+)\);/,
      "route(\n    '$1',\n    $2,\n  );",
    );
    await fs.writeFile(routes, formatted);

    expect(await add("--force")).toBe(0);
    expect(await fs.readFile(routes, "utf8")).toBe(formatted);
  });

  it("keeps the files when the page is registered under another route", async () => {
    const { add, page, routes, errors } = await project();
    expect(await add()).toBe(0);
    const registered = await fs.readFile(routes, "utf8");
    await fs.writeFile(page, "edited");

    expect(await add("--force", "--route", "/app/other")).toBe(1);
    expect(errors.join("\n")).toContain("already");
    expect(await fs.readFile(page, "utf8")).toBe("edited");
    expect(await fs.readFile(routes, "utf8")).toBe(registered);
  });

  it("keeps the files when another component has the route", async () => {
    const { add, page, routes } = await project();
    const content = (await fs.readFile(routes, "utf8")).replace(
      "  // askr:routes",
      "  // askr:routes\n  route('/app/reports', Mine);",
    );
    await fs.writeFile(routes, content);

    expect(await add("--force")).toBe(1);
    await expect(fs.stat(page)).rejects.toThrow();
    expect(await fs.readFile(routes, "utf8")).toBe(content);
  });

  it.each([
    ['  // route("/app/reports", ReportsPage);'],
    ['  /* route("/app/reports", ReportsPage); */'],
  ])("registers a page whose route is commented out: %s", async (commented) => {
    const { add, routes } = await project();
    expect(await add()).toBe(0);
    const registered = await fs.readFile(routes, "utf8");
    const active = '  route("/app/reports", ReportsPage);';
    await fs.writeFile(routes, registered.replace(active, commented));

    expect(await add("--force")).toBe(0);
    const content = await fs.readFile(routes, "utf8");
    expect(content.split("\n")).toContain(active);
    expect(content).toContain(commented);
    expect(content.match(/^import ReportsPage /gm)).toHaveLength(1);
  });
});
