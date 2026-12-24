import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createDatabaseClient } from "../src/client";
import {
  createMigrationsApi,
  type MigrationEvent,
  type MigrationManifest,
} from "../src/migrations";
import { integer, table, text } from "../src/schema";
import { sqlite } from "../src/sqlite";
import { pause, settlesWithin } from "./fixtures/databases.fixture";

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

const INCREMENT = "UPDATE counter SET n = n + 1";
const SLOW = `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 20000000)
UPDATE counter SET n = n + 1 WHERE (SELECT count(*) FROM c) > 0`;

let directory: string;
const adapters: DatabaseAdapter[] = [];
const children: ChildProcess[] = [];

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(tmpdir(), "askr-orm-lock-"));
});
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.all(adapters.splice(0).map((adapter) => adapter.close?.()));
  await fs.rm(directory, { recursive: true, force: true });
});

function createDatabase(name: string, journal: "delete" | "wal" = "delete") {
  const file = path.join(directory, name);
  const database = new DatabaseSync(file);
  database.exec(`PRAGMA journal_mode = ${journal}`);
  database.exec("CREATE TABLE counter (n integer NOT NULL); INSERT INTO counter VALUES (0)");
  database.close();
  return file;
}

function read(file: string, sql: string) {
  const database = new DatabaseSync(file, { timeout: 5000 });
  try {
    return database.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    database.close();
  }
}
const count = (file: string) => read(file, "SELECT n FROM counter")[0]!.n;
const ledger = (file: string) => read(file, 'SELECT id, state FROM "_askr_migrations" ORDER BY id');

async function runner(file: string, migrations: MigrationManifest) {
  const adapter = await sqlite({ filename: file }).open();
  adapters.push(adapter);
  return { adapter, ...createMigrationsApi(adapter, migrations) };
}

function next(child: ChildProcess, type: string): Promise<Record<string, unknown>> {
  return settlesWithin(
    new Promise((resolve, reject) => {
      const receive = (message: Record<string, unknown>) => {
        if (message.type !== type) return;
        child.off("message", receive);
        resolve(message);
      };
      child.on("message", receive);
      child.once("exit", (code) => reject(new Error(`The runner exited with ${code}.`)));
    }),
    30_000,
  );
}

async function spawnRunner() {
  const child = fork(path.join(import.meta.dirname, "fixtures/sqlite-runner.fixture.ts"), [], {
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  children.push(child);
  await next(child, "ready");
  return child;
}

async function open(child: ChildProcess, file: string, migrations: MigrationManifest) {
  const opened = next(child, "open");
  child.send({ type: "open", file, manifest: migrations });
  await opened;
}

describe("SQLite migration runners", { timeout: 120_000 }, () => {
  it("applies each migration once across four processes, in 50 trials", async () => {
    const runners = await Promise.all([0, 1, 2, 3].map(spawnRunner));
    for (let trial = 0; trial < 50; trial += 1) {
      // Both journal modes, and migrations with and without a transaction.
      const file = createDatabase(`${trial}.sqlite`, trial % 2 ? "wal" : "delete");
      const migrations = manifest([INCREMENT, true], [INCREMENT, trial % 4 < 2]);
      await Promise.all(runners.map((child) => open(child, file, migrations)));
      const results = runners.map((child) => next(child, "done"));
      for (const child of runners) child.send({ type: "apply" });
      const done = await Promise.all(results);
      expect(done.filter((result) => result.error)).toEqual([]);
      expect(done.flatMap((result) => result.applied)).toEqual(["00", "01"]);
      expect(count(file), `trial ${trial}`).toBe(2);
    }
  });

  it.each([
    ["a transactional", true],
    ["a non-transactional", false],
  ])("handles a runner killed in the middle of %s migration", async (_name, transactional) => {
    const file = createDatabase("killed.sqlite");
    const migrations = manifest([SLOW, transactional]);
    const child = await spawnRunner();
    await open(child, file, migrations);
    const started = next(child, "started");
    child.send({ type: "apply" });
    await started;
    const survivor = (await runner(file, migrations)).apply();
    survivor.catch(() => undefined);
    // The runner says that it started just before it writes the entry that says so.
    if (!transactional)
      await vi.waitFor(() => expect(ledger(file)).toEqual([{ id: "00", state: "applying" }]), {
        timeout: 30_000,
      });
    await pause(200);
    child.kill("SIGKILL");
    if (transactional) {
      // SQLite rolled the dead runner's work back, so the next one does it.
      await expect(settlesWithin(survivor, 30_000)).resolves.toEqual({ applied: ["00"] });
      expect(count(file)).toBe(1);
    } else {
      // What a script without a transaction did is unknown, so it waits for `resolve`.
      await expect(settlesWithin(survivor, 30_000)).rejects.toThrow(/is applying/);
    }
  });

  it("reports the wait, honors a limit and an abort signal, and then applies", async () => {
    const file = createDatabase("waiting.sqlite");
    const migrations = manifest([INCREMENT, true]);
    const holder = await runner(file, migrations);
    const waiter = await runner(file, migrations);
    const events: MigrationEvent[] = [];
    await holder.adapter.migrationLock!(async () => {
      await expect(
        settlesWithin(waiter.apply({ lockTimeoutMs: 200, onEvent: (event) => events.push(event) })),
      ).rejects.toMatchObject({ category: "timeout", message: expect.stringMatching(/200 ms/) });
      expect(events).toEqual([{ type: "lock-waiting", durationMs: expect.any(Number) }]);
      const controller = new AbortController();
      const waiting = waiter.apply({ signal: controller.signal });
      const rejected = expect(settlesWithin(waiting)).rejects.toMatchObject({
        category: "cancellation",
      });
      await pause(100);
      controller.abort();
      await rejected;
    });
    await expect(settlesWithin(waiter.apply())).resolves.toEqual({ applied: ["00"] });
    expect(count(file)).toBe(1);
  });

  it("waits for an application write instead of failing", async () => {
    const file = createDatabase("busy.sqlite");
    const migrating = await runner(file, manifest([INCREMENT, true]));
    const writer = fork(
      path.join(import.meta.dirname, "fixtures/sqlite-writer.fixture.ts"),
      [file],
      {
        execArgv: ["--import", "tsx"],
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      },
    );
    children.push(writer);
    await next(writer, "writing");
    await expect(settlesWithin(migrating.apply(), 15_000)).resolves.toEqual({ applied: ["00"] });
    expect(count(file)).toBe(2);
  });

  it.each(["delete", "wal"] as const)(
    "waits for another process's write in a transaction and a migration (%s journal)",
    async (journal) => {
      const file = createDatabase(`waits-${journal}.sqlite`, journal);
      const migrating = await runner(file, manifest([INCREMENT, true]));
      const { adapter } = migrating;
      await adapter.execute({ text: "PRAGMA busy_timeout = 5000", values: [] });
      const writing = async () => {
        const writer = fork(
          path.join(import.meta.dirname, "fixtures/sqlite-writer.fixture.ts"),
          [file],
          {
            execArgv: ["--import", "tsx"],
            stdio: ["ignore", "inherit", "inherit", "ipc"],
          },
        );
        children.push(writer);
        await next(writer, "writing");
      };
      const increment = (tx: DatabaseAdapter) => tx.execute({ text: INCREMENT, values: [] });
      const writes: (() => Promise<unknown>)[] = [
        () => adapter.transaction(increment),
        () =>
          adapter.transaction(async (tx) => {
            await tx.transaction(async () => undefined, { readOnly: true });
            await increment(tx);
          }),
        () => migrating.apply(),
      ];
      for (const write of writes) {
        await writing();
        await settlesWithin(write(), 15_000);
      }
      // Each of the three writers and each of the three writes added one.
      expect(count(file)).toBe(6);
    },
  );

  it.each(["delete", "wal"] as const)(
    "waits for another process's write in a bulk write that reads a column default (%s journal)",
    async (journal) => {
      const file = createDatabase(`defaults-${journal}.sqlite`, journal);
      const adapter = await sqlite({ filename: file }).open();
      adapters.push(adapter);
      const run = (text: string) => adapter.execute({ text, values: [] });
      await run("CREATE TABLE items (id integer primary key, label text DEFAULT 'none')");
      await run("PRAGMA busy_timeout = 5000");
      const db = createDatabaseClient(
        { items: table("items", { id: integer().primaryKey(), label: text().default("'none'") }) },
        adapter,
      );
      // A row that sets nothing, then one that does, need two statements and a transaction.
      for (const write of [
        () => db.items.upsertMany([{}, { label: "a" }]),
        () => db.items.insertMany([{}, { label: "b" }]),
      ]) {
        const writer = fork(
          path.join(import.meta.dirname, "fixtures/sqlite-writer.fixture.ts"),
          [file],
          { execArgv: ["--import", "tsx"], stdio: ["ignore", "inherit", "inherit", "ipc"] },
        );
        children.push(writer);
        await next(writer, "writing");
        await expect(settlesWithin(write(), 15_000)).resolves.toEqual({ rowsAffected: 2 });
      }
      await expect(run("SELECT label FROM items ORDER BY id")).resolves.toMatchObject({
        rows: [{ label: "none" }, { label: "a" }, { label: "none" }, { label: "b" }],
      });
    },
  );

  it("never runs a migration that is already recorded as applied", async () => {
    const file = createDatabase("recorded.sqlite");
    const migrations = manifest([INCREMENT, true], [INCREMENT, false]);
    await (await runner(file, migrations)).apply();
    // A runner that does not take the lock recorded these between another's plan and its work.
    const late = await runner(file, migrations);
    const stale = createMigrationsApi(
      {
        ...wrap(late.adapter),
        migrationLock: (callback) => {
          let planned = false;
          return late.adapter.migrationLock!((session) =>
            callback({
              ...wrap(session),
              execute: async (query, options) => {
                const result = await session.execute(query, options);
                if (planned || !query.text.startsWith('SELECT "id"')) return result as never;
                planned = true;
                return { rows: [], rowCount: 0 };
              },
            }),
          );
        },
      },
      migrations,
    );
    await expect(stale.apply()).resolves.toEqual({ applied: [] });
    expect(count(file)).toBe(2);
    expect(ledger(file)).toEqual([
      { id: "00", state: "applied" },
      { id: "01", state: "applied" },
    ]);
  });

  it("records a failed non-transactional migration and leaves the connection clean", async () => {
    const file = createDatabase("failed.sqlite");
    const failing = await runner(
      file,
      manifest([
        `PRAGMA foreign_keys = OFF; BEGIN; ${INCREMENT}; SELECT * FROM missing; COMMIT`,
        false,
      ]),
    );
    await expect(failing.apply()).rejects.toThrow(/missing/);
    expect(ledger(file)).toEqual([{ id: "00", state: "failed" }]);
    expect(count(file)).toBe(0);
    await expect(
      failing.adapter.execute({ text: "PRAGMA foreign_keys", values: [] }),
    ).resolves.toMatchObject({ rows: [{ foreign_keys: 1 }] });
  });

  it("rejects a non-transactional migration that leaves a transaction open", async () => {
    const file = createDatabase("open.sqlite");
    const migrations = await runner(file, manifest([`BEGIN; ${INCREMENT}`, false]));
    await expect(migrations.apply()).rejects.toThrow(/transaction open/);
    expect(ledger(file)).toEqual([{ id: "00", state: "failed" }]);
    expect(count(file)).toBe(0);
  });

  it("applies to an in-memory database without a lock file", async () => {
    const migrations = await runner(":memory:", manifest(["CREATE TABLE t (id integer)", true]));
    await expect(migrations.apply()).resolves.toEqual({ applied: ["00"] });
    expect(await fs.readdir(process.cwd())).not.toContain(":memory:.migration-lock");
  });
});

/** The adapter's methods, callable from a copy of it. */
function wrap(adapter: DatabaseAdapter): DatabaseAdapter {
  return {
    execute: (query, options) => adapter.execute(query, options),
    executeScript: (sql, options) => adapter.executeScript!(sql, options),
    transaction: (callback, options) => adapter.transaction(callback, options),
  };
}
