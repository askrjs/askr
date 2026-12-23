import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { defineDatabase, type MigrationsApi } from "../src/index";
import { postgres } from "../src/postgres";
import { sqlite } from "../src/sqlite";
import { runDatabaseCli } from "../src/tooling-impl";

const VARIABLES = ["DATABASE_URL", "DATABASE_SHADOW_URL", "DATABASE_PATH"] as const;
const saved = new Map<string, string | undefined>();
const directories: string[] = [];
/** Nothing listens here, so reaching it proves that no other setting was needed first. */
const UNREACHABLE = "postgres://postgres@127.0.0.1:1/askr";

beforeEach(() => {
  for (const name of VARIABLES) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
});

afterEach(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await Promise.all(
    directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

async function project(driver: "postgres" | "sqlite") {
  const root = await fs.mkdtemp(path.join(path.resolve(import.meta.dirname, ".."), ".orm-lazy-"));
  directories.push(root);
  await fs.mkdir(path.join(root, "database"));
  await fs.writeFile(
    path.join(root, "database", "index.ts"),
    `import { defineDatabase } from "../../src/index.ts";
import { ${driver} } from "../../src/${driver}.ts";
export default defineDatabase({ driver: ${driver}(), tables: {} });
`,
  );
  const messages: string[] = [];
  const io = {
    log: (value: unknown = "") => messages.push(String(value)),
    error: (value: unknown = "") => messages.push(String(value)),
  };
  return {
    root,
    async run(...args: string[]) {
      messages.length = 0;
      const code = await runDatabaseCli(args, { cwd: root, io });
      return { code, output: messages.join("\n") };
    },
  };
}

describe("database configuration is read on first use", () => {
  it("defines a database with no environment variable set", async () => {
    const database = defineDatabase({ driver: postgres(), tables: {} });
    await expect(database.open()).rejects.toThrow(/DATABASE_URL/);
    const local = defineDatabase({ driver: sqlite(), tables: {} });
    await expect(local.open()).rejects.toThrow(/DATABASE_PATH/);
  });

  it("needs only the target URL to open and query the application database", async () => {
    process.env.DATABASE_URL = UNREACHABLE;
    const db = await defineDatabase({ driver: postgres(), tables: {} }).open();
    try {
      await expect((db.migrations as MigrationsApi).plan()).rejects.toThrow(/ECONNREFUSED/);
    } finally {
      await db.close();
    }
  });

  it("reads the SQLite path at first use and then keeps it", async () => {
    const root = (await project("sqlite")).root;
    const database = defineDatabase({ driver: sqlite(), tables: {} });
    process.env.DATABASE_PATH = path.join(root, "first.sqlite");
    expect(database.targetIdentity).toBe(path.join(root, "first.sqlite"));
    process.env.DATABASE_PATH = path.join(root, "second.sqlite");
    const db = await database.open();
    await db.close();
    expect(database.targetIdentity).toBe(path.join(root, "first.sqlite"));
    expect(await fs.readdir(root)).toContain("first.sqlite");
    expect(await fs.readdir(root)).not.toContain("second.sqlite");
  });

  it("does not call a URL function until something needs it", async () => {
    const calls: string[] = [];
    const database = defineDatabase({
      driver: postgres({
        url: () => (calls.push("target"), UNREACHABLE),
        shadowUrl: () => {
          calls.push("shadow");
          throw new Error("shadow secret is unavailable");
        },
      }),
      tables: {},
    });
    expect(calls).toEqual([]);
    const db = await database.open();
    await db.close();
    expect(calls).toEqual(["target"]);
    await expect(database.scratch()).rejects.toThrow(/shadow secret is unavailable/);
  });

  it("runs migration commands without a shadow URL", async () => {
    process.env.DATABASE_URL = UNREACHABLE;
    const { run } = await project("postgres");
    for (const command of ["status", "plan", "apply"]) {
      const result = await run("migration", command, "--database", "default", "--yes");
      expect(result.code).toBe(1);
      expect(result.output).toMatch(/ECONNREFUSED/);
      expect(result.output).not.toMatch(/SHADOW/);
    }
  }, 30_000);

  it("names the missing variable and its use when a command needs the shadow database", async () => {
    process.env.DATABASE_URL = UNREACHABLE;
    const { run } = await project("postgres");
    for (const args of [
      ["generate"],
      ["validate"],
      ["migration", "create", "--database", "default"],
    ]) {
      const result = await run(...args);
      expect(result.code).toBe(1);
      expect(result.output).toMatch(/DATABASE_SHADOW_URL/);
      expect(result.output).toMatch(/disposable database/);
    }
  }, 30_000);

  it("generates and validates SQLite artifacts without DATABASE_PATH", async () => {
    const { run } = await project("sqlite");
    expect(await run("generate")).toMatchObject({ code: 0 });
    expect(await run("validate")).toMatchObject({ code: 0 });
    const status = await run("migration", "status", "--database", "default");
    expect(status.code).toBe(1);
    expect(status.output).toMatch(/DATABASE_PATH/);
  }, 30_000);
});
