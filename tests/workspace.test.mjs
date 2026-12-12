import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");
const read = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
const { workspaces, private: isPrivate } = read("package.json");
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
    assert.equal(lock[dir].version, version, name);
    assert.equal(lock["node_modules/" + name].resolved, dir, name);
    if (packages.includes(dir)) {
      assert.equal(name, "@askrjs/" + dir.slice("packages/".length));
      assert.equal(manifest.repository.directory, dir);
      assert.equal(manifest.publishConfig.access, "public");
      assert.ok(!manifest.private);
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

function consumer(t, names) {
  const cwd = mkdtempSync(join(tmpdir(), "askr-consumer-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const npm = (args, dir) =>
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: dir,
      encoding: "utf8",
    });
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ private: true, type: "module" }));
  const archives = names.map((name) => {
    const packed = JSON.parse(
      npm(
        ["pack", "--json", "--ignore-scripts", "--pack-destination", cwd],
        join(root, "packages", name),
      ),
    );
    const [artifact] = Object.values(packed);
    assert.equal(artifact.name, "@askrjs/" + name);
    return join(cwd, artifact.filename);
  });
  npm(
    ["install", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", ...archives],
    cwd,
  );
  const installed = JSON.parse(readFileSync(join(cwd, "package-lock.json"), "utf8")).packages;
  const askr = Object.keys(installed).filter((key) => key.includes("node_modules/@askrjs/"));
  assert.deepEqual(askr.sort(), names.map((name) => "node_modules/@askrjs/" + name).sort());
  for (const key of askr) {
    assert.ok(!installed[key].link);
    assert.match(installed[key].resolved, /^file:/);
  }
  return cwd;
}

for (const names of [["askr"], ["askr", "ui"]]) {
  test("install only " + names.join(" + "), (t) => {
    const cwd = consumer(t, names);
    const imports = names.map((name) => `import "@askrjs/${name}";`).join("\n");
    execFileSync(process.execPath, ["--input-type=module", "-e", imports], { cwd });
  });
}

test("provider example resolves installed package exports outside the workspace", (t) => {
  const cwd = consumer(t, ["askr", "auth", "node", "schema", "server", "vite"]);
  mkdirSync(join(cwd, "scripts"));
  const probe = "scripts/installed-surface.mjs";
  copyFileSync(join(root, "examples/provider-auth", probe), join(cwd, probe));
  execFileSync(process.execPath, [probe], { cwd });
});
