import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { loadOrmTooling, runDatabaseCommand } from "../src/bin/database";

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

type Loader = typeof loadOrmTooling;

describe("database command routing", () => {
  it("should name the exact public ORM install command when tooling is missing", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-missing-orm-"));
    try {
      await fs.writeFile(
        path.join(root, "package.json"),
        `${JSON.stringify({ name: "missing-orm", private: true, type: "module" })}\n`,
      );
      await expect(loadOrmTooling(root)).rejects.toThrow("npm install @askrjs/orm");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("should forward all semantics to the project-installed ORM tooling", async () => {
    const output = io();
    const runDatabaseCli = vi.fn(async () => 0);
    const loader: Loader = vi.fn(async () => ({ runDatabaseCli }));

    await expect(
      runDatabaseCommand(
        ["migration", "plan", "--database", "accounts"],
        output.value,
        "/project",
        loader,
      ),
    ).resolves.toBe(0);
    expect(loader).toHaveBeenCalledWith("/project");
    expect(runDatabaseCli).toHaveBeenCalledWith(["migration", "plan", "--database", "accounts"], {
      cwd: "/project",
      io: output.value,
    });
  });

  it("should report a focused install error when tooling is unavailable", async () => {
    const output = io();
    const loader: Loader = vi.fn(async () => {
      throw new Error("missing");
    });
    expect(await runDatabaseCommand(["validate"], output.value, "/project", loader)).toBe(1);
    expect(output.errors).toEqual(["missing"]);
  });
});
