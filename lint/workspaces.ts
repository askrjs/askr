import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
const { workspaces, private: isPrivate }: { workspaces: string[]; private: boolean } =
  read("package.json");
const packages = workspaces.filter((dir) => dir.startsWith("packages/"));

function validateWorkspaces() {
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
}

function validateSuites() {
  const scripts: Record<string, string> = read("package.json").scripts;
  const commands = Object.entries(scripts)
    .filter(([key]) => key.startsWith("check:"))
    .flatMap(([, command]) => command.split(" && "));
  const assigned = (script: string) =>
    commands
      .filter((command) => command.startsWith(`npm run ${script} -w `))
      .flatMap((command) => command.split(" -w ").slice(1))
      .map((workspace) => workspace.split(" ")[0]);
  const expected = packages.map((dir) => {
    const manifest = read(dir + "/package.json");
    assert.ok(manifest.scripts.verify, dir);
    return manifest.name;
  });
  const split = assigned("verify:node");
  assert.deepEqual([...assigned("verify"), ...split].sort(), expected.sort());
  assert.deepEqual(assigned("test:browser").sort(), split.sort());
}

validateWorkspaces();
validateSuites();
