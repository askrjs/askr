// Validate dependency direction using actual imports, not strings in comments or fixtures.
import { globSync, readFileSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../packages/askr/src");
const paths = new Set(
  globSync("**/*.{ts,tsx}", { cwd: root })
    .filter((file) => !file.endsWith(".d.ts"))
    .map((file) => resolve(root, file)),
);
const layers: Record<string, string[]> = {
  reactive: [],
  component: ["reactive"],
  view: [],
  dom: ["reactive", "component", "view"],
  api: ["reactive", "component", "view"],
};
const graph = new Map<string, Set<string>>();
const moduleImports = new Map<string, Set<string>>();
const subsystems = new Set(["boot", "common", "core", "data", "router", "ssg", "ssr"]);
const areas = new Map<string, Set<string>>();
const violations = new Set<string>();

function record(from: string, specifier: string) {
  if (!specifier.startsWith(".")) return;
  const base = resolve(dirname(from), specifier).replace(/\.jsx?$/, "");
  const target = [
    base,
    base + ".ts",
    base + ".tsx",
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ].find((file) => paths.has(file));
  if (!target) return;
  add(moduleImports, relative(root, from), relative(root, target));
  const [area, layer] = relative(root, from).split(sep);
  const [dependency, targetLayer] = relative(root, target).split(sep);
  if (
    area === "core" &&
    dependency !== "common" &&
    (dependency !== "core" || (layer !== targetLayer && !layers[layer]?.includes(targetLayer)))
  ) {
    violations.add(relative(root, from) + " imports " + relative(root, target));
  }
  if (["ssr", "ssg"].includes(area) && dependency === "core" && targetLayer === "dom") {
    violations.add(relative(root, from) + " imports " + relative(root, target));
  }
  if (area === "core" && dependency === "core")
    add(graph, relative(root, from), relative(root, target));
  if (area !== dependency && subsystems.has(area) && subsystems.has(dependency))
    add(areas, area, dependency);
}

function add(edges: Map<string, Set<string>>, from: string, to: string) {
  if (!edges.has(from)) edges.set(from, new Set());
  edges.get(from)!.add(to);
}

for (const file of paths) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        !clause?.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length &&
        bindings.elements.every((e) => e.isTypeOnly);
      if (!clause?.isTypeOnly && !onlyTypes) record(file, node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const names = node.exportClause;
      const onlyTypes =
        names &&
        ts.isNamedExports(names) &&
        names.elements.length &&
        names.elements.every((e) => e.isTypeOnly);
      if (!node.isTypeOnly && !onlyTypes) record(file, node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      record(file, node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function detectCycles(edges: Map<string, Set<string>>) {
  const done = new Set<string>();
  const stack: string[] = [];
  function visit(node: string) {
    if (done.has(node)) return;
    const index = stack.indexOf(node);
    if (index >= 0) {
      violations.add("Cycle: " + [...stack.slice(index), node].join(" -> "));
      return;
    }
    stack.push(node);
    for (const next of edges.get(node) ?? []) visit(next);
    stack.pop();
    done.add(node);
  }
  for (const node of edges.keys()) visit(node);
}
function checkImportBoundary(entry: string, forbidden: (file: string) => boolean) {
  const visited = new Set<string>();
  function visit(file: string, parents: string[]) {
    if (visited.has(file)) return;
    visited.add(file);
    const chain = [...parents, file];
    if (forbidden(file)) violations.add("Bundle boundary: " + chain.join(" -> "));
    for (const dependency of moduleImports.get(file) ?? []) visit(dependency, chain);
  }
  visit(entry, []);
}

const isHydration = (file: string) =>
  [
    "boot/hydration.ts",
    "boot/hydrate-spa.ts",
    "core/dom/hydration.ts",
    "core/dom/node-hydration.ts",
  ].some((path) => file === path.replaceAll("/", sep));
const isRouting = (file: string) => file.startsWith("router" + sep);

checkImportBoundary(
  join("client", "index.ts"),
  (file) => isHydration(file) || isRouting(file) || /^(data|ssg|ssr)[/\\]/.test(file),
);
for (const entry of ["index.ts", "jsx-runtime.ts"]) {
  checkImportBoundary(
    entry,
    (file) =>
      isRouting(file) ||
      isHydration(file) ||
      file.startsWith(join("core", "dom") + sep) ||
      file.startsWith("boot" + sep),
  );
}
checkImportBoundary(join("boot", "islands.ts"), isRouting);
checkImportBoundary(join("boot", "spa.ts"), isHydration);

detectCycles(graph);
detectCycles(areas);
if (violations.size) throw new Error([...violations].join("\n"));
