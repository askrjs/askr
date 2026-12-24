import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { runDocsCli } from "../src/bin/docs";

const roots: string[] = [];

function io() {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    value: {
      log: (...values: unknown[]) => logs.push(values.join(" ")),
      error: (...values: unknown[]) => errors.push(values.join(" ")),
    },
    logs,
    errors,
  };
}

async function fixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-bin-docs-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "dist"));
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "@fixture/docs", exports: { ".": { types: "./dist/index.d.ts" } } }),
  );
  await fs.writeFile(
    path.join(root, "dist/index.d.ts"),
    "/** A documented value. */\nexport declare const value: string;\n",
  );
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("docs CLI entry", () => {
  it("should expose help and reject unknown subcommands", async () => {
    const help = io();
    await expect(runDocsCli(["--help"], help.value)).resolves.toBe(0);
    expect(help.logs.join("\n")).toContain("askr docs check|snapshot");

    const unknown = io();
    await expect(runDocsCli(["unknown"], unknown.value)).resolves.toBe(1);
    expect(unknown.errors).toEqual(["Unknown docs command: unknown"]);
  });

  it(
    "should emit deterministic JSON and write an explicit snapshot",
    { timeout: 30_000 },
    async () => {
      const root = await fixture();
      const checked = io();
      await expect(runDocsCli(["check", "--root", root, "--json"], checked.value)).resolves.toBe(0);
      expect(JSON.parse(checked.logs[0]!)).toEqual([]);

      const snapshot = io();
      await expect(
        runDocsCli(
          ["snapshot", `--root=${root}`, "--output", "audit/docs.json", "--json"],
          snapshot.value,
        ),
      ).resolves.toBe(0);
      expect(JSON.parse(snapshot.logs[0]!)).toMatchObject({ symbols: 1, diagnostics: 0 });
      await expect(fs.readFile(path.join(root, "audit/docs.json"), "utf8")).resolves.toContain(
        '"name": "value"',
      );
    },
  );

  it("should report inspection failures in human and JSON modes", async () => {
    const missing = path.join(os.tmpdir(), `askr-missing-docs-${process.pid}`);
    const human = io();
    await expect(runDocsCli(["check", "--root", missing], human.value)).resolves.toBe(1);
    expect(human.errors.join("\n")).toContain("Documentation check failed:");

    const json = io();
    await expect(runDocsCli(["check", `--root=${missing}`, "--json"], json.value)).resolves.toBe(1);
    expect(JSON.parse(json.logs[0]!)).toMatchObject({ error: expect.any(String) });
  });

  it("should fail and say what to do when there is no declaration to read", async () => {
    const root = await fixture();
    await fs.rm(path.join(root, "dist"), { recursive: true });
    for (const command of ["check", "snapshot"]) {
      const run = io();
      await expect(runDocsCli([command, "--root", root], run.value)).resolves.toBe(1);
      expect(run.errors.join("\n")).toContain("./dist/index.d.ts");
      expect(run.errors.join("\n")).toContain("Build the package");
    }
    await expect(fs.stat(path.join(root, "docs"))).rejects.toThrow();
  });

  it("should read the types field of a package without exports", { timeout: 30_000 }, async () => {
    const root = await fixture();
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "@fixture/docs", types: "types/api.d.ts" }),
    );
    await fs.mkdir(path.join(root, "types"));
    await fs.writeFile(path.join(root, "types/api.d.ts"), "export declare const b: string;\n");

    const run = io();
    await expect(runDocsCli(["check", "--root", root], run.value)).resolves.toBe(1);
    expect(run.errors.join("\n")).toContain("b (types/api.d.ts): missing summary");
  });

  it.each([
    ["an exports string beside types", { exports: "./dist/index.js", types: "./types/api.d.ts" }],
    [
      "import conditions beside types",
      { exports: { ".": { import: "./lib/x.js" } }, types: "types/api.d.ts" },
    ],
    ["a JavaScript file beside its declaration", { exports: "./types/api.js" }],
    ["types without an extension", { types: "types/api" }],
    ["types that name a directory", { types: "./types" }],
    ["types that name the JavaScript file", { typings: "types/api.js" }],
  ])("should find the declaration of %s", { timeout: 30_000 }, async (_case, manifest) => {
    const root = await fixture();
    await fs.rm(path.join(root, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "@fixture/docs", ...manifest }),
    );
    await fs.mkdir(path.join(root, "types"));
    for (const name of ["api.d.ts", "index.d.ts"])
      await fs.writeFile(path.join(root, "types", name), "export declare const b: string;\n");

    const run = io();
    await expect(runDocsCli(["check", "--root", root], run.value)).resolves.toBe(1);
    expect(run.errors.join("\n")).toMatch(/b \(types\/(api|index)\.d\.ts\): missing summary/);
  });
});
