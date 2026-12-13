import assert from "node:assert/strict";
import test from "node:test";
import { nextVersion } from "../tooling/bump.ts";

test("a coordinated bump increments the highest package version once", () => {
  const versions = ["0.5.3", "0.6.0", "0.1.1"];
  assert.equal(nextVersion(versions, []), "0.6.1");
  for (const prefix of ["", "--"]) {
    assert.equal(nextVersion(versions, [prefix + "patch"]), "0.6.1");
    assert.equal(nextVersion(versions, [prefix + "minor"]), "0.7.0");
    assert.equal(nextVersion(versions, [prefix + "major"]), "1.0.0");
  }
  assert.equal(nextVersion(versions, ["0.7.0-rc.1"]), "0.7.0-rc.1");
});

test("invalid or conflicting bump requests cannot silently increment the release", () => {
  for (const args of [["--minro"], ["minor", "major"], ["0.6.0"], ["0.5.9"], ["v0.7.0"]]) {
    assert.throws(() => nextVersion(["0.6.0"], args));
  }
});
