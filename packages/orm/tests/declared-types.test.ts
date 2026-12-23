import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createDatabaseClient } from "../src/client";
import { bigInt, boolean, date, integer, numeric, table, timestamp } from "../src/schema";
import { eq, sql } from "../src/sql";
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

(postgresUrl ? describe : describe.skip)("PostgreSQL dates without a declared column", () => {
  it("reads them as pg does, wherever they come from", async () => {
    const adapter = await postgres({ url: databases.url }).open();
    const run = (text: string) => adapter.execute({ text, values: [] });
    await run("DROP TABLE IF EXISTS events");
    await run("CREATE TABLE events (id integer primary key, day date, at timestamptz)");
    const events = table("events", { id: integer().primaryKey(), day: date(), at: timestampTz() });
    const db = createDatabaseClient({ events }, adapter);
    const day = "2026-03-01";
    await db.events.insert({ id: 1, day, at: "2026-03-01 12:00:00+00" });
    const instant = new Date("2026-03-01T12:00:00Z");
    const midnight = new Date(2026, 2, 1);
    const query = db.events.select((refs) => ({
      id: refs.events.id,
      latest: sql`max("events"."day")`,
      at: sql`max("events"."at")`,
      days: sql`array_agg("events"."day")`,
      json: sql`json_build_object('day', max("events"."day"))`,
    }));
    const grouped = query.groupBy((refs) => refs.events.id);
    const expected = {
      id: 1,
      latest: midnight,
      at: instant,
      days: [midnight],
      json: { day },
    };
    await expect(grouped.execute()).resolves.toStrictEqual([expected]);
    await expect(grouped.prepare("latest_days").execute()).resolves.toStrictEqual([expected]);
    const streamed: unknown[] = [];
    for await (const entry of grouped.stream()) streamed.push(entry);
    expect(streamed).toStrictEqual([expected]);
    const joined = await db.events
      .join(db.events, { as: "other" })
      .on((refs) => eq(refs.events.id, refs.other.id))
      .select((refs) => ({ day: refs.other.day, raw: sql`"other"."day"` }))
      .execute();
    expect(joined).toStrictEqual([{ day, raw: midnight }]);
    const fromCte = await db.events
      .with(
        "recent",
        db.events.select((refs) => ({ day: refs.events.day })),
      )
      .select(() => ({ day: sql`(SELECT "day" FROM "recent")` }))
      .execute();
    expect(fromCte).toStrictEqual([{ day: midnight }]);
    await adapter.close!();
  });
});
