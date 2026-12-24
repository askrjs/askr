import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "build", "coverage"]);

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

/** The first of `names` that this source takes from the module, if any. */
function usedName(
  source: ts.SourceFile,
  isModule: (specifier: string) => boolean,
  names: readonly string[],
): string | undefined {
  const mentioned = new Set<string>();
  let wholeModule = false;
  let used: string | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && names.includes(node.text)) mentioned.add(node.text);
    if (
      ts.isStringLiteralLike(node) &&
      isModule(node.text) &&
      (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent))
    ) {
      const declaration = node.parent;
      const bindings = ts.isImportDeclaration(declaration)
        ? declaration.importClause?.namedBindings
        : declaration.exportClause;
      if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
        for (const element of bindings.elements) {
          const name = (element.propertyName ?? element.name).text;
          if (names.includes(name)) used ??= name;
        }
      } else if (ts.isExportDeclaration(declaration)) {
        // `export * from` hands every export on to files that name another module.
        used ??= names.join(", ");
      } else if (bindings) {
        wholeModule = true;
      }
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(source) === "require") &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      isModule(node.arguments[0].text)
    ) {
      wholeModule = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return used ?? (wholeModule ? [...mentioned][0] : undefined);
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
  // A path alias such as `@/lib/mock-data` ends like the module does.
  const aliased = `/${modulePath.replace(/^src\//, "")}`;
  const visit = async (directory: string): Promise<{ file: string; name: string } | undefined> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || SKIPPED_DIRECTORIES.has(entry.name)) continue;
        const found = await visit(filePath);
        if (found) return found;
        continue;
      }
      const file = path.relative(root, filePath).split(path.sep).join("/");
      if (!entry.isFile() || !SOURCE_FILE.test(entry.name) || ignored.has(file)) continue;
      const isModule = (specifier: string) => {
        const module = specifier.replace(/\.[cm]?[jt]sx?$/, "");
        return module.startsWith(".")
          ? path.resolve(directory, module) === target
          : module.endsWith(aliased);
      };
      const name = usedName(parse(file, await fs.readFile(filePath, "utf8")), isModule, names);
      if (name) return { file, name };
    }
    return undefined;
  };
  return visit(path.resolve(root));
}
