import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { minVersion } from "semver";
import ts from "typescript";
import { readPackRecord } from "../../../tooling/pack.ts";

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("npm_execpath is unavailable; run this check through npm");
const root = process.cwd();
const npm = (args: string[], options: import("node:child_process").ExecFileSyncOptions) =>
  execFileSync(process.execPath, [npmCli!, ...args], { ...options, encoding: "utf8" });
const contract = JSON.parse(await readFile("tests/public-contract.json", "utf8"));
const directory = await mkdtemp(join(tmpdir(), "askr-node-consumer-"));
try {
  const packed = readPackRecord(
    JSON.parse(
      npm(["pack", "--ignore-scripts", "--json", "--pack-destination", directory], {
        encoding: "utf8",
      }),
    ),
  );
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  const { dependencies } = JSON.parse(await readFile("package.json", "utf8"));
  const nodeTypes = minVersion(dependencies["@types/node"]);
  assert.ok(nodeTypes);
  npm(
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      join(directory, packed.filename),
      `@types/node@${nodeTypes.version}`,
    ],
    { cwd: directory, stdio: "pipe" },
  );
  const manifest = JSON.parse(
    await readFile(join(directory, "node_modules/@askrjs/node/package.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(manifest.exports).sort(), contract.exportKeys);
  const fixture = join(directory, "contract.ts");
  const surfaces = Object.keys(contract.entrypoints);
  await writeFile(
    fixture,
    `${await readFile("tests/types/public-contract.ts", "utf8")}\n${surfaces.map((name, index) => `import * as Surface${index} from ${JSON.stringify(name)}; void Surface${index};`).join("\n")}\n`,
  );
  await writeFile(
    join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        types: ["node"],
        lib: ["ES2022", "DOM", "DOM.Iterable"],
      },
      files: ["contract.ts"],
    }),
  );
  // Import the MCP subpath alone so the main entry's WebSocket types cannot
  // supply Node declarations missing from the MCP entry.
  await writeFile(
    join(directory, "mcp.ts"),
    'import { connectMcpStdio } from "@askrjs/node/mcp";\nvoid connectMcpStdio;\n',
  );
  await writeFile(
    join(directory, "tsconfig.mcp.json"),
    JSON.stringify({
      extends: "./tsconfig.json",
      compilerOptions: { types: [] },
      files: ["mcp.ts"],
    }),
  );
  for (const config of ["tsconfig.json", "tsconfig.mcp.json"]) {
    execFileSync(
      process.execPath,
      [join(root, "../../node_modules/@typescript/native/bin/tsc"), "-p", config],
      { cwd: directory, stdio: "inherit" },
    );
  }
  const program = ts.createProgram([fixture], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    types: ["node"],
    typeRoots: [join(directory, "node_modules/@types")],
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(
    diagnostics.length,
    0,
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (file) => file,
      getCurrentDirectory: () => directory,
      getNewLine: () => "\n",
    }),
  );
  const checker = program.getTypeChecker();
  for (const [name, surface] of Object.entries<{ values: string[]; types: string[] }>(
    contract.entrypoints,
  )) {
    const declaration = program
      .getSourceFile(fixture)
      ?.statements.filter(ts.isImportDeclaration)
      .find(
        (statement) =>
          ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === name,
      );
    assert.ok(declaration);
    const symbol = checker.getSymbolAtLocation(declaration.moduleSpecifier);
    assert.ok(symbol);
    const names = checker
      .getExportsOfModule(symbol)
      .map((symbol) => symbol.name)
      .sort();
    assert.deepEqual(names, [...surface.values, ...surface.types].sort(), name);
  }
  await writeFile(
    join(directory, "runtime.ts"),
    `${await readFile("fixtures/packed-runtime.ts", "utf8")}\nfor (const path of ${JSON.stringify(contract.privateSubpaths)}) await assert.rejects(import('@askrjs/node/' + path), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });\n`,
  );
  execFileSync(process.execPath, [join(directory, "runtime.ts")], {
    cwd: directory,
    stdio: "pipe",
    timeout: 20_000,
  });
  await writeFile(
    join(directory, "diagnostics.ts"),
    await readFile("fixtures/packed-diagnostics.ts", "utf8"),
  );
  execFileSync(process.execPath, [join(directory, "diagnostics.ts")], {
    cwd: directory,
    stdio: "pipe",
    timeout: 20_000,
  });
  await writeFile(
    join(directory, "output-failure.ts"),
    await readFile("fixtures/packed-output-failure.ts", "utf8"),
  );
  execFileSync(process.execPath, [join(directory, "output-failure.ts")], {
    cwd: directory,
    stdio: "pipe",
    timeout: 20_000,
  });
  console.log(
    JSON.stringify({
      normalInstall: true,
      declarationNames: 13,
      removedNames: contract.removed.length,
      privateSubpaths: contract.privateSubpaths.length,
      compilers: [
        ts.version,
        JSON.parse(
          await readFile(join(root, "../../node_modules/@typescript/native/package.json"), "utf8"),
        ).version,
      ],
      runtime: [
        "real HTTP",
        "HTML cache policy",
        "real MCP",
        "cleanup",
        "asynchronous diagnostics failure after close",
        "asynchronous protocol output failure after close",
      ],
    }),
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
