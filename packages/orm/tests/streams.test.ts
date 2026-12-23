import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createDatabaseClient } from "../src/client";
import { table, text } from "../src/index";
import { describeDatabases, settlesWithin, type TestDatabase } from "./fixtures/databases.fixture";

const items = table("orm_stream_items", { id: text().primaryKey(), label: text() });
const ids = Array.from({ length: 500 }, (_, index) => String(index).padStart(4, "0"));

describeDatabases("open streams", ["orm_stream_items"], (open) => {
  let database: TestDatabase;
  const connect = () => createDatabaseClient({ items }, database.adapter);
  const count = async () => (await connect().items.all()).length;
  const select = { text: "SELECT id FROM orm_stream_items ORDER BY id", values: [] };

  async function seed(options?: { max?: number }) {
    database = await open(options);
    await database.adapter.execute({
      text: "CREATE TABLE orm_stream_items (id text PRIMARY KEY, label text)",
      values: [],
    });
    await connect().items.insertMany(ids.map((id) => ({ id })));
  }

  beforeEach(async () => {
    await seed();
  });
  afterEach(async () => {
    await database.close();
  });

  it("should answer queries issued for each row inside a transaction", async () => {
    const seen: string[] = [];
    await settlesWithin(
      connect().transaction(async (tx) => {
        for await (const row of tx.items
          .orderBy(({ orm_stream_items }) => orm_stream_items.id)
          .stream()) {
          seen.push(row.id);
          expect(await tx.items.get(row.id)).toMatchObject({ id: row.id });
          await tx.items.update(row.id, { label: "seen" });
        }
      }),
    );
    expect(seen).toEqual(ids);
    expect((await connect().items.all()).every(({ label }) => label === "seen")).toBe(true);
  });

  it("should answer queries, writes and transactions issued inside a root stream", async () => {
    const db = connect();
    const seen: string[] = [];
    await settlesWithin(
      (async () => {
        for await (const row of db.items
          .orderBy(({ orm_stream_items }) => orm_stream_items.id)
          .stream()) {
          seen.push(row.id);
          if (seen.length === 1) {
            await db.items.insert({ id: "added" });
            await db.transaction((tx) => tx.items.delete("added"));
          }
          expect(await db.items.get(row.id)).toMatchObject({ id: row.id });
        }
      })(),
    );
    expect(seen).toEqual(ids);
    expect(await count()).toBe(ids.length);
  });

  it("should not add rows written while streaming to that stream", async () => {
    const seen: string[] = [];
    await settlesWithin(
      connect().transaction(async (tx) => {
        for await (const row of tx.items
          .orderBy(({ orm_stream_items }) => orm_stream_items.id)
          .stream()) {
          seen.push(row.id);
          // Stops the loop from feeding itself for ever if the new rows join the stream.
          if (seen.length > ids.length) break;
          await tx.items.insert({ id: `z-${row.id}` });
        }
      }),
    );
    expect(seen).toEqual(ids);
    expect(await count()).toBe(ids.length * 2);
  });

  it.each(["inside a transaction", "outside a transaction"])(
    "should stay usable after leaving a loop early %s",
    async (scope) => {
      const read = async (db: ReturnType<typeof connect>) => {
        for await (const row of db.items
          .orderBy(({ orm_stream_items }) => orm_stream_items.id)
          .stream()) {
          if (row.id === ids[2]) break;
        }
        await expect(
          (async () => {
            for await (const _ of db.items.stream()) throw new Error("loop fails");
          })(),
        ).rejects.toThrow("loop fails");
        for await (const _ of db.items.stream()) {
          await db.items.get(ids[0]!);
          break;
        }
        expect(await db.items.get(ids[0]!)).not.toBeNull();
      };
      const db = connect();
      await settlesWithin(scope.startsWith("inside") ? db.transaction(read) : read(db));
      await settlesWithin(db.items.insert({ id: "after" }));
    },
  );

  it("should roll back a transaction when its loop throws after a query", async () => {
    const db = connect();
    await expect(
      settlesWithin(
        db.transaction(async (tx) => {
          for await (const row of tx.items.stream()) {
            await tx.items.delete(row.id);
            throw new Error("loop fails");
          }
        }),
      ),
    ).rejects.toThrow("loop fails");
    expect(await count()).toBe(ids.length);
  });

  it.each([
    ["root", false],
    ["root", true],
    ["transaction", false],
    ["transaction", true],
  ])("should end an aborted %s stream (queried first: %s)", async (scope, queried) => {
    const reason = new Error("stop streaming");
    const controller = new AbortController();
    let rows = 0;
    const read = async (db: ReturnType<typeof connect>) => {
      await expect(
        (async () => {
          for await (const _ of db.items.stream({ signal: controller.signal })) {
            rows += 1;
            if (queried) await db.items.get(ids[0]!);
            controller.abort(reason);
          }
        })(),
      ).rejects.toMatchObject({ cause: reason });
    };
    const db = connect();
    await settlesWithin(scope === "root" ? read(db) : db.transaction(read));
    expect(rows).toBe(1);
    await settlesWithin(db.items.insert({ id: "after" }));
  });

  it.each(["root", "transaction"])(
    "should read two streams at once on the same %s connection",
    async (scope) => {
      await database.close();
      await seed({ max: 1 });
      const read = async (adapter: TestDatabase["adapter"]) => {
        const first = adapter.stream!<{ id: string }>(select)[Symbol.asyncIterator]();
        const second = adapter.stream!<{ id: string }>(select)[Symbol.asyncIterator]();
        const seen: [string[], string[]] = [[], []];
        let done = false;
        while (!done) {
          const [left, right] = [await first.next(), await second.next()];
          if (!left.done) seen[0].push(left.value.id);
          if (!right.done) seen[1].push(right.value.id);
          done = Boolean(left.done && right.done);
        }
        expect(seen).toEqual([ids, ids]);
      };
      const { adapter } = database;
      await settlesWithin(scope === "root" ? read(adapter) : adapter.transaction(read));
      await settlesWithin(connect().items.insert({ id: "after" }));
    },
  );

  it("should answer a query inside a stream when the pool has one connection", async () => {
    await database.close();
    await seed({ max: 1 });
    const db = connect();
    let rows = 0;
    await settlesWithin(
      (async () => {
        for await (const row of db.items.stream()) {
          rows += 1;
          await db.items.get(row.id);
        }
      })(),
    );
    expect(rows).toBe(ids.length);
  });

  it("should run a transaction inside streams that started together on one connection", async () => {
    await database.close();
    await seed({ max: 1 });
    const { adapter } = database;
    const first = adapter.stream!(select)[Symbol.asyncIterator]();
    const second = adapter.stream!(select)[Symbol.asyncIterator]();
    await settlesWithin(Promise.all([first.next(), second.next()]));
    await settlesWithin(connect().transaction((tx) => tx.items.insert({ id: "after" })));
    await first.return!();
    await second.return!();
  });

  it.each([
    "two first reads",
    "two loops that query",
    "a query behind a first read",
    "a first read behind a query",
  ])("should settle %s started together in a transaction", async (race) => {
    const { adapter } = database;
    const one = { text: "SELECT 1 AS one", values: [] };
    await settlesWithin(
      adapter.transaction(async (tx) => {
        const iterate = () => tx.stream!<{ id: string }>(select)[Symbol.asyncIterator]();
        const loop = async () => {
          let rows = 0;
          for await (const _ of tx.stream!(select)) {
            rows += 1;
            await tx.execute(one);
          }
          expect(rows).toBe(ids.length);
        };
        const first = iterate();
        const second = iterate();
        if (race === "two first reads") await Promise.all([first.next(), second.next()]);
        if (race === "two loops that query") await Promise.all([loop(), loop()]);
        if (race === "a query behind a first read")
          await Promise.all([first.next(), tx.execute(one), tx.execute(one)]);
        if (race === "a first read behind a query")
          await Promise.all([tx.execute(one), first.next(), tx.execute(one), second.next()]);
        await tx.execute(one);
      }),
    );
  });

  it.each(["aborted", "left"])(
    "should settle a stream %s while it waits for a statement",
    async (how) => {
      const { adapter, dialect } = database;
      const slow = {
        text: dialect === "postgres" ? "SELECT pg_sleep(0.1)" : "SELECT 1",
        values: [],
      };
      await settlesWithin(
        adapter.transaction(async (tx) => {
          const controller = new AbortController();
          const stream = tx.stream!(select, { signal: controller.signal })[Symbol.asyncIterator]();
          const statement = tx.execute(slow);
          const read = stream.next().catch((error: unknown) => error);
          await new Promise((resolve) => setImmediate(resolve));
          if (how === "aborted") controller.abort(new Error("stop"));
          else void stream.return!();
          await Promise.all([statement, read]);
          await tx.execute(slow);
        }),
      );
      await settlesWithin(connect().items.insert({ id: "after" }));
    },
  );

  it("should not let an abandoned stream block the connection", async () => {
    await settlesWithin(
      connect().transaction(async (tx) => {
        await tx.items.stream()[Symbol.asyncIterator]().next();
      }),
    );
    await settlesWithin(connect().items.insert({ id: "after" }));
  });

  it("should report a failed stream to its reader after a query was issued", async () => {
    const failing =
      database.dialect === "postgres"
        ? "SELECT 1 / (250 - n) AS value FROM generate_series(1, 500) AS n"
        : "WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM series WHERE n < 500) SELECT CASE WHEN n = 250 THEN abs(-9223372036854775807 - 1) ELSE n END AS value FROM series";
    let rows = 0;
    await settlesWithin(
      expect(
        (async () => {
          for await (const _ of database.adapter.stream!({ text: failing, values: [] })) {
            rows += 1;
            await connect().items.get(ids[0]!);
          }
        })(),
      ).rejects.toThrow(/zero|overflow/),
    );
    expect(rows).toBeGreaterThan(0);
    await settlesWithin(connect().items.insert({ id: "after" }));
  });
});

(process.env.ASKR_ORM_TEST_DATABASE_URL ? it : it.skip)(
  "should keep the process running when an aborted stream is left while a query waits",
  async () => {
    const script = fileURLToPath(new URL("./fixtures/aborted-stream.fixture.ts", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", script], {
      timeout: 20_000,
      killSignal: "SIGKILL",
    });
    expect(stdout).toBe("finished");
  },
  30_000,
);
