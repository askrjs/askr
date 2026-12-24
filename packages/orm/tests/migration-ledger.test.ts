import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createMigrationsApi, type MigrationManifest } from "../src/migrations";
import { postgres } from "../src/postgres";
import { sqlite } from "../src/sqlite";

const databaseUrl = process.env.ASKR_ORM_TEST_DATABASE_URL;

const manifest = (...scripts: readonly [sql: string, transactional: boolean][]) =>
  ({
    migrations: scripts.map(([sql, transactional], index) => ({
      id: `01LEDGER${index}`,
      parent: index === 0 ? null : `01LEDGER${index - 1}`,
      checksum: `ledger${index}`,
      transactional,
      sql,
    })),
  }) satisfies MigrationManifest;

const columns = [
  '"parent" text',
  '"checksum" text',
  '"state" text',
  '"started_at" timestamp',
  '"finished_at" timestamp',
  '"duration_ms" double precision',
];

const incomplete = [
  [
    "lacks columns",
    '"id" text PRIMARY KEY, "parent" text',
    /_askr_migrations.*"checksum", "state"/,
  ],
  [
    "has no unique id",
    ['"id" text', ...columns].join(", "),
    /_askr_migrations.*"id" is not unique/,
  ],
] as const;

/** A ledger that something else left in an unusable form is named as such and left alone. */
async function expectRefusal(adapter: DatabaseAdapter, shape: string, message: RegExp) {
  await adapter.execute({ text: `CREATE TABLE "_askr_migrations" (${shape})`, values: [] });
  const migrations = createMigrationsApi(
    adapter,
    manifest(['CREATE TABLE "ledger_probe" ("id" integer)', true]),
  );
  await expect(migrations.plan()).rejects.toThrow(message);
  await expect(migrations.apply()).rejects.toThrow(message);
  await expect(migrations.resolve("01LEDGER0", "rolled-back")).rejects.toThrow(message);
  // Neither changed nor replaced, and no migration ran.
  await expect(
    adapter.execute({ text: 'SELECT * FROM "ledger_probe"', values: [] }),
  ).rejects.toThrow();
}

describe("SQLite migration ledger", () => {
  it.each(incomplete)("should refuse a ledger that %s", async (_name, shape, message) => {
    const adapter = await sqlite({ filename: ":memory:" }).open();
    try {
      await expectRefusal(adapter, shape, message);
    } finally {
      await adapter.close?.();
    }
  });
});

(databaseUrl ? describe : describe.skip)("PostgreSQL migration ledger", () => {
  // Schemas of its own, so that other test files can use the ledger of "public".
  const home = "askr_ledger_home";
  const other = "askr_ledger_other";
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  let adapter: DatabaseAdapter;

  const reset = () =>
    pool.query(
      `DROP SCHEMA IF EXISTS ${home}, ${other} CASCADE; CREATE SCHEMA ${home}; CREATE SCHEMA ${other}`,
    );

  beforeAll(async () => {
    adapter = await postgres({
      url: databaseUrl!,
      pool: { options: `-c search_path=${home}` },
    }).open();
  });

  afterAll(async () => {
    await adapter.close?.();
    await pool.query(`DROP SCHEMA IF EXISTS ${home}, ${other} CASCADE`);
    await pool.end();
  });

  it.each([true, false])(
    "should keep its ledger where it was when a migration sets search_path (transactional %s)",
    async (transactional) => {
      await reset();
      const migrations = createMigrationsApi(
        adapter,
        manifest(
          [`SET search_path = ${other}; CREATE TABLE "first" ("id" integer)`, transactional],
          ['CREATE TABLE "second" ("id" integer)', true],
        ),
      );

      await expect(migrations.apply()).resolves.toEqual({
        applied: ["01LEDGER0", "01LEDGER1"],
      });

      expect((await migrations.plan()).applied.map((entry) => entry.state)).toEqual([
        "applied",
        "applied",
      ]);
      const ledgers = await pool.query(
        "SELECT schemaname FROM pg_tables WHERE tablename = '_askr_migrations' AND schemaname LIKE 'askr_ledger%'",
      );
      expect(ledgers.rows).toEqual([{ schemaname: home }]);
    },
  );

  it.each(incomplete)("should refuse a ledger that %s", async (_name, shape, message) => {
    await reset();
    await expectRefusal(adapter, shape, message);
  });
});
