import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

// Output larger than a pipe's buffer is only delivered if the process outlives
// the write, so these run the real entry point as a child and read it slowly.

const repository = fileURLToPath(new URL("../", import.meta.url));
const entry = path.join(repository, "src/bin/cli.ts");
const exitModule = pathToFileURL(path.join(repository, "src/bin/exit.ts")).href;
const symbols = 2_000;
let root = "";

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-output-"));
  await fs.mkdir(path.join(root, "dist"));
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "big", exports: { ".": { types: "./dist/index.d.ts" } } }),
  );
  await fs.writeFile(
    path.join(root, "dist/index.d.ts"),
    Array.from({ length: symbols }, (_, index) => `export declare const v${index}: string;\n`).join(
      "",
    ),
  );
  // Database tooling that writes a large report and leaves a handle open.
  const orm = path.join(root, "node_modules/@askrjs/orm");
  await fs.mkdir(orm, { recursive: true });
  await fs.writeFile(
    path.join(orm, "package.json"),
    JSON.stringify({
      type: "module",
      exports: { "./tooling": "./tooling.js", "./package.json": "./package.json" },
    }),
  );
  await fs.writeFile(
    path.join(orm, "tooling.js"),
    `export async function runDatabaseCli(args, { io }) {
  setInterval(() => {}, 1_000);
  io.log("x".repeat(500_000));
  if (args[0] === "status") throw new Error("Tooling failed.");
  return 3;
}
`,
  );
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

interface Result {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

interface ReadOptions {
  delayMs?: number;
  close?: "stdout" | "stderr";
  /** Piped to standard input, which is otherwise closed. */
  input?: string;
}

const runCli = (args: string[], options?: ReadOptions) => run([entry, ...args], options);

/** Runs Node with TypeScript support, leaving its pipes unread for a while or closing one early. */
function run(args: string[], options: ReadOptions = {}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), ...args], {
      cwd: root,
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      timeout: 90_000,
      killSignal: "SIGKILL",
    });
    child.stdin?.end(options.input);
    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const) {
      const stream = child[name]!;
      if (options.close === name) {
        stream.destroy();
        continue;
      }
      stream.setEncoding("utf8");
      // A paused stream stops draining the pipe, so the child has to wait for it.
      stream.on("data", (chunk: string) => (output[name] += chunk));
      if (options.delayMs) {
        stream.pause();
        setTimeout(() => stream.resume(), options.delayMs);
      }
    }
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal, ...output }));
  });
}

describe("output through a pipe", { timeout: 120_000 }, () => {
  const check = ["docs", "check", "--root", ".", "--json"];

  test("delivers large JSON to a slow reader with the command's exit code", async () => {
    const result = await runCli(check, { delayMs: 1_500 });
    expect(JSON.parse(result.stdout)).toHaveLength(symbols);
    expect(result).toMatchObject({ code: 1, signal: null, stderr: "" });
  });

  test("delivers large diagnostics on stderr", async () => {
    const command = "x".repeat(100_000);
    const result = await runCli([command], { delayMs: 1_500 });
    expect(result.stderr).toContain(`Unknown command: ${command}\n`);
    expect(result.stderr).toContain("askr --help");
    expect(result.code).toBe(1);
  });

  test("exits when a command leaves a handle open", async () => {
    const result = await runCli(["database", "validate"], { delayMs: 500 });
    expect(result.stdout).toHaveLength(500_001);
    expect(result).toMatchObject({ code: 3, signal: null });
  });

  test("reports a failing database command after its output", async () => {
    const result = await runCli(["database", "status"], { delayMs: 500 });
    expect(result.stdout).toHaveLength(500_001);
    expect(result).toMatchObject({ code: 1, signal: null, stderr: "Tooling failed.\n" });
  });

  test("delivers the output of a command that throws, then the error", async () => {
    const script = `
      import { runAndExit } from ${JSON.stringify(exitModule)};
      await runAndExit(async () => {
        console.log("x".repeat(500_000));
        throw new Error("Unexpected failure.");
      });
    `;
    const result = await run(["--input-type=module", "--eval", script], { delayMs: 500 });
    expect(result.stdout).toHaveLength(500_001);
    expect(result.stderr).toContain("Unexpected failure.");
    expect(result).toMatchObject({ code: 1, signal: null });
  });

  test("exits quietly when the reader of stdout goes away", async () => {
    const result = await runCli(check, { close: "stdout" });
    expect(result).toMatchObject({ code: 1, signal: null, stderr: "" });
  });

  test("exits when the reader of stderr goes away", async () => {
    const result = await runCli(["x".repeat(100_000)], { close: "stderr" });
    expect(result).toMatchObject({ code: 1, signal: null });
  });
});

describe("create without answers", { timeout: 120_000 }, () => {
  // Standard input is closed, as with `< /dev/null`.
  test.each([
    [["create"], "askr create [template] <name>"],
    [["create", "minimal"], "askr create minimal <name>"],
  ])("fails and names the missing arguments for %j", async (args, usage) => {
    const before = await fs.readdir(root);
    const result = await runCli(args);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(usage);
    expect(await fs.readdir(root)).toEqual(before);
  });

  test("keeps an answered template in the command it suggests", async () => {
    const result = await runCli(["create"], { input: "spa\n" });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("askr create spa <name>");
  });

  test.each([
    ["both answers piped at once", ["create"], "spa\npiped-both\n", "piped-both"],
    ["a last line without a newline", ["create", "spa"], "piped-bare", "piped-bare"],
  ])("accepts %s", async (_name, args, input, app) => {
    const result = await runCli([...args, "--no-install"], { input });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    await fs.access(path.join(root, app, "package.json"));
    await fs.rm(path.join(root, app), { recursive: true, force: true });
  });
});
