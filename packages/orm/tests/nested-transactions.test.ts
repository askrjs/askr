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

  it("should keep the outer client's concurrent writes when a nested transaction fails", async () => {
    await settlesWithin(
      connect().transaction(async (tx) => {
        const failed = tx.transaction(async (nested) => {
          await nested.items.insert({ id: "failed" });
          await pause();
          throw new Error("nested fails");
        });
        await Promise.all([
          expect(failed).rejects.toThrow("nested fails"),
          pause(10).then(() => tx.items.insert({ id: "outer" })),
          tx.items.insert({ id: "outer-2" }),
        ]);
      }),
    );
    expect(await stored()).toEqual(["outer", "outer-2"]);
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
