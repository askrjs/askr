import { describe, expect, it } from "vite-plus/test";
import { createDatabaseClient } from "../src/client";
import { table } from "../src/schema";
import { integer, text } from "../src/schema";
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
