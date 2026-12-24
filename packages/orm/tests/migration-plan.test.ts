import { afterAll, afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createMigrationsApi, type MigrationManifest } from "../src/migrations";
import { postgres } from "../src/postgres";
import { sqlite } from "../src/sqlite";
import { postgresUrl, scratchDatabases } from "./fixtures/postgres-scratch.fixture";

const manifest: MigrationManifest = {
  migrations: [
    {
      id: "01",
      parent: null,
      checksum: "items",
      transactional: true,
      sql: "CREATE TABLE items (id integer PRIMARY KEY)",
    },
  ],
};

const run = async (adapter: DatabaseAdapter, text: string) =>
  (await adapter.execute({ text, values: [] })).rows;

describe("planning a SQLite database without a ledger", () => {
  it("reports every migration as pending and writes nothing", async () => {
    const adapter = await sqlite({ filename: ":memory:" }).open();
    try {
      const migrations = createMigrationsApi(adapter, manifest);
      await expect(migrations.plan()).resolves.toMatchObject({
        applied: [],
        pending: [{ id: "01" }],
      });
      await expect(migrations.resolve("01", "applied")).rejects.toThrow(/not in a failed/);
      await expect(run(adapter, "SELECT name FROM sqlite_schema")).resolves.toEqual([]);
      await migrations.apply();
      await expect(migrations.plan()).resolves.toMatchObject({ applied: [{ id: "01" }] });
    } finally {
      await adapter.close?.();
    }
  });
});

(postgresUrl ? describe : describe.skip)("planning a PostgreSQL database without a ledger", () => {
  const databases = scratchDatabases("plan");
  const adapters: DatabaseAdapter[] = [];

  const open = async () => {
    const adapter = await postgres({ url: databases.url }).open();
    adapters.push(adapter);
    return adapter;
  };
  beforeEach(() => databases.reset());
  afterEach(() => Promise.all(adapters.splice(0).map((adapter) => adapter.close?.())));
  afterAll(() => databases.drop());

  it("reports every migration as pending and writes nothing", async () => {
    const adapter = await open();
    const migrations = createMigrationsApi(adapter, manifest);
    await expect(migrations.plan()).resolves.toMatchObject({
      applied: [],
      pending: [{ id: "01" }],
    });
    await expect(run(adapter, "SELECT to_regclass('_askr_migrations') AS ledger")).resolves.toEqual(
      [{ ledger: null }],
    );
  });

  it("lets several processes plan and apply at once", async () => {
    const runners = await Promise.all(Array.from({ length: 4 }, open));
    // Each has a connection ready, so that they reach the server together.
    await Promise.all(runners.map((adapter) => run(adapter, "SELECT 1")));
    const apis = runners.map((adapter) => createMigrationsApi(adapter, manifest));
    for (const plan of await Promise.all(apis.map((api) => api.plan())))
      expect(plan.pending).toHaveLength(1);
    const results = await Promise.all(apis.map((api) => api.apply()));
    expect(results.flatMap((result) => result.applied)).toEqual(["01"]);
  });

  it("reads the ledger of the schema that applying writes to", async () => {
    const adapter = await open();
    await createMigrationsApi(adapter, manifest).apply();
    await run(adapter, "CREATE SCHEMA tenant");
    const tenant = await postgres({
      url: databases.url,
      pool: { options: "-c search_path=tenant,public" },
    }).open();
    adapters.push(tenant);
    await expect(createMigrationsApi(tenant, manifest).plan()).resolves.toMatchObject({
      applied: [],
    });
  });
});

(postgresUrl ? describe : describe.skip)("settings on pooled PostgreSQL connections", () => {
  const databases = scratchDatabases("session");
  const role = `askr_orm_app_${process.pid}`;
  const adapters: DatabaseAdapter[] = [];

  /** One connection, so that the next statement gets the one that was used before. */
  const open = async (pool: object = {}) => {
    const adapter = await postgres({ url: databases.url, pool: { max: 1, ...pool } }).open();
    adapters.push(adapter);
    return adapter;
  };
  const settings = (adapter: DatabaseAdapter) =>
    run(
      adapter,
      "SELECT current_user AS role, current_setting('search_path') AS path, current_setting('statement_timeout') AS timeout",
    );

  beforeEach(async () => {
    await databases.reset();
    const admin = await open();
    await run(admin, `DROP ROLE IF EXISTS ${role}`);
    await run(admin, `CREATE ROLE ${role}`);
    await run(admin, `GRANT CREATE ON SCHEMA public TO ${role}`);
  });
  afterEach(() => Promise.all(adapters.splice(0).map((adapter) => adapter.close?.())));
  afterAll(async () => {
    await databases.reset();
    await run(await open(), `DROP ROLE IF EXISTS ${role}`);
    await Promise.all(adapters.splice(0).map((adapter) => adapter.close?.()));
    await databases.drop();
  });

  it("keeps what a pool hook set after a session and after applying", async () => {
    const adapter = await open({
      verify: (
        client: { query(sql: string, done: (error?: Error) => void): void },
        done: (error?: Error) => void,
      ) => client.query(`SET ROLE ${role}; SET search_path = public, pg_catalog`, done),
    });
    const hooked = [{ role, path: "public, pg_catalog", timeout: "0" }];
    await adapter.session!((session) => run(session, "SELECT 1"));
    await expect(settings(adapter)).resolves.toEqual(hooked);
    await createMigrationsApi(adapter, manifest).apply();
    await expect(settings(adapter)).resolves.toEqual(hooked);
  });

  it("leaves nothing that a migration set", async () => {
    const adapter = await open({ statement_timeout: 30_000 });
    const before = await settings(adapter);
    const sql = "SET statement_timeout = 1234; SET search_path = public, pg_catalog";
    await createMigrationsApi(adapter, {
      migrations: [{ id: "01", parent: null, checksum: "set", transactional: true, sql }],
    }).apply();
    await expect(settings(adapter)).resolves.toEqual(before);
  });

  it("returns from a session when a statement times out, without waiting for it", async () => {
    const adapter = await open();
    const started = performance.now();
    await expect(
      adapter.session!((session) =>
        session.execute({ text: "SELECT pg_sleep(3)", values: [] }, { timeoutMs: 100 }),
      ),
    ).rejects.toMatchObject({ category: "timeout" });
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
