import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createDatabaseClient } from "../src/client";
import { table } from "../src/schema";
import { integer, numeric, text } from "../src/schema";
import { defineQuery } from "../src/registered-query";
import { not, or } from "../src/sql";
import { sqlite } from "../src/sqlite";

async function memory() {
  const adapter = await sqlite({ filename: ":memory:" }).open();
  return { adapter, run: (sql: string) => adapter.execute({ text: sql, values: [] }) };
}

describe("SQLite bulk writes", () => {
  it("splits wide batches to stay within SQLite's parameter limit", async () => {
    const { adapter, run } = await memory();
    const names = Array.from({ length: 40 }, (_, index) => `c${index}`);
    const wide = table("wide", {
      id: integer().primaryKey(),
      ...Object.fromEntries(names.map((name) => [name, text()])),
    });
    await run(
      `CREATE TABLE wide (id integer primary key, ${names.map((n) => `${n} text`).join(", ")})`,
    );
    const db = createDatabaseClient({ wide }, adapter);
    const rows = Array.from({ length: 1000 }, (_, id) => ({
      id,
      ...Object.fromEntries(names.map((name) => [name, name])),
    }));
    await expect(db.wide.insertMany(rows)).resolves.toEqual({ rowsAffected: 1000 });
    await expect(db.wide.upsertMany(rows)).resolves.toEqual({ rowsAffected: 1000 });
    await db.close();
  });
});

describe("SQLite query shapes", () => {
  async function items() {
    const { adapter, run } = await memory();
    await run("CREATE TABLE items (id integer primary key, label text)");
    await run("INSERT INTO items VALUES (1, 'a'), (2, 'b')");
    return createDatabaseClient(
      { items: table("items", { id: integer().primaryKey(), label: text() }) },
      adapter,
    );
  }

  it("treats an empty or() as false", async () => {
    const db = await items();
    await expect(db.items.where(or()).execute()).resolves.toEqual([]);
    await expect(db.items.where(not(or())).execute()).resolves.toHaveLength(2);
    await db.close();
  });

  it("skips rows with offset() when there is no limit()", async () => {
    const db = await items();
    const ordered = db.items.orderBy((refs) => refs.items.id);
    await expect(ordered.offset(1).execute()).resolves.toEqual([{ id: 2, label: "b" }]);
    await expect(ordered.limit(1).offset(1).execute()).resolves.toEqual([{ id: 2, label: "b" }]);
    await db.close();
  });
});

describe("registered query errors", () => {
  it("rejects with a DatabaseError like the table methods", async () => {
    const { adapter, run } = await memory();
    await run("CREATE TABLE items (id integer primary key)");
    await run("INSERT INTO items VALUES (1)");
    const add = defineQuery<{ id: number }>("items.add")`INSERT INTO items VALUES (${"id"})`;
    const db = createDatabaseClient({}, adapter, undefined, {}, { add });
    await expect(db.queries.add({ id: 1 })).rejects.toMatchObject({
      name: "DatabaseError",
      category: "constraint",
    });
    await db.close();
  });
});

describe("SQLite statement reuse", () => {
  it("sees schema changes and reuses a statement while a stream reads the same text", async () => {
    const { adapter, run } = await memory();
    await run("CREATE TABLE items (id integer primary key)");
    await run("INSERT INTO items VALUES (1), (2)");
    const select = { text: "SELECT * FROM items WHERE id > $1 ORDER BY id", values: [0] };
    const seen: unknown[] = [];
    for await (const row of adapter.stream!(select)) {
      seen.push(row);
      expect((await adapter.execute(select)).rows).toHaveLength(2);
    }
    expect(seen).toHaveLength(2);
    await run("ALTER TABLE items ADD COLUMN label text DEFAULT 'x'");
    expect((await adapter.execute(select)).rows).toEqual([
      { id: 1, label: "x" },
      { id: 2, label: "x" },
    ]);
    await adapter.close!();
  });
});

describe("SQLite statement reuse across connections", () => {
  let directory: string;
  let adapter: DatabaseAdapter;
  let other: DatabaseSync;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "askr-statements-"));
    const filename = path.join(directory, "database.sqlite");
    adapter = await sqlite({ filename }).open();
    other = new DatabaseSync(filename);
    other.exec("CREATE TABLE items (id integer primary key, a text)");
    other.exec("INSERT INTO items VALUES (1, 'x')");
  });
  afterEach(async () => {
    other.close();
    await adapter.close!();
    await rm(directory, { recursive: true, force: true });
  });
  const rows = async (text: string) => (await adapter.execute({ text, values: [] })).rows;
  const all = "SELECT * FROM items WHERE id = 1";

  it("sees another connection's added and dropped columns at once", async () => {
    await expect(rows(all)).resolves.toEqual([{ id: 1, a: "x" }]);
    other.exec("ALTER TABLE items ADD COLUMN b integer DEFAULT 5");
    await expect(rows(all)).resolves.toEqual([{ id: 1, a: "x", b: 5 }]);
    other.exec("ALTER TABLE items DROP COLUMN a");
    await expect(rows(all)).resolves.toEqual([{ id: 1, b: 5 }]);
    other.exec("ALTER TABLE items ADD COLUMN c integer");
    const streamed: unknown[] = [];
    for await (const row of adapter.stream!({ text: all, values: [] })) streamed.push(row);
    expect(streamed).toEqual([{ id: 1, b: 5, c: null }]);
  });

  it("returns every column from RETURNING * after a schema change", async () => {
    const update = "UPDATE items SET id = id RETURNING *";
    await expect(rows(update)).resolves.toEqual([{ id: 1, a: "x" }]);
    other.exec("ALTER TABLE items ADD COLUMN b integer DEFAULT 5");
    await expect(rows(update)).resolves.toEqual([{ id: 1, a: "x", b: 5 }]);
  });

  it.each(["transaction", "savepoint"])("forgets a change that a %s rolled back", async (level) => {
    await rows(all);
    const change = async (tx: DatabaseAdapter) => {
      await tx.execute({ text: "ALTER TABLE items ADD COLUMN c integer", values: [] });
      await tx.execute({ text: all, values: [] });
      throw new Error("undo");
    };
    await expect(
      level === "transaction"
        ? adapter.transaction(change)
        : adapter.transaction((tx) => tx.transaction(change)),
    ).rejects.toThrow("undo");
    await expect(rows(all)).resolves.toEqual([{ id: 1, a: "x" }]);
    // The same schema version again, for a different change.
    other.exec("ALTER TABLE items ADD COLUMN d integer");
    await expect(rows(all)).resolves.toEqual([{ id: 1, a: "x", d: null }]);
  });
});

describe("SQLite numeric integers", () => {
  it("reads one past 2^53 exactly", async () => {
    const { adapter, run } = await memory();
    await run("CREATE TABLE sums (id integer primary key, amount numeric(20,0))");
    const sums = table("sums", { id: integer().primaryKey(), amount: numeric(20, 0) });
    const db = createDatabaseClient({ sums }, adapter);
    const row = { id: 1, amount: "9007199254740993" };
    await expect(db.sums.insert(row, { returning: "row" })).resolves.toEqual(row);
    await expect(db.sums.all()).resolves.toEqual([row]);
    const streamed: unknown[] = [];
    for await (const entry of db.sums.stream()) streamed.push(entry);
    expect(streamed).toEqual([row]);
    await db.close();
  });
});
