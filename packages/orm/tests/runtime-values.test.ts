import { describe, expect, it } from "vite-plus/test";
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
