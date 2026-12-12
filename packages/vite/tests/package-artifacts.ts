import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { readPackRecord } from "../../../tooling/pack.ts";

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run package artifact qualification through npm run pack:check.");
const result = readPackRecord(
  JSON.parse(
    execFileSync(process.execPath, [npmCli, "pack", "--ignore-scripts", "--dry-run", "--json"], {
      encoding: "utf8",
    }),
  ),
);

const packedFiles = new Set(result.files.map(({ path }) => normalize(path)));
assert.ok(packedFiles.has(normalize("LICENSE")), "Packed artifact must include LICENSE.");
assert.equal(
  readFileSync("LICENSE", "utf8").includes("\r"),
  false,
  "LICENSE included by npm pack must use LF line endings on every platform.",
);
const exports = JSON.parse(readFileSync("package.json", "utf8")).exports;
assert.deepEqual(exports, {
  ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
  "./server": { types: "./dist/server.d.ts", import: "./dist/server.js" },
  "./image": {
    types: "./dist/image.d.ts",
    node: "./dist/image-node.js",
    browser: "./dist/image.js",
    import: "./dist/image.js",
    default: "./dist/image.js",
  },
  "./package.json": "./package.json",
});
function targets(value) {
  return typeof value === "string" ? [value] : Object.values(value).flatMap(targets);
}
for (const target of targets(exports)) {
  const file = normalize(target.replace(/^\.\//, ""));
  if (!packedFiles.has(file))
    throw new Error(`Public export target is missing from packed artifact: ${target}`);
  readFileSync(file);
}
const imageExport = exports["./image"];
if (
  !imageExport ||
  typeof imageExport !== "object" ||
  imageExport.node !== "./dist/image-node.js" ||
  imageExport.browser !== "./dist/image.js" ||
  imageExport.import !== "./dist/image.js" ||
  imageExport.default !== "./dist/image.js"
) {
  throw new Error(
    "Responsive-image exports must keep Node metadata lookup out of browser bundles.",
  );
}
for (const required of [
  "dist/image.d.ts",
  "dist/image.js",
  "dist/image-node.d.ts",
  "dist/image-node.js",
]) {
  if (!packedFiles.has(normalize(required))) {
    throw new Error(`Packed artifact is missing responsive-image entry ${required}.`);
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

console.log(
  `PASS all4 export keys/conditions and ${packedFiles.size} packed files with source-map targets`,
);
