import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import type { DatabaseAdapter } from "../src/adapter";
import { describeDatabases, type TestDatabase } from "./fixtures/databases.fixture";

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

/** How many of the values are still reachable. */
async function retained(references: readonly WeakRef<object>[]): Promise<number> {
  // A WeakRef keeps its target until the job that created it has ended.
  for (let pass = 0; pass < 3; pass += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    collectGarbage();
  }
  return references.filter((reference) => reference.deref()).length;
}

describeDatabases("finished nested transactions", [], (open) => {
  let database: TestDatabase;

  beforeEach(async () => {
    database = await open();
  });
  afterEach(async () => {
    await database.close();
  });

  /** Returns weak references to what twenty sequential nested transactions returned or threw. */
  async function run(parent: DatabaseAdapter, fails: boolean, signal?: AbortSignal) {
    const references: WeakRef<object>[] = [];
    for (let index = 0; index < 20; index += 1) {
      const nested = parent.transaction(
        async () => {
          if (fails) throw new Error("nested fails");
          return { index };
        },
        signal ? { signal } : {},
      );
      references.push(new WeakRef(await nested.catch((error: Error) => error)));
    }
    return references;
  }

  it.each([
    ["results", false],
    ["errors", true],
  ])("should not keep their %s while the outer transaction runs", async (_, fails) => {
    const { signal } = new AbortController();
    await database.adapter.transaction(async (tx) => {
      expect(await retained(await run(tx, fails))).toBe(0);
      expect(await retained(await run(tx, fails, signal))).toBe(0);
      await tx.transaction(async (nested) => {
        expect(await retained(await run(nested, fails))).toBe(0);
      });
    });
  });
});
