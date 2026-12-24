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

/** Whether this identifier is a member, property or declared name, not a reference. */
function namesMember(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    ((ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isVariableDeclaration(parent)) &&
      parent.name === node)
  );
}

const MODULE_MOCKS = new Set([
  "vi.mock",
  "vi.doMock",
  "vi.importActual",
  "vi.importMock",
  "vi.importOriginal",
]);

/** The name in `vi.spyOn(node, "name")`. */
function spiedName(node: ts.Node): string | undefined {
  const call = node.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== node) return undefined;
  const [, name] = call.arguments;
  return call.expression.getText() === "vi.spyOn" && name && ts.isStringLiteralLike(name)
    ? name.text
    : undefined;
}

/** `const data = await import()` holds the module as a namespace import does. */
function constantBinding(call: ts.CallExpression): { name: string; scope: ts.Node } | undefined {
  let value: ts.Node = call.parent;
  if (!ts.isAwaitExpression(value)) return undefined;
  while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
  const declaration = value.parent;
  if (
    !ts.isVariableDeclaration(declaration) ||
    !ts.isIdentifier(declaration.name) ||
    !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) ||
    // Other files can use what an exported constant holds.
    ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export
  )
    return undefined;
  // The block that holds the statement, or the whole file.
  return { name: declaration.name.text, scope: declaration.parent.parent.parent };
}

/**
 * What this source takes from the module among `names`. `undetermined` means
 * that it takes the module in a way that does not tell what it uses, such as
 * passing all of it on.
 */
function moduleUse(
  source: ts.SourceFile,
  isModule: (specifier: string) => boolean,
  names: readonly string[],
): { readonly name?: string } | undefined {
  const namespaces: { name: string; scope: ts.Node }[] = [];
  let used: string | undefined;
  let undetermined = false;
  const take = (taken: readonly string[] | undefined): void => {
    if (!taken) undetermined = true;
    else used ??= taken.find((name) => names.includes(name));
  };

  // Only a string in a module position names the module.
  const specifier = (node: ts.StringLiteralLike): void => {
    const parent = node.parent;
    if (ts.isImportDeclaration(parent)) {
      const bindings = parent.importClause?.namedBindings;
      if (!bindings) return;
      if (ts.isNamespaceImport(bindings))
        namespaces.push({ name: bindings.name.text, scope: source });
      else take(bindings.elements.map((element) => (element.propertyName ?? element.name).text));
    } else if (ts.isExportDeclaration(parent)) {
      const clause = parent.exportClause;
      // `export * from` hands every export on to files that name another module.
      if (!clause) used ??= names.join(", ");
      else
        take(
          ts.isNamedExports(clause)
            ? clause.elements.map((element) => (element.propertyName ?? element.name).text)
            : undefined,
        );
    } else if (ts.isExternalModuleReference(parent)) {
      take(undefined);
    } else if (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) {
      let qualifier = parent.parent.qualifier;
      while (qualifier && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
      take(qualifier && [qualifier.text]);
    } else if (ts.isCallExpression(parent) && parent.arguments[0] === node) {
      if (parent.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const binding = constantBinding(parent);
        if (binding) namespaces.push(binding);
        else take(importedNames(parent));
      } else {
        const callee = parent.expression.getText(source);
        if (callee === "require" || MODULE_MOCKS.has(callee)) take(undefined);
      }
    }
  };
  const literals = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && isModule(node.text)) specifier(node);
    ts.forEachChild(node, literals);
  };
  literals(source);

  for (const { name, scope } of namespaces) {
    const references = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) return;
      if (ts.isIdentifier(node) && node.text === name && !namesMember(node)) {
        const member = memberName(node) ?? spiedName(node);
        take(member === undefined ? undefined : [member]);
      }
      ts.forEachChild(node, references);
    };
    references(scope);
  }
  return used !== undefined ? { name: used } : undetermined ? {} : undefined;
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
 * The first project source file that uses, or may use, one of `names` from the
 * module at `modulePath` (relative to the root, without extension). Files in
 * `ignored` are rewritten by the caller and do not count. Without a `name`, what
 * the file uses could not be determined.
 */
export async function findExportUse(
  root: string,
  modulePath: string,
  names: readonly string[],
  ignored: ReadonlySet<string>,
): Promise<{ readonly file: string; readonly name?: string } | undefined> {
  const target = path.join(root, modulePath);
  // A path alias such as `@/lib/mock-data` or `#lib/mock-data` ends like this.
  const aliased = modulePath.replace(/^src\//, "");
  const mapped = await subpathImports(root);
  const withoutExtension = (file: string) => file.replace(/\.[cm]?[jt]sx?$/, "");
  const visit = async (directory: string): Promise<{ file: string; name?: string } | undefined> => {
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
      const use = moduleUse(parse(file, await fs.readFile(filePath, "utf8")), isModule, names);
      if (use) return { file, ...use };
    }
    return undefined;
  };
  return visit(path.resolve(root));
}
