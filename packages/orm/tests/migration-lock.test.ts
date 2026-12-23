import { spawn } from "node:child_process";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createMigrationsApi, type MigrationManifest } from "../src/migrations";
import { postgres } from "../src/postgres";
import { runDatabaseCli } from "../src/tooling-impl";
import { pause, settlesWithin } from "./fixtures/databases.fixture";
import { sqliteProject } from "./fixtures/sqlite-project.fixture";

const url = process.env.ASKR_ORM_TEST_DATABASE_URL;

/** A chain of migrations, each with its SQL and whether it runs in a transaction. */
function manifest(...entries: [sql: string, transactional: boolean][]): MigrationManifest {
  return {
    migrations: entries.map(([sql, transactional], index) => ({
      id: `0${index}`,
      parent: index === 0 ? null : `0${index - 1}`,
      checksum: sql,
      sql,
      transactional,
    })),
  };
}

const concurrentIndex = manifest(["CREATE INDEX CONCURRENTLY items_value ON items (value)", false]);
const insertion = manifest(["SELECT pg_sleep(0.3); INSERT INTO items (value) VALUES (1)", true]);

(url ? describe : describe.skip)("PostgreSQL migration runners", { timeout: 30_000 }, () => {
  // A database of its own: the ledger and the lock are shared by everything using one.
  const name = `askr_orm_lock_${process.pid}`;
  const target = (() => {
    const value = new URL(url ?? "postgres://unused");
    value.pathname = `/${name}`;
    return value.href;
  })();
  const adapters: DatabaseAdapter[] = [];
  let observer: Client;

  async function connect(connectionString: string) {
    const client = new Client({ connectionString });
    await client.connect();
    return client;
  }
  async function administer(sql: string) {
    const client = await connect(url!);
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  }
  async function runner(migrations: MigrationManifest) {
    const adapter = await postgres({ url: target }).open();
    adapters.push(adapter);
    return createMigrationsApi(adapter, migrations);
  }
  async function until(sql: string) {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      if ((await observer.query(sql)).rows.length > 0) return;
      await pause(10);
    }
    throw new Error(`Never true: ${sql}`);
  }
  const indexIsValid = async () =>
    (
      await observer.query(
        "SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = to_regclass('items_value')",
      )
    ).rows;
  const items = async () =>
    (await observer.query("SELECT count(*)::integer AS count FROM items")).rows[0].count;
  const building =
    "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND query LIKE '%CREATE INDEX CONCURRENTLY%' AND wait_event_type = 'Lock'";

  beforeAll(async () => {
    await administer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await administer(`CREATE DATABASE ${name}`);
  });
  afterAll(async () => {
    await administer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });
  beforeEach(async () => {
    observer = await connect(target);
    await observer.query(
      "DROP SCHEMA public CASCADE; CREATE SCHEMA public; CREATE TABLE items (id serial PRIMARY KEY, value integer)",
    );
    return async () => {
      await observer.end();
      await Promise.all(adapters.splice(0).map((adapter) => adapter.close?.()));
    };
  });

  it("lets two runners build one concurrent index", async () => {
    for (let round = 0; round < 3; round += 1) {
      await observer.query(
        'DROP INDEX IF EXISTS items_value; DROP TABLE IF EXISTS "_askr_migrations"',
      );
      const runners = [await runner(concurrentIndex), await runner(concurrentIndex)];
      const results = await settlesWithin(
        Promise.all(runners.map((migrations) => migrations.apply())),
        20_000,
      );
      expect(results.map((result) => result.applied).flat()).toEqual(["00"]);
      expect(await indexIsValid()).toEqual([{ valid: true }]);
    }
  });

  it("keeps the index build alive behind an open write transaction", async () => {
    const writer = await connect(target);
    try {
      await writer.query("BEGIN; INSERT INTO items (value) VALUES (1)");
      const first = (await runner(concurrentIndex)).apply();
      await until(building);
      const second = (await runner(concurrentIndex)).apply();
      // Long enough for the second runner to be waiting and for deadlock detection to run.
      await pause(1500);
      await writer.query("COMMIT");
      await expect(settlesWithin(Promise.all([first, second]), 20_000)).resolves.toEqual([
        { applied: ["00"] },
        { applied: [] },
      ]);
      expect(await indexIsValid()).toEqual([{ valid: true }]);
    } finally {
      await writer.end();
    }
  });

  it("holds no snapshot while it waits for the lock", async () => {
    const holder = await postgres({ url: target }).open();
    adapters.push(holder);
    let waiting!: Promise<unknown>;
    await holder.migrationLock!(async () => {
      waiting = (await runner(manifest())).apply();
      await pause(300);
      // An index build waits for every older snapshot in the database.
      await observer.query("SET statement_timeout = '5s'");
      await observer.query("CREATE INDEX CONCURRENTLY items_value ON items (value)");
    });
    await settlesWithin(waiting);
    expect(await indexIsValid()).toEqual([{ valid: true }]);
  });

  it("stops waiting when aborted and leaves the lock usable", async () => {
    const holder = await postgres({ url: target }).open();
    adapters.push(holder);
    const controller = new AbortController();
    await holder.migrationLock!(async () => {
      const waiting = (await runner(insertion)).apply({ signal: controller.signal });
      const rejected = expect(settlesWithin(waiting)).rejects.toMatchObject({
        category: "cancellation",
      });
      await pause(200);
      controller.abort();
      await rejected;
    });
    expect(await settlesWithin((await runner(insertion)).apply())).toEqual({ applied: ["00"] });
    expect(await items()).toBe(1);
  });

  it("applies an ordinary migration once with many runners", async () => {
    const runners = await Promise.all(Array.from({ length: 8 }, () => runner(insertion)));
    const results = await settlesWithin(
      Promise.all(runners.map((migrations) => migrations.apply())),
      20_000,
    );
    expect(results.map((result) => result.applied).flat()).toEqual(["00"]);
    expect(await items()).toBe(1);
  });

  it.each([
    ["holds the lock", "hold"],
    ["is in the middle of a migration", "apply"],
  ])("applies once after a runner that %s is killed", async (_name, mode) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        path.join(import.meta.dirname, "fixtures/migration-runner.fixture.ts"),
        target,
        JSON.stringify(insertion),
        mode,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await settlesWithin(
        new Promise((resolve, reject) => {
          child.stdout.once("data", resolve);
          child.once("exit", (code) => reject(new Error(`The runner exited with ${code}.`)));
        }),
        15_000,
      );
      const survivor = (await runner(insertion)).apply();
      await pause(50);
      child.kill("SIGKILL");
      expect(await settlesWithin(survivor, 15_000)).toEqual({ applied: ["00"] });
      expect(await items()).toBe(1);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("lets several CLI applies meet during a concurrent index build", async () => {
    const project = await sqliteProject({ url: target, shadowUrl: `${target}_unused` });
    const apply = async () => {
      const output: string[] = [];
      const io = {
        log: (value: unknown = "") => output.push(String(value)),
        error: (value: unknown = "") => output.push(String(value)),
      };
      const args = ["migration", "apply", "--database", "default", "--yes"];
      return { code: await runDatabaseCli(args, { cwd: project.root, io }), output };
    };
    const writer = await connect(target);
    try {
      await project.define("export default defineDatabase({ driver, tables: {} });");
      await project.write("CREATE INDEX CONCURRENTLY items_value ON items (value)", false);
      await writer.query("BEGIN; INSERT INTO items (value) VALUES (1)");
      const first = apply();
      await until(building);
      const second = apply();
      await pause(1500);
      await writer.query("COMMIT");
      for (const result of await settlesWithin(Promise.all([first, second]), 20_000))
        expect(result.code, result.output.join("\n")).toBe(0);
      expect(await indexIsValid()).toEqual([{ valid: true }]);

      // Without a ledger yet, concurrent runners must not collide while creating it.
      await observer.query('DROP INDEX items_value; DROP TABLE "_askr_migrations"');
      for (const result of await Promise.all([apply(), apply(), apply(), apply()]))
        expect(result.code, result.output.join("\n")).toBe(0);
    } finally {
      await writer.end();
      await project.remove();
    }
  });
});
