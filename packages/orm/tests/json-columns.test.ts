import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createDatabaseClient } from "../src/client";
import { eq, json, table, text } from "../src/index";
import { jsonb } from "../src/postgres";
import { describeDatabases, type TestDatabase } from "./fixtures/databases.fixture";

const documents = {
  json: table("orm_json_values", { id: text().primaryKey(), doc: json() }),
  jsonb: table("orm_jsonb_values", { id: text().primaryKey(), doc: jsonb() }),
};

const values: readonly unknown[] = [
  {},
  { a: 1, nested: { list: [null, true] } },
  { kind: "unsafe-sql", text: "NOW()" },
  [],
  ["a"],
  [1, 2],
  [{ a: 1 }],
  "hello",
  '{"a":1}',
  "null",
  "5",
  "",
  0,
  -1.5,
  true,
  false,
  null,
];
const rows = values.map((doc, index) => ({ id: String(index).padStart(2, "0"), doc }));

describeDatabases("json columns", ["orm_json_values", "orm_jsonb_values"], (open) => {
  let database: TestDatabase;

  beforeEach(async () => {
    database = await open();
  });
  afterEach(async () => {
    await database.close();
  });

  async function create(type: "json" | "jsonb") {
    const items = documents[type];
    await database.adapter.execute({
      text: `CREATE TABLE ${items.$name} (id text PRIMARY KEY, doc ${database.dialect === "sqlite" ? "text" : type})`,
      values: [],
    });
    return { items, db: createDatabaseClient({ items }, database.adapter) };
  }

  const types = (): readonly ("json" | "jsonb")[] =>
    database.dialect === "sqlite" ? ["json"] : ["json", "jsonb"];

  async function storedNulls(name: string): Promise<number> {
    const result = await database.adapter.execute<{ id: string }>({
      text: `SELECT id FROM ${name} WHERE doc IS NULL`,
      values: [],
    });
    return result.rows.length;
  }

  it("should round-trip every JSON value through single-row writes and reads", async () => {
    for (const type of types()) {
      const { db, items } = await create(type);
      for (const row of rows) {
        expect(await db.items.insert(row, { returning: "row" })).toEqual(row);
        expect(await db.items.get(row.id)).toEqual(row);
        expect(await db.items.update(row.id, { doc: row.doc }, { returning: "row" })).toEqual(row);
        expect(await db.items.upsert(row, { returning: "row" })).toEqual(row);
        await db.items.delete(row.id);
        await db.items.upsert(row);
        expect(await db.items.get(row.id)).toEqual(row);
      }
      expect(await storedNulls(items.$name)).toBe(1);
    }
  });

  it("should round-trip every JSON value through bulk writes and query builders", async () => {
    for (const type of types()) {
      const { db, items } = await create(type);
      expect(await db.items.insertMany(rows, { returning: "rows" })).toEqual(rows);
      expect(await db.items.upsertMany(rows, { returning: "rows" })).toEqual(rows);
      expect(await storedNulls(items.$name)).toBe(1);

      const ordered = db.items.orderBy((refs) => refs[items.$name]!.id);
      expect(await ordered.execute()).toEqual(rows);
      expect(await ordered.first()).toEqual(rows[0]);
      const projected = ordered.select((refs) => ({ value: refs[items.$name]!.doc }));
      const expected = rows.map(({ doc }) => ({ value: doc }));
      expect(await projected.execute()).toEqual(expected);
      expect(await projected.prepare(`${type}-values`).execute()).toEqual(expected);
      const streamed = [];
      for await (const row of projected.stream()) streamed.push(row);
      expect(streamed).toEqual(expected);
      const joined = db.items
        .leftJoin(db.items, { as: "other" })
        .on(({ other }) => eq(other.id, rows[6]!.id))
        .select(({ other }) => ({ value: other.doc }));
      expect((await joined.execute())[0]).toEqual({ value: rows[6]!.doc });
    }
  });

  it("should encode what a codec returns and decode what the database returns", async () => {
    await create("json");
    // Text from a codec is already JSON, and SQLite hands the codec the stored text.
    const items = table("orm_json_values", {
      id: text().primaryKey(),
      doc: json<string>().mapWith<{ readonly tags: readonly string[] }>({
        name: "text-json",
        encode: (value) => JSON.stringify(value),
        decode: (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value),
      }),
    });
    const db = createDatabaseClient({ items }, database.adapter);
    const row = { id: "codec", doc: { tags: ["a"] } };
    expect(await db.items.insert(row, { returning: "row" })).toEqual(row);
    expect(await db.items.get("codec")).toEqual(row);
    expect(await db.items.all()).toEqual([row]);
  });

  it("should store a BigInt as a JSON number", async () => {
    for (const type of types()) {
      const { db } = await create(type);
      for (const [id, doc, expected] of [
        ["direct", 42n, 42],
        ["nested", { count: 7n, list: [8n] }, { count: 7, list: [8] }],
      ] as const) {
        await db.items.insert({ id, doc });
        expect(await db.items.get(id)).toEqual({ id, doc: expected });
      }
      await db.items.update("direct", { doc: 9007199254740993n });
      const stored = await database.adapter.execute<{ doc: string }>({
        text: `SELECT CAST(doc AS text) AS doc FROM ${documents[type].$name} WHERE id = 'direct'`,
        values: [],
      });
      // Every digit is written, though a JavaScript reader rounds numbers this large.
      expect(stored.rows[0]?.doc).toBe("9007199254740993");
    }
  });

  it("should reject a number that JSON cannot express", async () => {
    const { db } = await create("json");
    for (const doc of [Number.NaN, Number.POSITIVE_INFINITY])
      await expect(db.items.insert({ id: "number", doc })).rejects.toThrow(TypeError);
    expect(await db.items.all()).toEqual([]);
  });

  it("should read text that is not JSON from a SQLite column as it is", async () => {
    if (database.dialect !== "sqlite") return;
    const { db } = await create("json");
    await database.adapter.execute({
      text: "INSERT INTO orm_json_values VALUES ('old', 'plain text')",
      values: [],
    });
    expect(await db.items.get("old")).toEqual({ id: "old", doc: "plain text" });
  });

  it("should encode arrays and objects that a codec returns", async () => {
    if (database.dialect === "sqlite") return;
    await create("jsonb");
    const items = table("orm_jsonb_values", {
      id: text().primaryKey(),
      doc: jsonb<readonly string[]>().mapWith<ReadonlySet<string>>({
        name: "set",
        encode: (value) => [...value],
        decode: (value) => new Set(value),
      }),
    });
    const db = createDatabaseClient({ items }, database.adapter);
    for (const [id, tags] of [
      ["empty", []],
      ["tags", ["a", "b"]],
    ] as const) {
      const row = { id, doc: new Set<string>(tags) };
      expect(await db.items.insert(row, { returning: "row" })).toEqual(row);
      expect(await db.items.get(id)).toEqual(row);
    }
  });
});
