import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { runAddCli } from "../src/bin/add";
import { runCreateCli } from "../src/bin/create";

const roots: string[] = [];
const quiet = { log: () => {}, error: () => {} };

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function files(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** A starter as a checkout with CRLF line endings leaves it. */
async function scaffold(template: string): Promise<string> {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "askr-line-endings-"));
  roots.push(parent);
  const root = path.join(parent, "app");
  const args = [template, "crlf-app", "--dir", root, "--no-install"];
  expect(await runCreateCli(args, quiet)).toBe(0);
  for (const file of await files(root)) {
    const content = await fs.readFile(file, "utf8");
    await fs.writeFile(file, content.replace(/\r?\n/g, "\r\n"));
  }
  return root;
}

/** Changed CRLF files that now hold a bare LF. */
async function add(root: string, args: readonly string[]): Promise<string[]> {
  const before = new Map<string, string>();
  for (const file of await files(root)) before.set(file, await fs.readFile(file, "utf8"));
  const errors: string[] = [];
  const io = { log: () => {}, error: (value: unknown) => errors.push(String(value)) };
  expect(await runAddCli([...args, "--cwd", root], io), errors.join("\n")).toBe(0);
  const changed: string[] = [];
  const rewritten: string[] = [];
  for (const [file, content] of before) {
    const current = await fs.readFile(file, "utf8");
    if (current === content) continue;
    changed.push(file);
    if (content.includes("\r\n") && /(?<!\r)\n/.test(current))
      rewritten.push(path.relative(root, file));
  }
  expect(changed.length).toBeGreaterThan(0);
  return rewritten;
}

describe("askr add keeps CRLF line endings", () => {
  test("add page", async () => {
    const root = await scaffold("spa");
    expect(await add(root, ["page", "reports"])).toEqual([]);
    await fs.writeFile(path.join(root, "src/pages/app/reports.tsx"), "// mine\r\n");
    expect(await add(root, ["page", "reports", "--force"])).toEqual([]);
  });

  test("add action", async () => {
    const root = await scaffold("full-stack");
    const args = ["action", "approve", "--route", "/requests/{id}"];
    expect(await add(root, args)).toEqual([]);
    await fs.writeFile(path.join(root, "src/actions/approve.ts"), "// mine\r\n");
    expect(await add(root, [...args, "--force"])).toEqual([]);
  });

  test("leaves the endings of existing lines in a file that mixes them", async () => {
    const root = await scaffold("ssr");
    const environment = path.join(root, ".env.example");
    const existing = 'PORT=3000\nKEY="first\nsecond"\nNAME=a\r\nOTHER=b\n';
    await fs.writeFile(environment, existing);
    expect(await runAddCli(["database", "sqlite", "--cwd", root], quiet)).toBe(0);
    expect(await fs.readFile(environment, "utf8")).toBe(
      `${existing}DATABASE_PATH=./data/app.sqlite\n`,
    );
  });

  test("gives new lines the ending of their neighbours", async () => {
    const root = await scaffold("spa");
    const routes = path.join(root, "src/pages/app/_routes.tsx");
    const lf = (await fs.readFile(routes, "utf8")).replace(/\r\n/g, "\n");
    const [first, ...others] = lf.split("\n");
    await fs.writeFile(routes, `${first}\r\n${others.join("\n")}`);
    expect(await runAddCli(["page", "reports", "--cwd", root], quiet)).toBe(0);
    const written = await fs.readFile(routes, "utf8");
    expect(written.match(/\r\n/g)).toHaveLength(1);
    expect(written).toContain("reports");
  });

  test("add database", async () => {
    const root = await scaffold("ssr");
    await fs.writeFile(path.join(root, ".env.example"), "PORT=3000\r\n");
    expect(await add(root, ["database", "sqlite"])).toEqual([]);
    expect(await add(root, ["database", "postgres", "--force"])).toEqual([]);
  });

  test.each(["ssr", "full-stack", "spa", "startkit"])("add auth in %s", async (template) => {
    const root = await scaffold(template);
    await fs.writeFile(path.join(root, ".env.example"), "PORT=3000\r\n");
    const origin = ["--origin", "https://app.example"];
    expect(await add(root, ["auth", "google", ...origin])).toEqual([]);
    // A checkout also converts the files that the first run generated.
    for (const file of await files(root)) {
      const content = await fs.readFile(file, "utf8");
      await fs.writeFile(file, content.replace(/\r?\n/g, "\r\n"));
    }
    expect(await add(root, ["auth", "apple", ...origin])).toEqual([]);
  });
});
