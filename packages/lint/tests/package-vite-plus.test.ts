import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import plugin, { askrLint } from "@askrjs/lint";
import { ruleCatalog, runAnalysis } from "@askrjs/lint/project";

test("the Vite+ preset enables every migrated rule", () => {
  const ids = ruleCatalog.map(({ id }) => id).sort();
  expect(ids).toHaveLength(44);
  expect(
    Object.keys(plugin.rules)
      .map((key) => `askr/${key}`)
      .sort(),
  ).toEqual(ids);
  expect(Object.keys(askrLint.rules).sort()).toEqual(ids);
});

test("plain vp lint reports workspace and source findings in the owning file", async () => {
  const root = mkdtempSync(join(tmpdir(), "askr-lint-vite-plus-"));
  try {
    const put = (name: string, contents: string) => writeFileSync(join(root, name), contents);
    const binary = fileURLToPath(
      new URL("../../../node_modules/vite-plus/bin/vp", import.meta.url),
    );
    const specifier = fileURLToPath(new URL("../dist/index.js", import.meta.url));
    put("package.json", '{"name":"fixture","type":"module"}\n');
    mkdirSync(join(root, "node_modules", "dependency"), { recursive: true });
    put("node_modules/dependency/index.ts", "this is deliberately invalid syntax @@@");
    put(
      "vite.config.mjs",
      JSON.stringify({
        lint: {
          ...askrLint,
          jsPlugins: [{ name: "askr", specifier }],
          settings: {
            askr: { protectedRegistries: [{ file: "routes.ts", export: "reports" }] },
          },
        },
      }).replace(/^/, "export default "),
    );
    put("spa.ts", 'import { createSPA } from "@askrjs/askr/boot"; void createSPA({});\n');
    put("island.ts", 'import { createIsland } from "@askrjs/askr/boot"; void createIsland({});\n');
    put(
      "routes.ts",
      'import { createRouteRegistry } from "@askrjs/askr/router";\nimport { register } from "./register";\nexport const reports = createRouteRegistry(register);\n',
    );
    put(
      "register.ts",
      'import { route } from "@askrjs/askr/router";\nexport function register() { route("/reports", () => null, { loader: () => fetch("/reports") }); }\n',
    );
    put(
      "view.tsx",
      'import { For as Rows } from "@askrjs/askr/control";\nexport const view = <Rows each={[1]} by={(_, index) => index}>{item => item}</Rows>;\n',
    );

    put(
      "mutations.ts",
      'import { createMutation } from "@askrjs/askr/data"; createMutation({action: async () => 1, affects: () => ["reports"]});',
    );
    put(
      "watch.ts",
      'import { watch } from "@askrjs/askr/resources"; watch(() => 1, () => fetch("/reports"));',
    );

    const lint = spawnSync(process.execPath, [binary, "lint", "--format", "json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(lint.stderr).toBe("");
    expect(lint.status).toBe(1);
    const report = JSON.parse(lint.stdout) as {
      diagnostics: { code?: string; filename: string }[];
    };
    expect(report.diagnostics.filter(({ code }) => !code)).toEqual([]);
    const actual = report.diagnostics
      .filter(({ code }) => code?.startsWith("askr("))
      .map((diagnostic) => ({
        ...diagnostic,
        filename: diagnostic.filename.replaceAll("\\", "/"),
      }));
    expect(actual).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "askr(stable-key)", filename: "view.tsx" }),
        expect.objectContaining({ code: "askr(execution-model)", filename: "island.ts" }),
        expect.objectContaining({ code: "askr(route-access-policy)", filename: "register.ts" }),
        expect.objectContaining({
          code: "askr(route-loader-cancellation)",
          filename: "register.ts",
        }),
        expect.objectContaining({ code: "askr(mutation-invalidation)", filename: "mutations.ts" }),
        expect.objectContaining({ code: "askr(watch-cancellation)", filename: "watch.ts" }),
      ]),
    );
    const baseline = await runAnalysis({ cwd: root });
    expect(actual).toHaveLength(baseline.summary.diagnostics + 1);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
