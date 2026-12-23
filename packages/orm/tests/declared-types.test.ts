import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createDatabaseClient } from "../src/client";
import { bigInt, boolean, date, numeric, table, timestamp } from "../src/schema";
import { eq } from "../src/sql";
import { postgres, timestampTz } from "../src/postgres";
import { sqlite } from "../src/sqlite";
import { postgresUrl, scratchDatabases } from "./fixtures/postgres-scratch.fixture";

const big = 9_007_199_254_740_993n;
const values = table("values", {
  id: bigInt().primaryKey(),
  flag: boolean(),
  day: date(),
  at: timestamp(),
  amount: numeric(10, 2),
});
const row = {
  id: big,
  flag: false,
  day: "2026-03-01",
  at: "2026-03-01 12:34:56.123456",
  amount: "1.25",
};

const databases = scratchDatabases("types");
beforeAll(async () => {
  if (postgresUrl) await databases.reset();
});
afterAll(async () => {
  if (postgresUrl) await databases.drop();
});

const dialects = ["sqlite", ...(postgresUrl ? (["postgres"] as const) : [])] as const;

describe.each(dialects)("declared column types on %s", (dialect) => {
  let adapter: DatabaseAdapter;
  beforeEach(async () => {
    adapter = await (
      dialect === "sqlite" ? sqlite({ filename: ":memory:" }) : postgres({ url: databases.url })
    ).open();
    // The column types `generate` writes for each dialect.
    const types =
      dialect === "sqlite"
        ? "id integer primary key, flag integer, day text, at text, amount numeric(10,2)"
        : "id bigint primary key, flag boolean, day date, at timestamp, amount numeric(10,2)";
    await adapter.execute({ text: `DROP TABLE IF EXISTS "values"`, values: [] });
    await adapter.execute({ text: `CREATE TABLE "values" (${types})`, values: [] });
  });
  afterEach(() => adapter.close!());

  it("reads every operation's rows as declared", async () => {
    const db = createDatabaseClient({ values }, adapter);
    await expect(db.values.insert(row, { returning: "row" })).resolves.toEqual(row);
    await expect(db.values.get(big)).resolves.toEqual(row);
    await expect(db.values.all()).resolves.toEqual([row]);
    await expect(db.values.update(big, { flag: true }, { returning: "row" })).resolves.toEqual({
      ...row,
      flag: true,
    });
    await expect(db.values.upsert(row, { returning: "row" })).resolves.toEqual(row);
    await expect(
      db.values
        .select((refs) => ({ key: refs.values.id, set: refs.values.flag }))
        .where((refs) => eq(refs.values.flag, false))
        .execute(),
    ).resolves.toEqual([{ key: big, set: false }]);
    const streamed: unknown[] = [];
    for await (const entry of db.values.stream()) streamed.push(entry);
    expect(streamed).toEqual([row]);
  });

  it("gives a codec the declared type", async () => {
    const seen: unknown[] = [];
    const spy = <T>() => ({
      name: "spy",
      encode: (value: T) => value,
      decode: (value: T) => (seen.push(value), value),
    });
    const mapped = table("values", {
      id: bigInt().primaryKey().mapWith(spy<bigint>()),
      flag: boolean().mapWith(spy<boolean>()),
      day: date().mapWith(spy<string>()),
    });
    const db = createDatabaseClient({ mapped }, adapter);
    await db.mapped.insert({ id: 1n, flag: true, day: "2026-03-01" });
    await db.mapped.all();
    expect(seen).toEqual([1n, true, "2026-03-01"]);
  });
});

(postgresUrl ? describe : describe.skip)("PostgreSQL date and time values", () => {
  it("leaves other queries as pg reads them", async () => {
    const adapter = await postgres({ url: databases.url }).open();
    const zoned = table("zoned", { at: timestampTz() });
    await adapter.execute({ text: "DROP TABLE IF EXISTS zoned", values: [] });
    await adapter.execute({ text: "CREATE TABLE zoned (at timestamptz)", values: [] });
    const db = createDatabaseClient({ zoned }, adapter);
    await db.zoned.insert({ at: "2026-03-01 12:00:00+00" });
    const [entry] = await db.zoned.all();
    expect(typeof entry!.at).toBe("string");
    expect(new Date(entry!.at!).toISOString()).toBe("2026-03-01T12:00:00.000Z");
    const raw = await adapter.execute({ text: "SELECT at FROM zoned", values: [] });
    expect(raw.rows).toEqual([{ at: new Date("2026-03-01T12:00:00Z") }]);
    await adapter.close!();
  });
});
