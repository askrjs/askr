import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createDatabaseClient } from "../src/client";
import { table, text } from "../src/index";
import {
  describeDatabases,
  pause,
  settlesWithin,
  type TestDatabase,
} from "./fixtures/databases.fixture";

const items = table("orm_abandoned_items", { id: text().primaryKey() });
const ended = /transaction has ended/i;

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

describeDatabases("an outer transaction that rejects", ["orm_abandoned_items"], (open) => {
  let database: TestDatabase;
  const connect = () => createDatabaseClient({ items }, database.adapter);
  const stored = async () => (await connect().items.all()).map(({ id }) => id).sort();

  beforeEach(async () => {
    database = await open({ max: 1 });
    await database.adapter.execute({
      text: "CREATE TABLE orm_abandoned_items (id text PRIMARY KEY)",
      values: [],
    });
  });
  afterEach(async () => {
    await database.close();
  });

  it("should not wait for a nested transaction that never settles", async () => {
    const reason = new Error("timed out");
    await settlesWithin(
      expect(
        connect().transaction(async (tx) => {
          await tx.items.insert({ id: "outer" });
          await Promise.race([
            tx.transaction(async (nested) => {
              await nested.items.insert({ id: "nested" });
              await gate().wait;
            }),
            pause().then(() => Promise.reject(reason)),
          ]);
        }),
      ).rejects.toBe(reason),
    );
    await settlesWithin(connect().items.insert({ id: "after" }));
    expect(await stored()).toEqual(["after"]);
  });

  it("should refuse later work from abandoned and queued nested transactions", async () => {
    const resume = gate();
    let running!: Promise<unknown>;
    let queued!: Promise<unknown>;
    let ran = false;
    const attempts: Promise<unknown>[] = [];
    await settlesWithin(
      expect(
        connect().transaction(async (tx) => {
          running = tx.transaction(async (nested) => {
            await resume.wait;
            attempts.push(
              nested.items.insert({ id: "late" }),
              nested.transaction(async () => {}),
              nested.items.stream()[Symbol.asyncIterator]().next(),
            );
            await Promise.allSettled(attempts);
            await expect(tx.items.insert({ id: "late-outer" })).rejects.toThrow(/no longer active/);
          });
          queued = tx.transaction(async () => void (ran = true));
          running.catch(() => {});
          queued.catch(() => {});
          await pause();
          throw new Error("outer fails");
        }),
      ).rejects.toThrow("outer fails"),
    );
    await settlesWithin(expect(queued).rejects.toThrow(ended));
    await settlesWithin(connect().items.insert({ id: "after" }));
    resume.open();
    await settlesWithin(expect(running).rejects.toThrow(ended));
    for (const attempt of attempts) await expect(attempt).rejects.toThrow(ended);
    expect(ran).toBe(false);
    await settlesWithin(connect().items.insert({ id: "later" }));
    expect(await stored()).toEqual(["after", "later"]);
  });

  it("should end an abandoned nested transaction's open stream", async () => {
    const resume = gate();
    let running!: Promise<unknown>;
    await connect().items.insertMany([{ id: "a" }, { id: "b" }]);
    await settlesWithin(
      expect(
        connect().transaction(async (tx) => {
          running = tx.transaction(async (nested) => {
            for await (const _ of nested.items.stream()) await resume.wait;
          });
          running.catch(() => {});
          await pause();
          throw new Error("outer fails");
        }),
      ).rejects.toThrow("outer fails"),
    );
    resume.open();
    await settlesWithin(expect(running).rejects.toThrow(ended));
    await settlesWithin(connect().items.insert({ id: "after" }));
  });

  it.each(["resolves", "rejects"])(
    "should report no unhandled rejection for unawaited work when the callback %s",
    async (outcome) => {
      const unhandled: unknown[] = [];
      const record = (error: unknown) => unhandled.push(error);
      process.on("unhandledRejection", record);
      try {
        const result = connect().transaction(async (tx) => {
          void tx.items.insert({ id: "statement" });
          // PostgreSQL has always rejected an unawaited nested transaction that
          // outlives a resolved outer one; this one is waited for.
          void tx.transaction(async (nested) => {
            await pause();
            await nested.items.all();
          });
          void tx.transaction(async () => {});
          if (outcome === "rejects") throw new Error("outer fails");
        });
        await settlesWithin(result.catch(() => {}));
        await pause(100);
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", record);
      }
    },
  );
});
