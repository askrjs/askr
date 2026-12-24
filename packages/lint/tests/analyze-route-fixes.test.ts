import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { runAnalysis } from "../src/analysis/runner";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const prelude = `
  import { createRouteRegistry, group, page, route } from "@askrjs/askr/router";
  const View = () => null;
`;

async function fixture(source: string, tsconfig: object = {}): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-route-fixes-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "src"));
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "fixture", dependencies: { "@askrjs/askr": "*" } }),
  );
  await fs.writeFile(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { jsx: "react-jsx", jsxImportSource: "@askrjs/askr", ...tsconfig },
      include: ["src"],
    }),
  );
  await fs.writeFile(path.join(root, "src", "routes.ts"), prelude + source);
  return root;
}

async function fix(root: string) {
  const report = await runAnalysis({ cwd: root, check: false });
  const source = await fs.readFile(path.join(root, "src", "routes.ts"), "utf8");
  return { report, source: source.slice(prelude.length) };
}

/** One run applies every fix; a second run must find nothing left to change. */
async function fixTwice(source: string) {
  const root = await fixture(source);
  const first = await fix(root);
  const second = await fix(root);
  expect(second.report.appliedFixes).toEqual([]);
  expect(second.source).toBe(first.source);
  return first;
}

test.each([
  [
    "a helper built by a factory",
    `const children = () => () => route("{id}", View);
     createRouteRegistry(() => page("/users", View, children()));`,
  ],
  [
    "an object method helper",
    `const helpers = { children() { route("{id}", View); } };
     createRouteRegistry(() => page("/users", View, () => helpers.children()));`,
  ],
  [
    "an exported helper with no visible caller",
    `export const children = () => route("{id}", View);`,
  ],
  [
    "a custom wrapper",
    `declare function scoped(define: () => void): () => void;
     createRouteRegistry(() => page("/users", View, scoped(() => route("{id}", View))));`,
  ],
])("leaves a relative route alone in %s", async (_name, source) => {
  const fixed = await fixTwice(source);
  expect(fixed.source).toBe(source);
  expect(
    fixed.report.diagnostics.filter(({ ruleId }) => ruleId.startsWith("askr/route-path")),
  ).toEqual([]);
});

test.each([
  [
    "relative",
    `const shared = () => route("{id}", View);
     createRouteRegistry(() => { page("/users", View, shared); shared(); });`,
    "askr/route-path-syntax",
  ],
  [
    "absolute",
    `const shared = () => route("/about", View);
     createRouteRegistry(() => { shared(); page("/users", View, shared); });`,
    "askr/route-scope-structure",
  ],
])("reports but does not rewrite a %s route used in both scopes", async (_name, source, rule) => {
  const fixed = await fixTwice(source);
  expect(fixed.source).toBe(source);
  expect(fixed.report.diagnostics.map(({ ruleId }) => ruleId)).toContain(rule);
});

test.each([
  ["inline", `createRouteRegistry(() => group({}, () => route("about", View)));`],
  [
    "through named callbacks",
    `const leaves = () => route("about", View);
     createRouteRegistry(() => group({}, leaves));`,
  ],
])("adds the leading slash to a proven root route %s", async (_name, source) => {
  const fixed = await fixTwice(source);
  expect(fixed.source).toBe(source.replace('"about"', '"/about"'));
});

test("strips the leading slash from a child route in a named page callback", async () => {
  const fixed = await fixTwice(
    `const children = () => route("//settings//:tab", View);
     createRouteRegistry(() => page("/users", View, children));`,
  );
  expect(fixed.source).toContain('route("settings/{tab}", View)');
});

test("normalizes a path completely in one run", async () => {
  const fixed = await fixTwice(`createRouteRegistry(() => route("users//:id", View));`);
  expect(fixed.source).toContain('route("/users/{id}", View)');
  expect(fixed.report.diagnostics).toEqual([]);
});

test.each([
  "/tag:news",
  "/files/:name.:ext",
  "/users/:id?",
  "/users/:id/posts/:id",
  "/users/:id/{id}",
])("reports '%s' without guessing what its colon means", async (pathname) => {
  const source = `createRouteRegistry(() => route("${pathname}", View));`;
  const fixed = await fixTwice(source);
  expect(fixed.source).toBe(source);
  expect(fixed.report.diagnostics.map(({ ruleId }) => ruleId)).toContain("askr/route-path-syntax");
});

test("splits root imports once", async () => {
  const fixed = await fixTwice(`import { resource, state } from "@askrjs/askr";`);
  expect(fixed.source).toContain('from "@askrjs/askr/resources"');
});

test("does not replace a JSX import source chosen by the project", async () => {
  const root = await fixture("", { jsxImportSource: "preact" });
  await fs.writeFile(path.join(root, "src", "page.tsx"), "export const Page = () => <main />;\n");
  const report = await runAnalysis({ cwd: root, check: false });
  expect(report.diagnostics.map(({ ruleId }) => ruleId)).toContain("askr/framework-config");
  expect(report.appliedFixes).toEqual([]);
});

test.each([
  ["/users/:id?", ["'/users'", "'/users/{id}'"]],
  ["/users/:id?/posts", ["'/users/posts'", "'/users/{id}/posts'"]],
  ["/:lang?", ["'/'", "'/{lang}'"]],
  ["/files/:name.json", ["'/files/{name}'"]],
])("says what to write instead of '%s'", async (pathname, expected) => {
  const fixed = await fixTwice(`createRouteRegistry(() => route("${pathname}", View));`);
  const remediation = fixed.report.diagnostics.find(
    ({ ruleId }) => ruleId === "askr/route-path-syntax",
  )?.remediation;
  for (const text of expected) expect(remediation).toContain(text);
});
