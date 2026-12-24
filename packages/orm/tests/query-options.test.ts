import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { createDatabaseClient } from "../src/client";
import { integer, table } from "../src/schema";
import { postgres } from "../src/postgres";
import { sqlite } from "../src/sqlite";
import { postgresUrl, scratchDatabases } from "./fixtures/postgres-scratch.fixture";

const items = table("items", { id: integer().primaryKey() });

describe("SQLite transaction options", () => {
  let adapter: DatabaseAdapter;
  beforeEach(async () => {
    adapter = await sqlite({ filename: ":memory:" }).open();
    await adapter.execute({ text: "CREATE TABLE items (id integer primary key)", values: [] });
  });
  afterEach(() => adapter.close!());

  it("refuses writes in a read-only transaction, and only there", async () => {
    const db = createDatabaseClient({ items }, adapter);
    await expect(
      db.transaction((tx) => tx.items.insert({ id: 1 }), { readOnly: true }),
    ).rejects.toThrow(/readonly/);
    await expect(db.transaction((tx) => tx.items.all(), { readOnly: true })).resolves.toEqual([]);
    await db.items.insert({ id: 2 });
    await expect(db.items.all()).resolves.toEqual([{ id: 2 }]);
  });

  it("does not start a transaction whose signal has aborted", async () => {
    const db = createDatabaseClient({ items }, adapter);
    let ran = false;
    await expect(
      db.transaction(
        async () => {
          ran = true;
        },
        { signal: AbortSignal.abort() },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(ran).toBe(false);
  });
});

(postgresUrl ? describe : describe.skip)("PostgreSQL query cancellation", () => {
  const databases = scratchDatabases("cancel");
  let adapter: DatabaseAdapter;
  const slow = { text: "INSERT INTO items SELECT 1 FROM pg_sleep(5)", values: [] };
  const query = async (text: string) => (await adapter.execute({ text, values: [] })).rows;

  beforeAll(() => databases.reset());
  afterAll(() => databases.drop());
  beforeEach(async () => {
    adapter = await postgres({ url: databases.url, pool: { max: 1 } }).open();
    await query("CREATE TABLE IF NOT EXISTS items (id integer)");
  });
  afterEach(() => adapter.close!());

  const soon = () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    return controller.signal;
  };

  it("cancels a running query on the server", async () => {
    const started = Date.now();
    await expect(adapter.execute(slow, { signal: soon() })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(Date.now() - started).toBeLessThan(4000);
    await expect(query("SELECT count(*)::integer AS n FROM items")).resolves.toEqual([{ n: 0 }]);
  });

  it("cancels a running query in a transaction and a migration script", async () => {
    await expect(
      adapter.transaction((tx) => tx.execute(slow, { signal: soon() })),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(adapter.executeScript!(slow.text, { signal: soon() })).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(query("SELECT count(*)::integer AS n FROM items")).resolves.toEqual([{ n: 0 }]);
  });

  it("gives up waiting for a connection when aborted", async () => {
    const holding = adapter.execute({ text: "SELECT pg_sleep(1)", values: [] });
    await expect(
      adapter.execute({ text: "SELECT 1", values: [] }, { signal: soon() }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await holding;
    await expect(query("SELECT 1 AS one")).resolves.toEqual([{ one: 1 }]);
  });

  it.each([false, true])(
    "does not reuse the connection of a timed-out query (with a signal: %s)",
    async (withSignal) => {
      await expect(
        adapter.execute(
          { text: "SELECT pg_sleep(3)", values: [] },
          { timeoutMs: 200, ...(withSignal ? { signal: new AbortController().signal } : {}) },
        ),
      ).rejects.toThrow(/timeout/);
      const started = Date.now();
      await query("SELECT 1");
      expect(Date.now() - started).toBeLessThan(1500);
    },
  );

  it("categorizes cancellation and timeouts", async () => {
    const db = createDatabaseClient(
      { items },
      adapter,
      undefined,
      {},
      {
        sleep: {
          kind: "registered-query",
          key: "sleep",
          strings: [],
          parameters: [],
          compile: () => ({ text: "SELECT pg_sleep(2)", values: [] }),
        },
      },
    );
    await expect(db.queries.sleep({}, { signal: soon() })).rejects.toMatchObject({
      category: "cancellation",
    });
    await expect(db.queries.sleep({}, { signal: AbortSignal.timeout(200) })).rejects.toMatchObject({
      category: "timeout",
    });
    await expect(db.queries.sleep({}, { timeoutMs: 200 })).rejects.toMatchObject({
      category: "timeout",
    });
  });
});

const dialects = ["sqlite", ...(postgresUrl ? (["postgres"] as const) : [])] as const;

describe.each(dialects)("nested read-only transaction on %s", (dialect) => {
  const databases = scratchDatabases("nested");
  beforeAll(async () => {
    if (dialect === "postgres") await databases.reset();
  });
  afterAll(async () => {
    if (dialect === "postgres") await databases.drop();
  });

  it("refuses writes inside it, and only there", async () => {
    const adapter = await (
      dialect === "sqlite" ? sqlite({ filename: ":memory:" }) : postgres({ url: databases.url })
    ).open();
    await adapter.execute({ text: "CREATE TABLE items (id integer primary key)", values: [] });
    const db = createDatabaseClient({ items }, adapter);
    await db.transaction(async (tx) => {
      await tx.items.insert({ id: 1 });
      await expect(
        tx.transaction((inner) => inner.items.insert({ id: 2 }), { readOnly: true }),
      ).rejects.toThrow(/read-?\s?only/);
      await expect(
        tx.transaction((inner) => inner.items.all(), { readOnly: true }),
      ).resolves.toHaveLength(1);
      await tx.items.insert({ id: 3 });
    });
    await expect(db.items.orderBy((refs) => refs.items.id).execute()).resolves.toEqual([
      { id: 1 },
      { id: 3 },
    ]);
    await adapter.close!();
  });
});
