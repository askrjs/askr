import assert from "node:assert/strict";
import test from "node:test";
import { readPackRecord } from "../tooling/pack.ts";

test("npm pack accepts a single array or keyed result", () => {
  const record = { filename: "package.tgz", files: [{ path: "dist/index.js" }] };
  assert.deepEqual(readPackRecord(JSON.stringify([record])), record);
  assert.equal(readPackRecord([record]), record);
  assert.equal(readPackRecord({ package: record }), record);
  for (const value of [[], [record, record], {}, null, "null"]) {
    assert.throws(() => readPackRecord(value), /Expected one packed artifact/);
  }
  assert.throws(() => readPackRecord("bad json"), /invalid JSON/);
  for (const value of [{ files: [] }, { ...record, files: [{ path: 1 }] }]) {
    assert.throws(() => readPackRecord([value]), /invalid artifact record/);
  }
});
