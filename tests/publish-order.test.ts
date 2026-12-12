import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";

const script = fileURLToPath(new URL("../tooling/publish-order.ts", import.meta.url));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function packagesRoot() {
  const root = mkdtempSync(join(tmpdir(), "askr-publish-order-"));
  roots.push(root);
  return root;
}

function manifest(root: string, dir: string, value: Record<string, unknown>) {
  mkdirSync(join(root, dir));
  writeFileSync(join(root, dir, "package.json"), JSON.stringify(value));
}

function order(root: string) {
  return spawnSync(process.execPath, [script, root], { encoding: "utf8" });
}

describe("coordinated package publish order", () => {
  it("should include public Askr packages and leave private applications out of publication", () => {
    const root = packagesRoot();
    manifest(root, "schema", { name: "@askrjs/schema" });
    manifest(root, "examples", {
      name: "@askrjs/examples",
      private: true,
    });
    manifest(root, "website", { name: "website" });
    manifest(root, "destroyer", { name: "destroyer", private: true });
    const result = order(root);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "wave 1: schema\n");
  });

  it("should order runtime and optional peer dependencies while excluding development edges", () => {
    const root = packagesRoot();
    manifest(root, "auth", { name: "@askrjs/auth" });
    manifest(root, "askr", {
      name: "@askrjs/askr",
      peerDependencies: { "@askrjs/auth": ">=0.5.0 <0.6.0" },
      peerDependenciesMeta: { "@askrjs/auth": { optional: true } },
      devDependencies: { "@askrjs/node": ">=0.5.0 <0.6.0" },
    });
    manifest(root, "node", {
      name: "@askrjs/node",
      dependencies: { "@askrjs/askr": ">=0.5.0 <0.6.0" },
    });
    const result = order(root);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "wave 1: auth\nwave 2: askr\nwave 3: node\n");
  });

  it("should reject duplicate packages in separate directories", () => {
    const root = packagesRoot();
    manifest(root, "review-one", { name: "@askrjs/cli" });
    manifest(root, "review-two", { name: "@askrjs/cli" });
    const result = order(root);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Duplicate package @askrjs\/cli/);
    assert.match(result.stderr, /review-one/);
    assert.match(result.stderr, /review-two/);
  });

  it("should reject a runtime dependency cycle without printing a partial publication order", () => {
    const root = packagesRoot();
    manifest(root, "auth", {
      name: "@askrjs/auth",
      dependencies: { "@askrjs/askr": ">=0.5.0 <0.6.0" },
    });
    manifest(root, "askr", {
      name: "@askrjs/askr",
      dependencies: { "@askrjs/auth": ">=0.5.0 <0.6.0" },
    });
    const result = order(root);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Dependency cycle among: @askrjs\/askr, @askrjs\/auth/);
  });

  it("should explain when the root contains no publishable Askr packages", () => {
    const root = packagesRoot();
    manifest(root, "website", { name: "website", private: true });
    const result = order(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /No publishable @askrjs package manifests/);
  });
});
