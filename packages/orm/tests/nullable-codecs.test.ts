import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createDatabaseClient } from "../src/client";
import { json, table, text } from "../src/index";
import { describeDatabases, type TestDatabase } from "./fixtures/databases.fixture";

/** Each codec throws or invents a value if it is handed `null`. */
const seen: unknown[] = [];
const events = table("orm_null_events", {
  id: text().primaryKey(),
  at: text().mapWith<Date>({
    name: "date",
    encode: (value) => {
      seen.push(value);
      return value.toISOString();
    },
    decode: (value) => {
      seen.push(value);
      return new Date(value);
    },
  }),
  tags: json<string>().mapWith<readonly string[]>({
    name: "tags",
    encode: (value) => {
      seen.push(value);
      return JSON.stringify([...value]);
    },
    decode: (value: unknown) => {
      seen.push(value);
      return typeof value === "string" ? JSON.parse(value) : value;
    },
  }),
});

describeDatabases("codecs and null", ["orm_null_events"], (open) => {
  let database: TestDatabase;

  beforeEach(async () => {
    database = await open();
    seen.length = 0;
    await database.adapter.execute({
      text: `CREATE TABLE orm_null_events (id text PRIMARY KEY, at text, tags ${database.dialect === "sqlite" ? "text" : "json"})`,
      values: [],
    });
  });
  afterEach(async () => {
    await database.close();
  });

  it("should pass null through writes, returning and reads without the codec", async () => {
    const db = createDatabaseClient({ events }, database.adapter);
    const empty = (id: string) => ({ id, at: null, tags: null });
    const returning = { returning: "row" } as const;

    await db.events.insert(empty("status"));
    expect(await db.events.insert(empty("one"), returning)).toEqual(empty("one"));
    expect(await db.events.insertMany([empty("two")], { returning: "rows" })).toEqual([
      empty("two"),
    ]);
    expect(await db.events.upsert(empty("one"), returning)).toEqual(empty("one"));
    expect(await db.events.upsertMany([empty("two")], { returning: "rows" })).toEqual([
      empty("two"),
    ]);
    await db.events.update("one", { at: null, tags: null });
    expect(await db.events.update("one", { at: null }, returning)).toEqual(empty("one"));
    expect(await db.events.get("one")).toEqual(empty("one"));

    const ordered = db.events.orderBy(({ orm_null_events }) => orm_null_events.id);
    const all = [empty("one"), empty("status"), empty("two")];
    expect(await ordered.execute()).toEqual(all);
    const streamed = [];
    for await (const row of ordered.stream()) streamed.push(row);
    expect(streamed).toEqual(all);
    expect(seen).toEqual([]);
  });
});
