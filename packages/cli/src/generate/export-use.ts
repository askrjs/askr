import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
/** Build output, which is skipped at the project root only. */
const OUTPUT_DIRECTORIES = new Set(["dist", "build", "coverage"]);

function parse(fileName: string, content: string): ts.SourceFile {
  return ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true);
}

function exportedNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.canHaveModifiers(statement)) continue;
    if (!ts.getModifiers(statement)?.some((entry) => entry.kind === ts.SyntaxKind.ExportKeyword))
      continue;
    const declared = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations
      : [statement];
    for (const declaration of declared) {
      const name = ts.getNameOfDeclaration(declaration as ts.Declaration);
      if (name && ts.isIdentifier(name)) names.add(name.text);
    }
  }
  return names;
}

/** The names that `before` exports and `after` no longer does. */
export function removedExports(fileName: string, before: string, after: string): string[] {
  const kept = exportedNames(parse(fileName, after));
  return [...exportedNames(parse(fileName, before))].filter((name) => !kept.has(name));
}

/** The name that `node` reads from the module object, if that can be told. */
function memberName(node: ts.Node): string | undefined {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return parent.name.text;
  if (ts.isQualifiedName(parent) && parent.left === node) return parent.right.text;
  if (
    ts.isElementAccessExpression(parent) &&
    parent.expression === node &&
    ts.isStringLiteralLike(parent.argumentExpression)
  )
    return parent.argumentExpression.text;
  return undefined;
}

/** The names that `await import()` takes, if its result is used in no other way. */
function importedNames(call: ts.CallExpression): readonly string[] | undefined {
  let value: ts.Node = call;
  if (!ts.isAwaitExpression(value.parent)) return undefined;
  value = value.parent;
  while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
  const member = memberName(value);
  if (member !== undefined) return [member];
  const declaration = value.parent;
  if (!ts.isVariableDeclaration(declaration) || !ts.isObjectBindingPattern(declaration.name))
    return undefined;
  const names = declaration.name.elements.map((element) => {
    const name = element.propertyName ?? element.name;
    return element.dotDotDotToken || !(ts.isIdentifier(name) || ts.isStringLiteralLike(name))
      ? undefined
      : name.text;
  });
  return names.every((name) => name !== undefined) ? (names as string[]) : undefined;
}

/** Whether this identifier is a member or property name, not a reference. */
function namesMember(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === node)
  );
}

/**
 * What this source takes from the module among `names`. A use that cannot be
 * told apart, such as passing the whole module on, counts as all of them.
 */
function usedName(
  source: ts.SourceFile,
  isModule: (specifier: string) => boolean,
  names: readonly string[],
): string | undefined {
  const all = names.join(", ");
  const namespaces = new Set<string>();
  let used: string | undefined;
  const take = (taken: readonly string[] | undefined): void => {
    if (!taken) used ??= all;
    else used ??= taken.find((name) => names.includes(name));
  };

  const specifier = (node: ts.StringLiteralLike): void => {
    const parent = node.parent;
    if (ts.isImportDeclaration(parent)) {
      const bindings = parent.importClause?.namedBindings;
      if (!bindings) return;
      if (ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
      else take(bindings.elements.map((element) => (element.propertyName ?? element.name).text));
    } else if (ts.isExportDeclaration(parent)) {
      // `export * from` hands every export on to files that name another module.
      const clause = parent.exportClause;
      take(
        clause && ts.isNamedExports(clause)
          ? clause.elements.map((element) => (element.propertyName ?? element.name).text)
          : undefined,
      );
    } else if (
      ts.isCallExpression(parent) &&
      parent.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      take(importedNames(parent));
    } else if (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) {
      let qualifier = parent.parent.qualifier;
      while (qualifier && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
      take(qualifier && [qualifier.text]);
    } else {
      // `require`, `vi.mock` and anything else that names the module.
      take(undefined);
    }
  };
  const literals = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && isModule(node.text)) specifier(node);
    ts.forEachChild(node, literals);
  };
  literals(source);

  const references = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && namespaces.has(node.text) && !namesMember(node)) {
      const member = memberName(node);
      take(member === undefined ? undefined : [member]);
    }
    ts.forEachChild(node, references);
  };
  if (namespaces.size > 0) references(source);
  return used;
}

/** The targets of the `imports` map of package.json, by the name that selects them. */
async function subpathImports(root: string): Promise<(specifier: string) => readonly string[]> {
  let imports: Record<string, unknown> = {};
  try {
    const manifest = await fs.readFile(path.join(root, "package.json"), "utf8");
    imports = JSON.parse(manifest.replace(/^\uFEFF/, "")).imports ?? {};
  } catch {
    // Without a readable manifest there is no map to follow.
  }
  const targets = (value: unknown): string[] => {
    if (typeof value === "string") return [value];
    return value && typeof value === "object" ? Object.values(value).flatMap(targets) : [];
  };
  return (specifier) =>
    Object.entries(imports).flatMap(([key, value]) => {
      const [prefix, suffix] = key.split("*");
      if (suffix === undefined) return key === specifier ? targets(value) : [];
      if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return [];
      const match = specifier.slice(prefix.length, specifier.length - suffix.length);
      return targets(value).map((target) => target.replaceAll("*", match));
    });
}

/**
 * The first project source file that uses one of `names` from the module at
 * `modulePath` (relative to the root, without extension). Files in `ignored`
 * are rewritten by the caller and do not count.
 */
export async function findExportUse(
  root: string,
  modulePath: string,
  names: readonly string[],
  ignored: ReadonlySet<string>,
): Promise<{ readonly file: string; readonly name: string } | undefined> {
  const target = path.join(root, modulePath);
  // A path alias such as `@/lib/mock-data` or `#lib/mock-data` ends like this.
  const aliased = modulePath.replace(/^src\//, "");
  const mapped = await subpathImports(root);
  const withoutExtension = (file: string) => file.replace(/\.[cm]?[jt]sx?$/, "");
  const visit = async (directory: string): Promise<{ file: string; name: string } | undefined> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        const atRoot = directory === path.resolve(root);
        if (entry.name === "node_modules") continue;
        if (atRoot && (entry.name.startsWith(".") || OUTPUT_DIRECTORIES.has(entry.name))) continue;
        const found = await visit(filePath);
        if (found) return found;
        continue;
      }
      const file = path.relative(root, filePath).split(path.sep).join("/");
      if (!entry.isFile() || !SOURCE_FILE.test(entry.name) || ignored.has(file)) continue;
      const isModule = (specifier: string) => {
        const module = withoutExtension(specifier);
        if (module.startsWith(".")) return path.resolve(directory, module) === target;
        if (
          module === aliased ||
          ["/", "#", "@", "~"].some((mark) => module.endsWith(mark + aliased))
        )
          return true;
        return mapped(specifier).some((to) => path.resolve(root, withoutExtension(to)) === target);
      };
      const name = usedName(parse(file, await fs.readFile(filePath, "utf8")), isModule, names);
      if (name) return { file, name };
    }
    return undefined;
  };
  return visit(path.resolve(root));
}
