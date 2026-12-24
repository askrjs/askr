import { afterAll, afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createMigrationsApi } from "../src/migrations";
import { postgres } from "../src/postgres";
import { postgresUrl, scratchDatabases } from "./fixtures/postgres-scratch.fixture";

(postgresUrl ? describe : describe.skip)("PostgreSQL non-transactional migrations", () => {
  const databases = scratchDatabases("scripts");
  let adapter: DatabaseAdapter;

  beforeEach(async () => {
    await databases.reset();
    adapter = await postgres({ url: databases.url }).open();
  });
  afterEach(() => adapter.close?.());
  afterAll(() => databases.drop());

  const query = async (text: string) => (await adapter.execute({ text, values: [] })).rows;
  const migrate = (sql: string) =>
    createMigrationsApi(adapter, {
      migrations: [{ id: "01", parent: null, checksum: sql, sql, transactional: false }],
    }).apply();

  it("sends each statement on its own", async () => {
    await query("CREATE TABLE items (a integer, b integer)");
    await migrate(`-- askr:id 01; not a statement
SET lock_timeout = '5s';
CREATE INDEX CONCURRENTLY items_a ON items (a);
CREATE INDEX CONCURRENTLY items_b ON items (b);
`);
    await expect(
      query("SELECT indexname FROM pg_indexes WHERE tablename = 'items' ORDER BY 1"),
    ).resolves.toEqual([{ indexname: "items_a" }, { indexname: "items_b" }]);
  });

  it("keeps semicolons that do not end a statement", async () => {
    await migrate(`
CREATE TABLE "semi;colon" (value text); /* a; /* nested; */ comment; */
INSERT INTO "semi;colon" VALUES ('a;b'), (E'c\\';d'), ($$e;f$$), ($tag$g;$$h$tag$); -- i;j
CREATE FUNCTION one() RETURNS integer LANGUAGE sql AS $body$ SELECT 1; $body$;
CREATE FUNCTION two() RETURNS integer LANGUAGE sql
BEGIN ATOMIC
  SELECT CASE WHEN true THEN 1 END;
  SELECT 2;
END;
CREATE RULE copy AS ON INSERT TO "semi;colon" WHERE new.value = 'z'
  DO ALSO (SELECT 1; SELECT 2);
CREATE INDEX CONCURRENTLY semi_value ON "semi;colon" (value);
`);
    await expect(
      query('SELECT value FROM "semi;colon" ORDER BY value COLLATE "C"'),
    ).resolves.toEqual(["a;b", "c';d", "e;f", "g;$$h"].map((value) => ({ value })));
    await expect(query("SELECT two() AS two")).resolves.toEqual([{ two: 2 }]);
  });

  it("does not send a script again after it committed something itself", async () => {
    await query("CREATE TABLE items (a integer)");
    await expect(
      migrate(`BEGIN; INSERT INTO items VALUES (1); COMMIT;
CREATE INDEX CONCURRENTLY items_a ON items (a);`),
    ).rejects.toMatchObject({ code: "25001" });
    await expect(query("SELECT a FROM items")).resolves.toEqual([{ a: 1 }]);
  });

  it("says which statement failed and that the ones before it stay applied", async () => {
    await query("CREATE TABLE items (a integer)");
    const failure = await migrate(`CREATE INDEX CONCURRENTLY items_a ON items (a);
INSERT INTO items VALUES (1);
INSERT INTO missing VALUES (2);
INSERT INTO items VALUES (4);
INSERT INTO items VALUES (5);`).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(failure).toMatchObject({ name: "DatabaseError", code: "42P01" });
    expect(failure!.message).toMatch(/statement 3 of 5.*"missing".*before it stay applied/is);
    await expect(query("SELECT a FROM items")).resolves.toEqual([{ a: 1 }]);
    await expect(
      query("SELECT indexname FROM pg_indexes WHERE tablename = 'items'"),
    ).resolves.toEqual([{ indexname: "items_a" }]);
    await expect(query("SELECT state FROM _askr_migrations")).resolves.toEqual([
      { state: "failed" },
    ]);
  });
});
