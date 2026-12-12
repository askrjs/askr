import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
const { workspaces, private: isPrivate }: { workspaces: string[]; private: boolean } =
  read("package.json");
const packages = workspaces.filter((dir) => dir.startsWith("packages/"));

test("all packages build after their local dependencies and only packages are publishable", () => {
  assert.equal(isPrivate, true);
  const lock = read("package-lock.json").packages;
  for (const base of ["packages", "examples"]) {
    for (const dir of readdirSync(join(root, base), { withFileTypes: true })) {
      if (
        dir.isDirectory() &&
        dir.name !== "node_modules" &&
        dir.name !== "dist" &&
        readdirSync(join(root, base, dir.name)).includes("package.json")
      ) {
        assert.ok(workspaces.includes(base + "/" + dir.name), dir.name);
      }
    }
  }
  const built = new Set();
  for (const dir of workspaces) {
    const manifest = read(dir + "/package.json");
    const { name, version } = manifest;
    assert.equal(manifest.packageManager, undefined, name);
    for (const local of ["package-lock.json", ".github", ".githooks", ".npmrc"]) {
      assert.ok(!readdirSync(join(root, dir)).includes(local), dir + "/" + local);
    }
    assert.equal(lock[dir].version, version, name);
    assert.equal(lock["node_modules/" + name].resolved, dir, name);
    if (packages.includes(dir)) {
      assert.equal(name, "@askrjs/" + dir.slice("packages/".length));
      assert.equal(manifest.repository.directory, dir);
      assert.equal(manifest.publishConfig.access, "public");
      assert.ok(!manifest.private);
      for (const script of ["build", "lint", "fmt", "typecheck", "test", "check", "pack:check"]) {
        assert.ok(manifest.scripts[script], name + " is missing " + script);
      }
      for (const tool of ["vite-plus", "vitest", "publint", "@typescript/native"]) {
        assert.equal(manifest.devDependencies?.[tool], undefined, name + " duplicates " + tool);
      }
    } else {
      assert.equal(manifest.private, true, name);
    }
    for (const field of [
      "dependencies",
      "peerDependencies",
      "devDependencies",
      "optionalDependencies",
    ]) {
      for (const dep of Object.keys(manifest[field] ?? {})) {
        if (!dep.startsWith("@askrjs/")) continue;
        assert.ok(built.has(dep), `${dep} must build before ${name}`);
        assert.ok(!lock[`${dir}/node_modules/${dep}`], `${name} uses a registry copy of ${dep}`);
      }
    }
    built.add(name);
  }
});

test("the workspace tsc executable selects TypeScript 7", () => {
  const version = execFileSync("tsc", ["--version"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  assert.match(version, /^Version 7\./);
});

test("each published workspace has one CI suite", () => {
  const scripts: Record<string, string> = read("package.json").scripts;
  const assigned = Object.entries(scripts)
    .filter(([key, command]) => key.startsWith("check:") && command.startsWith("npm run verify"))
    .flatMap(([, command]) => command.split(" -w ").slice(1))
    .filter((name) => name.startsWith("@askrjs/"));
  const expected = packages.map((dir) => {
    const manifest = read(dir + "/package.json");
    assert.ok(manifest.scripts.verify, dir);
    return manifest.name;
  });
  assert.deepEqual(assigned.sort(), expected.sort());
});
