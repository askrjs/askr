import assert from "node:assert/strict";
import { globSync, readFileSync, readdirSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, resolve } from "node:path";
import { satisfies } from "semver";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
const {
  workspaces,
  private: isPrivate,
  engines,
}: { workspaces: string[]; private: boolean; engines: { node: string } } = read("package.json");
const packages = workspaces.filter((dir) => dir.startsWith("packages/"));

// Hoisting can hide missing dependencies in both the emitted JS and public types.
function validatePublishedImports(dir: string, dependencies: Set<string>) {
  const cwd = join(root, dir);
  for (const file of globSync("dist/**/*.{js,mjs,cjs,d.ts,d.mts,d.cts}", { cwd })) {
    const text = readFileSync(join(cwd, file), "utf8");
    for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
      if (fileName.startsWith(".") || fileName.startsWith("#") || isBuiltin(fileName)) continue;
      const name = fileName.split("/", fileName.startsWith("@") ? 2 : 1).join("/");
      assert.ok(dependencies.has(name), `${dir}/${file} imports undeclared dependency ${name}`);
    }
  }
}

function validateWorkspaces() {
  assert.equal(isPrivate, true);
  assert.ok(satisfies(process.versions.node, engines.node), `Use Node ${engines.node}`);
  for (const dir of [
    ...workspaces,
    ...globSync("packages/cli/templates/*", { cwd: root }),
    "packages/vite/examples/vite-plus",
  ]) {
    assert.equal(read(dir + "/package.json").engines?.node, engines.node, dir);
  }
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
  const built = new Map<string, string>();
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
      validatePublishedImports(
        dir,
        new Set([
          name,
          ...Object.keys(manifest.dependencies ?? {}),
          ...Object.keys(manifest.peerDependencies ?? {}),
          ...Object.keys(manifest.optionalDependencies ?? {}),
        ]),
      );
    } else {
      assert.equal(manifest.private, true, name);
    }
    for (const field of [
      "dependencies",
      "peerDependencies",
      "devDependencies",
      "optionalDependencies",
    ]) {
      for (const [dep, range] of Object.entries<string>(manifest[field] ?? {})) {
        if (!dep.startsWith("@askrjs/")) continue;
        const version = built.get(dep);
        assert.ok(version, `${dep} must build before ${name}`);
        assert.ok(
          satisfies(version, range),
          `${name} requires ${dep}@${range}, workspace has ${version}`,
        );
        assert.ok(!lock[`${dir}/node_modules/${dep}`], `${name} uses a registry copy of ${dep}`);
      }
    }
    built.set(name, version);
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
