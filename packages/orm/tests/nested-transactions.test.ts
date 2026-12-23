import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createDatabaseClient } from "../src/client";
import { table, text } from "../src/index";
import {
  describeDatabases,
  pause,
  settlesWithin,
  type TestDatabase,
} from "./fixtures/databases.fixture";

const items = table("orm_nested_items", { id: text().primaryKey() });

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

describeDatabases("nested transactions", ["orm_nested_items"], (open) => {
  let database: TestDatabase;
  const connect = () => createDatabaseClient({ items }, database.adapter);
  const stored = async () => (await connect().items.all()).map(({ id }) => id).sort();

  beforeEach(async () => {
    database = await open();
    await database.adapter.execute({
      text: "CREATE TABLE orm_nested_items (id text PRIMARY KEY)",
      values: [],
    });
  });
  afterEach(async () => {
    await database.close();
  });

  it("should keep a sibling's rows when another nested transaction fails", async () => {
    const results = await settlesWithin(
      connect().transaction(async (tx) =>
        Promise.allSettled([
          tx.transaction(async (nested) => {
            await nested.items.insert({ id: "failed" });
            await pause();
            throw new Error("first fails");
          }),
          tx.transaction(async (nested) => {
            await nested.items.insert({ id: "sibling" });
          }),
        ]),
      ),
    );
    expect(results.map(({ status }) => status)).toEqual(["rejected", "fulfilled"]);
    expect(await stored()).toEqual(["sibling"]);
  });

  it("should run a statement on the outer client at once, inside the open savepoint", async () => {
    await settlesWithin(
      connect().transaction(async (tx) => {
        const opened = gate();
        const failed = tx.transaction(async () => {
          await opened.wait;
          throw new Error("nested fails");
        });
        await pause();
        await tx.items.insert({ id: "during" });
        opened.open();
        await expect(failed).rejects.toThrow("nested fails");
        await tx.items.insert({ id: "kept" });
      }),
    );
    expect(await stored()).toEqual(["kept"]);
  });

  it.each(["before", "during", "from a timer"])(
    "should let a nested callback await an outer query started %s it",
    async (started) => {
      await settlesWithin(
        connect().transaction(async (tx) => {
          const query = () => tx.items.all();
          let pending: Promise<unknown> | undefined;
          const running = gate();
          if (started === "before") pending = query();
          if (started === "during") void running.wait.then(() => (pending = query()));
          if (started === "from a timer") setTimeout(() => (pending = query()), 10);
          await tx.transaction(async () => {
            running.open();
            await pause();
            await expect(pending).resolves.toEqual([]);
          });
        }),
      );
    },
  );

  it("should let a nested callback wait for a gate that an outer query opens", async () => {
    await settlesWithin(
      connect().transaction(async (tx) => {
        const queried = gate();
        await Promise.all([
          tx.transaction(() => queried.wait),
          pause(10)
            .then(() => tx.items.all())
            .then(queried.open),
        ]);
      }),
    );
  });

  it("should start an outer stream on its first read inside a nested callback", async () => {
    await settlesWithin(
      connect().transaction(async (tx) => {
        await tx.items.insert({ id: "row" });
        const rows = tx.items.stream()[Symbol.asyncIterator]();
        await tx.transaction(async () => {
          expect((await rows.next()).value).toEqual({ id: "row" });
        });
        expect((await rows.next()).done).toBe(true);
      }),
    );
  });

  it("should reject a queued nested transaction when its signal aborts", async () => {
    await settlesWithin(
      connect().transaction(async (tx) => {
        const opened = gate();
        const first = tx.transaction(async (nested) => {
          await opened.wait;
          await nested.items.insert({ id: "first" });
        });
        const controller = new AbortController();
        const reason = new Error("no longer wanted");
        let ran = false;
        const second = tx.transaction(async () => void (ran = true), {
          signal: controller.signal,
        });
        const third = tx.transaction(async (nested) => {
          await nested.items.insert({ id: "third" });
        });
        await pause();
        controller.abort(reason);
        await expect(second).rejects.toBe(reason);
        await expect(tx.transaction(async () => {}, { signal: controller.signal })).rejects.toBe(
          reason,
        );
        opened.open();
        await Promise.all([first, third]);
        expect(ran).toBe(false);
      }),
    );
    expect(await stored()).toEqual(["first", "third"]);
  });

  it("should settle a queued sibling when the outer transaction fails", async () => {
    const results: Promise<unknown>[] = [];
    await expect(
      settlesWithin(
        connect().transaction(async (tx) => {
          results.push(
            tx.transaction(async () => {
              await pause();
              throw new Error("first fails");
            }),
            tx.transaction(async (nested) => {
              await nested.items.insert({ id: "second" });
            }),
          );
          await Promise.all(results);
        }),
      ),
    ).rejects.toThrow("first fails");
    expect((await settlesWithin(Promise.allSettled(results))).map(({ status }) => status)).toEqual([
      "rejected",
      "fulfilled",
    ]);
    expect(await stored()).toEqual([]);
  });

  it("should run the outer client inside a nested callback as part of it", async () => {
    await settlesWithin(
      connect().transaction(async (tx) => {
        await expect(
          tx.transaction(async () => {
            await tx.items.insert({ id: "statement" });
            await tx.transaction(async (inner) => {
              await inner.items.insert({ id: "savepoint" });
            });
            throw new Error("nested fails");
          }),
        ).rejects.toThrow("nested fails");
        await tx.items.insert({ id: "kept" });
      }),
    );
    expect(await stored()).toEqual(["kept"]);
  });

  it("should finish unawaited nested work before the outer transaction ends", async () => {
    let unawaited!: Promise<unknown>;
    await settlesWithin(
      connect().transaction(async (tx) => {
        unawaited = tx.transaction(async (nested) => {
          await pause();
          await nested.items.insert({ id: "late" }).catch(() => undefined);
        });
      }),
    );
    await settlesWithin(unawaited);
    await settlesWithin(connect().items.insert({ id: "after" }));
    expect(await stored()).toContain("after");
  });
});
