import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { packWorkspace } from "../../../../tooling/pack.ts";

const execFileAsync = promisify(execFile);

export function packDependency(name: "askr" | "cli" | "orm", destination: string): string {
  const workspace = path.resolve(import.meta.dirname, "../../..", name);
  return `file:./${packWorkspace(workspace, destination).filename}`;
}

export async function run(command: string, args: string[], cwd: string): Promise<string> {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd,
    env: { ...process.env, NO_COLOR: "1" },
    maxBuffer: 20 * 1024 * 1024,
  });
  if (stderr) process.stderr.write(stderr);
  return stdout;
}
