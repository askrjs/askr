import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { runAnalysis } from "../src/analysis/runner";
import { writeFileChanges } from "../src/file-changes";

const roots: string[] = [];

async function workspaceFixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-analyze-cli-"));
  roots.push(root);
  await fs.writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "root", workspaces: ["packages/*"] }, null, 2)}\n`,
  );
  await fs.writeFile(path.join(root, "tsconfig.json"), '{"include":[]}\n');
  for (const name of ["a", "b"]) {
    const directory = path.join(root, "packages", name);
    await fs.mkdir(path.join(directory, "src"), { recursive: true });
    await fs.writeFile(
      path.join(directory, "package.json"),
      `${JSON.stringify({ name, dependencies: { "@askrjs/askr": "^0.0.70" } }, null, 2)}\n`,
    );
    await fs.writeFile(
      path.join(directory, "tsconfig.json"),
      `${JSON.stringify(
        {
          compilerOptions: {
            jsx: "react-jsx",
            jsxImportSource: "@askrjs/askr",
            module: "ESNext",
            moduleResolution: "Bundler",
          },
          include: ["src"],
        },
        null,
        2,
      )}\n`,
    );
    await fs.writeFile(
      path.join(directory, "src", "page.tsx"),
      `import { state } from "@askrjs/askr";\nconst ${name} = state(0);\n`,
    );
  }
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("workspace analysis", () => {
  it("should move lazy controls and query contracts to their canonical subpaths", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-analyze-imports-"));
    roots.push(root);
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "fixture" }, null, 2)}\n`,
    );
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      `${JSON.stringify(
        {
          compilerOptions: {
            jsx: "react-jsx",
            jsxImportSource: "@askrjs/askr",
            module: "ESNext",
            moduleResolution: "Bundler",
          },
          include: ["src"],
        },
        null,
        2,
      )}\n`,
    );
    const filePath = path.join(root, "src", "imports.tsx");
    await fs.writeFile(
      filePath,
      'import { For, createQueryCollection, createQuery as query, resource, state as cell, type QueryDefinition } from "@askrjs/askr";\n',
    );

    const report = await runAnalysis({ cwd: root, workspacePatterns: [], check: false });
    expect(report.appliedFixes).toContainEqual(
      expect.objectContaining({ ruleId: "askr/import-subpath", file: "src/imports.tsx" }),
    );
    expect(await fs.readFile(filePath, "utf8")).toBe(
      [
        'import { state as cell } from "@askrjs/askr";',
        'import { For } from "@askrjs/askr/control";',
        'import { createQueryCollection, createQuery as query, type QueryDefinition } from "@askrjs/askr/data";',
        'import { resource } from "@askrjs/askr/resources";',
        "",
      ].join("\n"),
    );
  });

  it("should scan all workspaces by default and filter repeated selections deterministically", async () => {
    const root = await workspaceFixture();
    const all = await runAnalysis({ cwd: root, workspacePatterns: [], check: true });
    const selected = await runAnalysis({ cwd: root, workspacePatterns: ["b"], check: true });

    expect(all.discoveredWorkspaces).toEqual(["root", "a", "b"]);
    expect(all.selectedWorkspaces).toEqual(["root", "a", "b"]);
    expect(all.diagnostics.map((entry) => entry.workspace)).toEqual(["a", "b"]);
    expect(selected.selectedWorkspaces).toEqual(["b"]);
    expect(selected.diagnostics.map((entry) => entry.workspace)).toEqual(["b"]);
  });

  it("keeps analysis read-only by default and applies safe fixes explicitly", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-analyze-fix-"));
    roots.push(root);
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify(
        { name: "fixture", dependencies: { "@askrjs/askr": "^0.0.70" } },
        null,
        2,
      )}\n`,
    );
    const tsconfigPath = path.join(root, "tsconfig.json");
    const before = `${JSON.stringify(
      {
        compilerOptions: { jsx: "react-jsx", module: "ESNext", moduleResolution: "Bundler" },
        include: ["src"],
      },
      null,
      2,
    )}\n`;
    await fs.writeFile(tsconfigPath, before);
    await fs.writeFile(
      path.join(root, "src", "page.tsx"),
      "export function Page() { return <main />; }\n",
    );

    const checked = await runAnalysis({ cwd: root });
    expect(checked.skippedFixes).toEqual([
      expect.objectContaining({
        ruleId: "askr/framework-config",
        reason: expect.stringMatching(/check/),
      }),
    ]);
    expect(await fs.readFile(tsconfigPath, "utf8")).toBe(before);

    const fixed = await runAnalysis({ cwd: root, check: false });
    expect(fixed.appliedFixes).toEqual([
      expect.objectContaining({ ruleId: "askr/framework-config" }),
    ]);
    expect(fixed.diagnostics).toEqual([]);
    expect(JSON.parse(await fs.readFile(tsconfigPath, "utf8"))).toMatchObject({
      compilerOptions: { jsx: "react-jsx", jsxImportSource: "@askrjs/askr" },
    });
  });

  it("should apply safe route path fixes but leaves semantic collection findings unresolved", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-analyze-semantic-"));
    roots.push(root);
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "fixture" }, null, 2)}\n`,
    );
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      `${JSON.stringify(
        {
          compilerOptions: {
            jsx: "react-jsx",
            jsxImportSource: "@askrjs/askr",
            module: "ESNext",
            moduleResolution: "Bundler",
          },
          include: ["src"],
        },
        null,
        2,
      )}\n`,
    );
    const filePath = path.join(root, "src", "routes.tsx");
    await fs.writeFile(
      filePath,
      `
        import { state } from "@askrjs/askr";
        import { createRouteRegistry, route } from "@askrjs/askr/router";
        export const registry = createRouteRegistry(() => {
          route("/users/:id", Page);
        });
        function Page() {
          const [items] = state([1, 2]);
          return <main>{items().map((item) => <i>{item}</i>)}</main>;
        }
      `,
    );

    const report = await runAnalysis({ cwd: root, workspacePatterns: [], check: false });
    expect(report.appliedFixes).toEqual([
      expect.objectContaining({ ruleId: "askr/route-path-syntax" }),
    ]);
    expect(report.diagnostics).toEqual([expect.objectContaining({ ruleId: "askr/prefer-for" })]);
    expect(await fs.readFile(filePath, "utf8")).toContain('route("/users/{id}", Page)');
  });

  it("should not mutate files when transactional writing fails", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-analyze-rollback-"));
    roots.push(root);
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify(
        { name: "fixture", dependencies: { "@askrjs/askr": "^0.0.70" } },
        null,
        2,
      )}\n`,
    );
    const tsconfigPath = path.join(root, "tsconfig.json");
    const before = '{"compilerOptions":{"jsx":"react-jsx"},"include":["src"]}\n';
    const routePath = path.join(root, "src", "routes.tsx");
    const routeBefore = `
      import { createRouteRegistry, route } from "@askrjs/askr/router";
      export const registry = createRouteRegistry(() => route("/users/:id", () => null));
    `;
    await fs.writeFile(tsconfigPath, before);
    await fs.writeFile(routePath, routeBefore);
    let replacements = 0;
    const writer = vi.fn(async (changes: Parameters<typeof writeFileChanges>[0]) => {
      await writeFileChanges(changes, {
        async replace(temporaryPath, filePath) {
          replacements += 1;
          if (replacements === 2) throw new Error("injected replacement failure");
          await fs.rename(temporaryPath, filePath);
        },
      });
    });

    await expect(
      runAnalysis({ cwd: root, workspacePatterns: [], check: false, writer }),
    ).rejects.toThrow("completed changes were rolled back");
    expect(await fs.readFile(tsconfigPath, "utf8")).toBe(before);
    expect(await fs.readFile(routePath, "utf8")).toBe(routeBefore);
  });
});

it("preserves a byte-order mark and default import when splitting a named import", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-lint-import-bom-"));
  roots.push(root);
  await fs.writeFile(path.join(root, "package.json"), '{"name":"fixture"}\n');
  const source = path.join(root, "view.ts");
  await fs.writeFile(
    source,
    '\uFEFFimport Askr, { For as Rows } from "@askrjs/askr";\nexport { Askr, Rows };\n',
  );

  const report = await runAnalysis({ cwd: root, check: false });

  expect(report.appliedFixes).toEqual([expect.objectContaining({ ruleId: "askr/import-subpath" })]);
  expect(await fs.readFile(source, "utf8")).toBe(
    '\uFEFFimport Askr from "@askrjs/askr";\nimport { For as Rows } from "@askrjs/askr/control";\nexport { Askr, Rows };\n',
  );
});

it("leaves annotated imports unchanged while reporting the misplaced specifier", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-lint-import-comment-"));
  roots.push(root);
  await fs.writeFile(path.join(root, "package.json"), '{"name":"fixture"}\n');
  const source = path.join(root, "view.ts");
  const before = 'import { /* keep this explanation */ For } from "@askrjs/askr";\n';
  await fs.writeFile(source, before);

  const report = await runAnalysis({ cwd: root, check: false });

  expect(report.diagnostics).toEqual([expect.objectContaining({ ruleId: "askr/import-subpath" })]);
  expect(report.appliedFixes).toEqual([]);
  expect(await fs.readFile(source, "utf8")).toBe(before);
});

it("preserves external changes made after fixes were prepared", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-lint-concurrent-fix-"));
  roots.push(root);
  await fs.writeFile(path.join(root, "package.json"), '{"name":"fixture"}\n');
  const source = path.join(root, "view.ts");
  const before = 'import { For } from "@askrjs/askr";\n';
  await fs.writeFile(source, before);
  const edited = before + "// modified after analysis\n";

  await expect(
    runAnalysis({
      cwd: root,
      check: false,
      async writer(changes) {
        await fs.writeFile(source, edited);
        await writeFileChanges(changes);
      },
    }),
  ).rejects.toThrow("File changed before writing");
  expect(await fs.readFile(source, "utf8")).toBe(edited);
});

it("keeps CRLF line endings when splitting an import", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-lint-import-crlf-"));
  roots.push(root);
  await fs.writeFile(path.join(root, "package.json"), '{"name":"fixture"}\n');
  const source = path.join(root, "view.ts");
  await fs.writeFile(
    source,
    'import Askr, { For } from "@askrjs/askr";\r\nexport { Askr, For };\r\n',
  );

  await runAnalysis({ cwd: root, check: false });

  expect(await fs.readFile(source, "utf8")).toBe(
    'import Askr from "@askrjs/askr";\r\nimport { For } from "@askrjs/askr/control";\r\nexport { Askr, For };\r\n',
  );
});

it("keeps CRLF line endings when configuring the JSX runtime", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-lint-tsconfig-crlf-"));
  roots.push(root);
  await fs.writeFile(
    path.join(root, "package.json"),
    '{"name":"fixture","dependencies":{"@askrjs/askr":"*"}}\n',
  );
  const tsconfig = path.join(root, "tsconfig.json");
  await fs.writeFile(tsconfig, '{\r\n  "include": ["view.tsx"]\r\n}\r\n');
  await fs.writeFile(path.join(root, "view.tsx"), "export const View = () => <main />;\n");

  await runAnalysis({ cwd: root, check: false });

  const written = await fs.readFile(tsconfig, "utf8");
  expect(written).toContain('"jsxImportSource": "@askrjs/askr"');
  expect(written.split("\r\n").join("")).not.toContain("\n");
});
