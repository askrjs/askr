import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const repository = fileURLToPath(new URL("../", import.meta.url));

test("packed Vite+ lint checks installed typed clients and selected route registries", () => {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run the installed package test through npm.");
  const root = mkdtempSync(join(tmpdir(), "askr-lint-installed-"));

  function run(args: string[], cwd: string, exitCode = 0): string {
    const result = spawnSync(process.execPath, args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
      timeout: 65_000,
    });
    if (result.error) throw result.error;
    expect(result.status, result.stderr || result.stdout).toBe(exitCode);
    return result.stdout;
  }

  function put(name: string, value: string): void {
    writeFileSync(join(root, name), value);
  }

  try {
    const packed = run([npm, "pack", "--ignore-scripts", "--pack-destination", root], repository);
    const filename = packed.trim().split(/\r?\n/).at(-1)!;
    const producer = JSON.parse(readFileSync(join(repository, "package.json"), "utf8"));
    put(
      "package.json",
      JSON.stringify({
        name: "askr-lint-installed",
        private: true,
        type: "module",
        devDependencies: {
          "@askrjs/askr": "0.5.0",
          "@askrjs/fetch": "^0.5.0",
          "@askrjs/lint": `file:./${filename}`,
          "vite-plus": producer.devDependencies["vite-plus"],
          typescript: "npm:@typescript/typescript6@^6.0.2",
        },
        overrides: producer.overrides,
      }),
    );
    put(
      "vite.config.mjs",
      [
        'import { askrLint } from "@askrjs/lint";',
        "export default { lint: { ...askrLint, settings: {",
        '  askr: { protectedRegistries: [{ file: "src/routes.ts", export: "reports" }] },',
        "} } };",
      ].join("\n"),
    );
    put(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          strict: true,
          noEmit: true,
          types: [],
        },
        include: ["src"],
      }),
    );
    run([npm, "install", "--no-audit", "--no-fund", "--ignore-scripts"], root);

    mkdirSync(join(root, "src"));
    const binary = join(root, "node_modules", "vite-plus", "bin", "vp");
    const compiler = join(root, "node_modules", "typescript", "bin", "tsc6");
    for (const valid of [false, true]) {
      const routeOptions = valid ? "{ auth: () => ({ allowed: true }) }" : "{}";
      put(
        "src/routes.ts",
        [
          'import { createRouteRegistry, route, group } from "@askrjs/askr/router";',
          "const View = () => null;",
          "export const reports = createRouteRegistry(() => {",
          `  group(${routeOptions}, () => { route("/reports", View); });`,
          "});",
          'export const publicRoutes = createRouteRegistry(() => route("/public", View));',
        ].join("\n"),
      );
      put(
        "src/records.ts",
        [
          'import { createQuery, createMutation } from "@askrjs/askr/data";',
          'import { createClient, createFetch, defineApi, get, json } from "@askrjs/fetch";',
          'const api = defineApi({ records: get("/api/records").returns(json<readonly string[]>()) });',
          "const client = createClient(api);",
          "const request = createFetch();",
          "export function Records() {",
          `  return createQuery({ key: "records", fetch: (${valid ? "{ signal }" : ""}) => client.records(${valid ? "{ signal }" : ""}) });`,
          "}",
          "export function Save() {",
          `  return createMutation({ action: (input: string${valid ? ", { signal }" : ""}) => request({ url: "/api/records", method: "POST", body: input${valid ? ", signal" : ""} }) });`,
          "}",
        ].join("\n"),
      );
      run([compiler, "-p", "tsconfig.json"], root);
      const report = JSON.parse(
        run([binary, "lint", "--deny-warnings", "--format", "json"], root, valid ? 0 : 1),
      ) as {
        diagnostics: { code?: string; filename: string; severity: string }[];
      };
      expect(report.diagnostics.filter(({ code }) => !code)).toEqual([]);
      const findings = report.diagnostics
        .filter(({ code }) => code?.startsWith("askr("))
        .map(
          ({ code, filename, severity }) => `${filename.replaceAll("\\", "/")}:${code}:${severity}`,
        )
        .sort();
      expect(findings).toEqual(
        valid
          ? []
          : [
              "src/records.ts:askr(data-cancellation):warning",
              "src/records.ts:askr(data-cancellation):warning",
              "src/routes.ts:askr(route-access-policy):warning",
            ],
      );
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}, 120_000);
