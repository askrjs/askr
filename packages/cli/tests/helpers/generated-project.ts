import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const modules = path.resolve(import.meta.dirname, "../../../../node_modules");

/** A temporary directory whose projects resolve the built workspace packages. */
export async function createWorkspaceRoot(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await fs.symlink(modules, path.join(root, "node_modules"), "junction");
  return root;
}

async function run(script: string, args: string[], cwd: string): Promise<void> {
  // The test runner's own settings would change what the project builds.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(NODE_ENV$|VITEST|VITE_)/.test(name)),
  );
  try {
    await execFileAsync(process.execPath, [path.join(modules, script), ...args], {
      cwd,
      env: { ...env, NO_COLOR: "1" },
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    throw new Error(`${script} ${args.join(" ")} failed:\n${stdout}\n${stderr}`, { cause: error });
  }
}

/** The same steps as a generated project's `check` script. */
export async function checkProject(project: string): Promise<void> {
  const vp = "vite-plus/bin/vp";
  const exists = (file: string) =>
    fs.access(path.join(project, file)).then(
      () => true,
      () => false,
    );
  await run("@typescript/native/bin/tsc", ["--noEmit"], project);
  await run(vp, ["lint", "--deny-warnings"], project);
  const config = (await exists("vitest.config.ts")) ? ["-c", "./vitest.config.ts"] : [];
  await run(vp, ["test", "run", ...config], project);
  await run(vp, ["build"], project);
  if (await exists("server.ts"))
    await run(vp, ["build", "--ssr", "server.ts", "--outDir", "dist/server"], project);
}
