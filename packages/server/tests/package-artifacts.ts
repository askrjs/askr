import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { readPackRecord } from "../../../tooling/pack.ts";

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("npm_execpath is unavailable; run this check through npm");
const result = readPackRecord(
  JSON.parse(
    execFileSync(process.execPath, [npmCli, "pack", "--ignore-scripts", "--dry-run", "--json"], {
      encoding: "utf8",
    }),
  ),
);

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const dependencies = Object.keys(manifest.dependencies ?? {}).sort();
const allowedDependencies = ["@askrjs/auth", "@askrjs/schema"];
if (JSON.stringify(dependencies) !== JSON.stringify(allowedDependencies)) {
  throw new Error(`Unexpected production dependencies: ${dependencies.join(", ")}`);
}

const packedFiles = new Set(result.files.map(({ path }) => normalize(path)));
for (const expected of [
  "dist/testing.js",
  "dist/testing.d.ts",
  "CHANGELOG.md",
  "docs/0.5.0-hardening.md",
  "docs/0.5.0-api.md",
  "docs/provider-sessions.md",
]) {
  if (!packedFiles.has(normalize(expected))) {
    throw new Error(`Packed artifact is missing ${expected}.`);
  }
}
if (
  manifest.exports?.["./testing"]?.import !== "./dist/testing.js" ||
  manifest.exports?.["./testing"]?.types !== "./dist/testing.d.ts"
) {
  throw new Error("package.json must expose the built @askrjs/server/testing entry point.");
}
for (const file of packedFiles) {
  if (
    file !== normalize("LICENSE") &&
    file !== normalize("README.md") &&
    file !== normalize("package.json") &&
    file !== normalize("CHANGELOG.md") &&
    file !== normalize("docs/0.5.0-hardening.md") &&
    file !== normalize("docs/0.5.0-api.md") &&
    file !== normalize("docs/provider-sessions.md") &&
    !file.startsWith(`${normalize("dist")}\\`) &&
    !file.startsWith(`${normalize("dist")}/`)
  ) {
    throw new Error(`Unexpected packed file ${file}.`);
  }
}
const sourceMappingPattern = /[#@]\s*sourceMappingURL=([^\s*]+)/gu;

for (const file of result.files) {
  if (!/\.(?:css|d\.ts|js)$/u.test(file.path)) continue;

  const source = readFileSync(file.path, "utf8");
  for (const match of source.matchAll(sourceMappingPattern)) {
    const reference = match[1];
    if (reference.startsWith("data:")) continue;
    if (/^[a-z][a-z\d+.-]*:/iu.test(reference)) {
      throw new Error(`${file.path} references external source map ${reference}.`);
    }

    const mapPath = normalize(join(dirname(file.path), decodeURIComponent(reference)));
    if (!packedFiles.has(mapPath)) {
      throw new Error(`${file.path} references missing packed source map ${mapPath}.`);
    }
  }
}
