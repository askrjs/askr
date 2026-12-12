import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("the workspace tsc executable selects TypeScript 7", () => {
  const version = execFileSync("tsc", ["--version"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  assert.match(version, /^Version 7\./);
});
