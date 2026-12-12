import { it } from "vite-plus/test";
import { sqlite } from "../src/sqlite";
import { assertValueConformance } from "./fixtures/value-conformance.fixture";

it("should preserve null, empty, binary and large values through SQLite binding and recover from constraints", async () => {
  const adapter = await sqlite({ filename: ":memory:" }).open();
  try {
    await assertValueConformance(adapter, "sqlite");
  } finally {
    await adapter.close?.();
  }
});
