import { readPackRecord } from "../tooling/pack.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");

function consumer(t: test.TestContext, names: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "askr-consumer-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const npm = (args: string[], dir: string) =>
    execFileSync(process.execPath, [process.env.npm_execpath!, ...args], {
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
    const artifact = readPackRecord(packed);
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
  const probe = "scripts/installed-surface.ts";
  copyFileSync(join(root, "examples/provider-auth", probe), join(cwd, probe));
  execFileSync(process.execPath, [probe], { cwd });
});
