import { assertCodecConformance } from "./fixtures/codec-conformance.fixture";
import { assertValueConformance } from "./fixtures/value-conformance.fixture";
import { createDatabaseClient } from "../src/client";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { eq, table, text, uuid, type DatabaseClient } from "../src/index";
import { postgres, timestampTz } from "../src/postgres";
import { createMigrationsApi, type MigrationManifest } from "../src/migrations";

const databaseUrl = process.env.ASKR_ORM_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const execFileAsync = promisify(execFile);

const groups = table("orm_groups", {
  id: uuid().primaryKey(),
  name: text().notNull(),
});
const users = table("orm_users", {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull().unique(),
  groupId: uuid()
    .notNull()
    .references(() => groups.id),
  createdAt: timestampTz().notNull().defaultNow(),
});
const wideColumns = Object.fromEntries(
  Array.from({ length: 70 }, (_, index) => [
    `value${index}`,
    index === 0 ? text().primaryKey() : text().notNull(),
  ]),
);
const wide = table("orm_wide", wideColumns);

function createWideRows(prefix: string): Record<string, string>[] {
  return Array.from({ length: 1000 }, (_, row) =>
    Object.fromEntries(
      Array.from({ length: 70 }, (_, column) => [`value${column}`, `${prefix}-${row}-${column}`]),
    ),
  );
}

integration("PostgreSQL adapter conformance", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  let adapter: DatabaseAdapter;
  let db: DatabaseClient<{ users: typeof users; groups: typeof groups }>;

  beforeAll(async () => {
    adapter = await postgres({ url: databaseUrl!, shadowUrl: `${databaseUrl!}_shadow` }).open();
    db = createDatabaseClient({ users, groups }, adapter);
    await pool.query('CREATE EXTENSION IF NOT EXISTS "pgcrypto"');
    await pool.query('DROP TABLE IF EXISTS "orm_users", "orm_groups" CASCADE');
    await pool.query('CREATE TABLE "orm_groups" ("id" uuid PRIMARY KEY, "name" text NOT NULL)');
    await pool.query(
      'CREATE TABLE "orm_users" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "email" text NOT NULL UNIQUE, "group_id" uuid NOT NULL REFERENCES "orm_groups" ("id"), "created_at" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP)',
    );
    await pool.query('DROP TABLE IF EXISTS "orm_wide"');
    await pool.query(
      `CREATE TABLE "orm_wide" (${Array.from({ length: 70 }, (_, index) => `"value${index}" text ${index === 0 ? "PRIMARY KEY" : "NOT NULL"}`).join(", ")})`,
    );
  });

  afterAll(async () => {
    await pool.query(
      'DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_probe", "orm_migration_race", "orm_wide", "orm_users", "orm_groups" CASCADE',
    );
    await pool.end();
    await adapter.close?.();
  });

  it("decodes mapped columns for every select entry point", async () => {
    await assertCodecConformance(adapter);
  });

  it("should cover CRUD, returning, bulk chunking, joins, and preparation", async () => {
    const groupId = randomUUID();
    await db.groups.insert({ id: groupId, name: "Operators" });
    const inserted = await db.users.insert(
      { email: `${randomUUID()}@example.com`, groupId },
      { returning: "row" },
    );
    expect(inserted.groupId).toBe(groupId);
    expect(await db.users.get(inserted.id)).toEqual(inserted);

    const bulk = await db.users.insertMany(
      [
        { email: `${randomUUID()}@example.com`, groupId },
        { email: `${randomUUID()}@example.com`, groupId },
      ],
      { returning: "rows", chunkSize: 2 },
    );
    expect(bulk).toHaveLength(2);

    const query = db.users
      .join(db.groups)
      .on(({ orm_users: userColumns, orm_groups: groupColumns }) =>
        eq(userColumns.groupId, groupColumns.id),
      )
      .select(({ orm_users: userColumns, orm_groups: groupColumns }) => ({
        email: userColumns.email,
        groupName: groupColumns.name,
      }))
      .where(({ orm_users: userColumns }) => eq(userColumns.id, inserted.id));
    expect(await query.prepare(`orm-${randomUUID()}`).execute()).toEqual([
      { email: inserted.email, groupName: "Operators" },
    ]);
  });

  it("should keep atomicity caller-owned", async () => {
    const groupId = randomUUID();
    await db.groups.insert({ id: groupId, name: "Rollback" });
    const email = `${randomUUID()}@example.com`;
    await expect(
      db.transaction(
        async (transaction) => {
          await transaction.users.insert({ email, groupId });
          throw new Error("rollback");
        },
        { isolation: "serializable" },
      ),
    ).rejects.toThrow("rollback");
    expect(
      await db.users.where(({ orm_users: columns }) => eq(columns.email, email)).first(),
    ).toBeNull();
  });

  it("should reject a checked-out connection terminated while idle in a transaction", async () => {
    const fixture = path.resolve("tests/fixtures/terminated-postgres-client.ts");
    const result = await execFileAsync(process.execPath, ["--import", "tsx", fixture], {
      env: { ...process.env, ASKR_ORM_TEST_DATABASE_URL: databaseUrl! },
    });
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/^caught:connection:57P01\n$/);
  });

  it("should keep running when an idle pooled connection is terminated", async () => {
    const fixture = path.resolve("tests/fixtures/idle-postgres-client.ts");
    const result = await execFileAsync(process.execPath, ["--import", "tsx", fixture], {
      env: { ...process.env, ASKR_ORM_TEST_DATABASE_URL: databaseUrl! },
    });
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("survived:true\n");
  });

  it("should reject a transaction that PostgreSQL rolled back after a caught error", async () => {
    const groupId = randomUUID();
    let caught: unknown;
    const outcome = db.transaction(async (transaction) => {
      await transaction.groups.insert({ id: groupId, name: "Lost" });
      await transaction.groups.insert({ id: groupId, name: "Duplicate" }).catch((error) => {
        caught = error;
      });
      return "committed";
    });
    await expect(outcome).rejects.toMatchObject({
      name: "DatabaseError",
      category: "constraint",
      code: "23505",
      message: expect.stringContaining("rolled back"),
    });
    await expect(outcome).rejects.toHaveProperty("cause", caught);
    expect(await db.groups.get(groupId)).toBeNull();
  });

  it("should commit when a failed statement was contained by a nested transaction", async () => {
    const groupId = randomUUID();
    await db.transaction(async (transaction) => {
      await transaction.groups.insert({ id: groupId, name: "Kept" });
      await transaction
        .transaction((nested) => nested.groups.insert({ id: groupId, name: "Duplicate" }))
        .catch(() => undefined);
    });
    expect(await db.groups.get(groupId)).toEqual({ id: groupId, name: "Kept" });
  });

  it("should keep the columns an upserted row leaves out", async () => {
    const items = table("orm_upserts", {
      id: text().primaryKey().default("'declared'"),
      label: text().default("'default'"),
      note: text(),
    });
    const itemsDb = createDatabaseClient({ items }, adapter);
    await pool.query("DROP TABLE IF EXISTS orm_upserts");
    await pool.query(
      "CREATE TABLE orm_upserts (id text PRIMARY KEY DEFAULT 'declared', label text DEFAULT 'default', note text)",
    );
    const rows = { returning: "rows" as const };
    await itemsDb.items.insertMany([
      { id: "a", label: "first", note: "a note" },
      { id: "b", label: "second", note: "b note" },
    ]);
    expect(
      await itemsDb.items.upsertMany(
        [{ id: "a", label: "changed" }, { id: "b" }, { id: "c", note: undefined as never }, {}],
        rows,
      ),
    ).toEqual([
      { id: "a", label: "changed", note: "a note" },
      { id: "b", label: "second", note: "b note" },
      { id: "c", label: "default", note: null },
      { id: "declared", label: "default", note: null },
    ]);
    await itemsDb.items.update("declared", { label: "stored" });
    expect(await itemsDb.items.upsertMany([{}, { id: "b", note: null }], rows)).toEqual([
      { id: "declared", label: "stored", note: null },
      { id: "b", label: "second", note: null },
    ]);
    await expect(
      itemsDb.items.upsertMany([
        { id: "d", label: "rolled back" },
        { id: null, note: "invalid" } as never,
      ]),
    ).rejects.toMatchObject({ category: "constraint" });
    expect(await itemsDb.items.get("d")).toBeNull();
    await pool.query("DROP TABLE orm_upserts");
  });

  it("should run concurrent mixed upserts in one transaction", async () => {
    const items = table("orm_mixed", { id: text().primaryKey(), label: text(), note: text() });
    const itemsDb = createDatabaseClient({ items }, adapter);
    await pool.query("DROP TABLE IF EXISTS orm_mixed");
    await pool.query("CREATE TABLE orm_mixed (id text PRIMARY KEY, label text, note text)");
    const batches = Array.from({ length: 4 }, (_, batch) => [
      { id: `${batch}-a`, label: "label" },
      { id: `${batch}-b`, note: "note" },
      { id: `${batch}-c`, label: "label" },
    ]);
    await itemsDb.transaction(async (transaction) => {
      await Promise.all(batches.map((batch) => transaction.items.upsertMany(batch)));
    });
    expect(await itemsDb.items.all()).toHaveLength(12);

    await expect(
      itemsDb.transaction(async (transaction) => {
        await transaction.items
          .upsertMany([{ id: "partial", label: "lost" }, { id: null, note: "invalid" } as never])
          .catch(() => undefined);
      }),
    ).rejects.toMatchObject({ category: "constraint" });
    expect(await itemsDb.items.get("partial")).toBeNull();
    await pool.query("DROP TABLE orm_mixed");
  });

  it("should accept a prepared name for bulk writes that need several statements", async () => {
    const items = table("orm_named", { id: text().primaryKey(), label: text(), note: text() });
    const itemsDb = createDatabaseClient({ items }, adapter);
    await pool.query("DROP TABLE IF EXISTS orm_named");
    await pool.query("CREATE TABLE orm_named (id text PRIMARY KEY, label text, note text)");
    await itemsDb.transaction(async (transaction) => {
      await transaction.items.upsertMany(
        [
          { id: "a", label: "label" },
          { id: "b", note: "note" },
        ],
        { preparedName: `mixed-${randomUUID()}` },
      );
      await transaction.items.insertMany([{ id: "c" }, { id: "d" }, { id: "e" }], {
        chunkSize: 2,
        preparedName: `chunked-${randomUUID()}`,
      });
    });
    expect(await itemsDb.items.all()).toHaveLength(5);
    await pool.query("DROP TABLE orm_named");
  });

  it("should return key-only upserts without updating the stored rows", async () => {
    const links = table("orm_links", { userId: text().primaryKey(), tagId: text().primaryKey() });
    const linksDb = createDatabaseClient({ links }, adapter);
    await pool.query("DROP TABLE IF EXISTS orm_links");
    await pool.query("DROP FUNCTION IF EXISTS orm_links_reject");
    await pool.query(
      "CREATE TABLE orm_links (user_id text, tag_id text, PRIMARY KEY (user_id, tag_id))",
    );
    await pool.query(
      "CREATE FUNCTION orm_links_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'updated'; END $$",
    );
    await pool.query(
      "CREATE TRIGGER orm_links_update BEFORE UPDATE ON orm_links FOR EACH ROW EXECUTE FUNCTION orm_links_reject()",
    );
    const stored = { userId: "u", tagId: "1" };
    const added = { userId: "u", tagId: "2" };
    await linksDb.links.insert(stored);
    expect(await linksDb.links.upsert(stored, { returning: "row" })).toEqual(stored);
    expect(
      await linksDb.links.upsertMany([added, stored, added], {
        returning: "rows",
        preparedName: `links-${randomUUID()}`,
      }),
    ).toEqual([added, stored, added]);
    await pool.query("DROP TABLE orm_links");
    await pool.query("DROP FUNCTION orm_links_reject");
  });

  it("should insert and upsert real wide-table batches without overflowing bind parameters", async () => {
    const wideDb = createDatabaseClient({ wide }, adapter);
    await expect(wideDb.wide.insertMany(createWideRows("insert"))).resolves.toEqual({
      rowsAffected: 1000,
    });
    await expect(wideDb.wide.upsertMany(createWideRows("upsert"))).resolves.toEqual({
      rowsAffected: 1000,
    });
  });

  it("should isolate nested savepoints and cancel cursor streams", async () => {
    const groupId = randomUUID();
    await db.groups.insert({ id: groupId, name: "Savepoints" });
    const rolledBackEmail = `${randomUUID()}@example.com`;
    const committedEmail = `${randomUUID()}@example.com`;
    await db.transaction(async (transaction) => {
      await expect(
        transaction.transaction(async (nested) => {
          await nested.users.insert({ email: rolledBackEmail, groupId });
          throw new Error("nested rollback");
        }),
      ).rejects.toThrow("nested rollback");
      await transaction.users.insert({ email: committedEmail, groupId });
    });
    expect(
      await db.users.where(({ orm_users: columns }) => eq(columns.email, rolledBackEmail)).first(),
    ).toBeNull();
    expect(
      await db.users.where(({ orm_users: columns }) => eq(columns.email, committedEmail)).first(),
    ).not.toBeNull();

    const controller = new AbortController();
    const iterator = db.users.stream({ signal: controller.signal })[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ done: false });
    controller.abort(new Error("stop stream"));
    await expect(iterator.next()).rejects.toThrow();
  });

  it("should apply bundled migrations with ledger and advisory-lock checks", async () => {
    await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_probe"');
    const manifest: MigrationManifest = {
      migrations: [
        {
          id: "01ORMPROBE",
          parent: null,
          checksum: "probe-checksum",
          sql: 'CREATE TABLE "orm_migration_probe" ("id" integer PRIMARY KEY)',
          transactional: true,
        },
      ],
    };
    const migrations = createMigrationsApi(adapter, manifest);
    expect((await migrations.plan()).pending).toHaveLength(1);
    expect(await migrations.apply()).toEqual({ applied: ["01ORMPROBE"] });
    expect((await migrations.plan()).pending).toHaveLength(0);
    await expect(
      createMigrationsApi(adapter, {
        migrations: [{ ...manifest.migrations[0]!, checksum: "edited" }],
      }).plan(),
    ).rejects.toThrow(/checksum drift/);
  });

  it("should queue beyond a bounded pool and serialize racing migration applicants", async () => {
    const bounded = await postgres({ url: databaseUrl!, pool: { max: 2 } }).open();
    try {
      await expect(
        Promise.all(
          Array.from({ length: 8 }, () =>
            bounded.execute({ text: "SELECT pg_sleep(0.01), 1 AS value", values: [] }),
          ),
        ),
      ).resolves.toHaveLength(8);

      await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_race"');
      const raceManifest: MigrationManifest = {
        migrations: [
          {
            id: "01ORMRACE",
            parent: null,
            checksum: "race-checksum",
            sql: 'CREATE TABLE "orm_migration_race" ("id" integer PRIMARY KEY)',
            transactional: true,
          },
        ],
      };
      await expect(
        Promise.all([
          createMigrationsApi(adapter, raceManifest).apply(),
          createMigrationsApi(bounded, raceManifest).apply(),
        ]),
      ).resolves.toEqual(expect.arrayContaining([{ applied: ["01ORMRACE"] }, { applied: [] }]));
    } finally {
      await bounded.close?.();
    }
  });

  it("should resolve failed non-transactional migrations on PostgreSQL", async () => {
    await pool.query('DROP TABLE IF EXISTS "_askr_migrations"');
    const migrations = createMigrationsApi(adapter, {
      migrations: [
        {
          id: "01FAILED",
          parent: null,
          checksum: "failed",
          sql: "SELECT * FROM missing_resolution_table",
          transactional: false,
        },
      ],
    });
    await expect(migrations.apply()).rejects.toThrow();
    await expect(migrations.plan()).rejects.toThrow(/migration resolve/);
    await expect(migrations.resolve("01FAILED", "rolled-back")).resolves.toBeUndefined();
    expect((await migrations.plan()).pending.map(({ id }) => id)).toEqual(["01FAILED"]);
  });

  it("should preserve a callback failure through connection loss during rollback and obtain a fresh connection", async () => {
    const id = randomUUID();
    const primary = new Error("rollback after disconnect");
    let killed = 0;
    await expect(
      adapter.transaction(async (transaction) => {
        await transaction.execute({
          text: 'INSERT INTO "orm_groups" ("id", "name") VALUES ($1, $2)',
          values: [id, "must roll back"],
        });
        killed = (
          await transaction.execute<{ pid: number }>({
            text: "SELECT pg_backend_pid() AS pid",
            values: [],
          })
        ).rows[0]!.pid;
        expect(
          (await pool.query("SELECT pg_terminate_backend($1) AS terminated", [killed])).rows[0]
            .terminated,
        ).toBe(true);
        throw primary;
      }),
    ).rejects.toBe(primary);
    expect(
      (await adapter.execute({ text: 'SELECT * FROM "orm_groups" WHERE "id" = $1', values: [id] }))
        .rows,
    ).toEqual([]);
    const fresh = await adapter.execute<{ pid: number }>({
      text: "SELECT pg_backend_pid() AS pid",
      values: [],
    });
    expect(fresh.rows[0]!.pid).not.toBe(killed);
  });

  it("should apply every statement of a PostgreSQL migration script", async () => {
    await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_script"');
    const manifest: MigrationManifest = {
      migrations: [
        {
          id: "01PGSCRIPT",
          parent: null,
          checksum: "pgscript",
          transactional: true,
          sql: 'CREATE TABLE "orm_migration_script" ("id" integer PRIMARY KEY); INSERT INTO "orm_migration_script" VALUES (1); INSERT INTO "orm_migration_script" VALUES (2);',
        },
      ],
    };
    try {
      const migrations = createMigrationsApi(adapter, manifest);
      await expect(migrations.apply()).resolves.toEqual({ applied: ["01PGSCRIPT"] });
      expect(
        (
          await adapter.execute({
            text: 'SELECT * FROM "orm_migration_script" ORDER BY id',
            values: [],
          })
        ).rows,
      ).toEqual([{ id: 1 }, { id: 2 }]);
      expect((await migrations.plan()).pending).toHaveLength(0);
    } finally {
      await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_script"');
    }
  });

  it("should roll back a transactional PostgreSQL migration when a later statement fails", async () => {
    await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_rollback"');
    const createAndSeed =
      'CREATE TABLE "orm_migration_rollback" ("id" integer PRIMARY KEY); INSERT INTO "orm_migration_rollback" VALUES (1);';
    const migration = {
      id: "01PGROLLBACK",
      parent: null,
      transactional: true,
    } as const;
    const broken = createMigrationsApi(adapter, {
      migrations: [
        {
          ...migration,
          checksum: "broken",
          sql: createAndSeed + ' INSERT INTO "orm_migration_rollback" VALUES (1);',
        },
      ],
    });
    try {
      // A duplicate key proves PostgreSQL reached the last statement after inserting the first row.
      await expect(broken.apply()).rejects.toMatchObject({ code: "23505" });
      expect(
        (await pool.query("SELECT to_regclass('public.orm_migration_rollback') AS name")).rows,
      ).toEqual([{ name: null }]);
      expect((await pool.query('SELECT id FROM "_askr_migrations"')).rows).toEqual([]);

      const corrected = createMigrationsApi(adapter, {
        migrations: [{ ...migration, checksum: "corrected", sql: createAndSeed }],
      });
      await expect(corrected.apply()).resolves.toEqual({ applied: [migration.id] });
      expect((await pool.query('SELECT id FROM "orm_migration_rollback"')).rows).toEqual([
        { id: 1 },
      ]);
      expect((await pool.query('SELECT id, state FROM "_askr_migrations"')).rows).toEqual([
        { id: migration.id, state: "applied" },
      ]);
    } finally {
      await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_rollback"');
    }
  });

  it("should roll back a PostgreSQL migration when the applied ledger row is rejected", async () => {
    await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_ledger_failure"');
    const migrations = createMigrationsApi(adapter, {
      migrations: [
        {
          id: "01LEDGERFAILURE",
          parent: null,
          checksum: "ledger-failure",
          transactional: true,
          sql: 'CREATE TABLE "orm_migration_ledger_failure" ("id" integer PRIMARY KEY)',
        },
      ],
    });
    try {
      // Applying nothing creates the ledger that the check below alters.
      await createMigrationsApi(adapter, { migrations: [] }).apply();
      await pool.query(`ALTER TABLE "_askr_migrations" ADD CHECK ("id" <> '01LEDGERFAILURE')`);
      await expect(migrations.apply()).rejects.toMatchObject({ code: "23514" });
      expect(
        (await pool.query("SELECT to_regclass('public.orm_migration_ledger_failure') AS name"))
          .rows,
      ).toEqual([{ name: null }]);
      expect((await pool.query('SELECT id FROM "_askr_migrations"')).rows).toEqual([]);
    } finally {
      await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_ledger_failure"');
    }
  });

  it("should release the migration lock and leave no application DDL or ledger entry after self-disconnect", async () => {
    await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_disconnect"');
    const manifest: MigrationManifest = {
      migrations: [
        {
          id: "01DISCONNECT",
          parent: null,
          checksum: "disconnect",
          transactional: true,
          sql: 'CREATE TABLE "orm_migration_disconnect" ("id" integer PRIMARY KEY); INSERT INTO "orm_migration_disconnect" VALUES (1); SELECT pg_terminate_backend(pg_backend_pid());',
        },
      ],
    };
    try {
      const migrations = createMigrationsApi(adapter, manifest);
      await expect(migrations.apply()).rejects.toMatchObject({
        category: "connection",
        code: "57P01",
      });
      expect(
        (await pool.query("SELECT to_regclass('public.orm_migration_disconnect') AS name")).rows,
      ).toEqual([{ name: null }]);
      expect(
        (await adapter.execute({ text: 'SELECT * FROM "_askr_migrations"', values: [] })).rows,
      ).toEqual([]);
      expect((await migrations.plan()).pending).toHaveLength(1);
      const corrected = {
        migrations: [
          {
            ...manifest.migrations[0]!,
            sql: 'CREATE TABLE "orm_migration_disconnect" ("id" integer PRIMARY KEY)',
          },
        ],
      };
      await expect(createMigrationsApi(adapter, corrected).apply()).resolves.toEqual({
        applied: ["01DISCONNECT"],
      });
      expect((await createMigrationsApi(adapter, corrected).plan()).pending).toHaveLength(0);
    } finally {
      await pool.query('DROP TABLE IF EXISTS "_askr_migrations", "orm_migration_disconnect"');
    }
  });
  it("should preserve null, empty, binary and large values through PostgreSQL binding and recover from constraints", async () => {
    await assertValueConformance(adapter, "postgres");
  });
});
