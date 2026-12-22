/**
 * In-place edits of the two hand-editable action files of a full-stack project.
 *
 * Text is only ever added: nothing a user wrote is removed or moved. Each file has
 * one supported target state. A file that cannot be brought to it that way is
 * refused with the steps that describe the state, and every planned edit is
 * checked against the same rules before it is returned.
 */
import path from "node:path";
import ts from "typescript";

export const SERVER_REGISTRY_PATH = "src/server/action-registry.ts";
export const AUTHORIZATION_PATH = "src/action-authorizations.ts";

const SERVER_MODULE = "@askrjs/server/askr";
const LINE_WIDTH = 100;

export interface ActionEdit {
  readonly slug: string;
  readonly descriptorName: string;
  readonly handlerName: string;
  readonly routePath: string;
}

export type RegistryPlan =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly reason: string; readonly steps: readonly string[] };

class Refusal extends Error {}

function refuse(reason: string): never {
  throw new Refusal(reason);
}

function parse(filePath: string, content: string): ts.SourceFile {
  const diagnostics = ts.transpileModule(content, {
    fileName: filePath,
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
  }).diagnostics;
  if (diagnostics?.some((entry) => entry.category === ts.DiagnosticCategory.Error)) {
    refuse("it has a syntax error");
  }
  return ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** Project-relative module path without extension, or the bare package specifier. */
function moduleId(filePath: string, specifier: string): string {
  if (!specifier.startsWith(".")) return specifier;
  return path.posix.join(path.posix.dirname(filePath), specifier).replace(/\.(?:js|ts)$/, "");
}

interface Binding {
  readonly local: string;
  readonly module: string;
  /** Exported name, or `*` for a namespace import. */
  readonly imported: string;
  readonly typeOnly: boolean;
}

function importBindings(source: ts.SourceFile): Binding[] {
  const bindings: Binding[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const clause = statement.importClause;
    const named = clause?.namedBindings;
    if (!clause || !named) continue;
    const module = moduleId(source.fileName, statement.moduleSpecifier.text);
    const typeOnly = clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
    if (ts.isNamespaceImport(named)) {
      bindings.push({ local: named.name.text, module, imported: "*", typeOnly });
      continue;
    }
    for (const element of named.elements) {
      bindings.push({
        local: element.name.text,
        module,
        imported: (element.propertyName ?? element.name).text,
        typeOnly: typeOnly || element.isTypeOnly,
      });
    }
  }
  return bindings;
}

/** Whether an expression refers to the given runtime export, under any local name. */
function refersTo(
  expression: ts.Expression,
  bindings: readonly Binding[],
  module: string,
  imported: string,
): boolean {
  const matches = (local: string, name: string) =>
    bindings.some(
      (entry) =>
        entry.local === local &&
        entry.module === module &&
        entry.imported === name &&
        !entry.typeOnly,
    );
  if (ts.isIdentifier(expression)) return matches(expression.text, imported);
  return (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.name.text === imported &&
    matches(expression.expression.text, "*")
  );
}

/** Every name the file uses as something other than a member or property name. */
function usedNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  walk(source, (node) => {
    if (!ts.isIdentifier(node)) return;
    const parent = node.parent;
    if (
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node) ||
      (ts.isPropertySignature(parent) && parent.name === node) ||
      (ts.isImportSpecifier(parent) && parent.propertyName === node)
    )
      return;
    names.add(node.text);
  });
  return names;
}

/** Names declared by the file itself, which would shadow or alias an import. */
function declaredNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  walk(source, (node) => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    )
      names.add(node.name.text);
  });
  return names;
}

function lineStart(text: string, position: number): number {
  return text.lastIndexOf("\n", position - 1) + 1;
}

function lineEnd(text: string, position: number): number {
  const index = text.indexOf("\n", position);
  if (index === -1) return text.length;
  return text[index - 1] === "\r" ? index - 1 : index;
}

function indentAt(text: string, position: number): string {
  return /^[ \t]*/.exec(text.slice(lineStart(text, position)))![0];
}

function splice(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

function newline(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function tokensAndComments(source: ts.SourceFile): { tokens: string[]; comments: string[] } {
  const text = source.text;
  const tokens: string[] = [];
  const comments = new Map<number, string>();
  const visit = (node: ts.Node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
      return;
    const children = node.getChildren(source);
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    for (const range of [
      ...(ts.getTrailingCommentRanges(text, node.pos) ?? []),
      ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
    ]) {
      comments.set(range.pos, text.slice(range.pos, range.end).trimEnd());
    }
    const token = node.getText(source);
    if (token) tokens.push(token);
  };
  visit(source);
  const ordered = [...comments].sort(([left], [right]) => left - right);
  return { tokens, comments: ordered.map(([, comment]) => comment) };
}

/** Whether `after` still holds every token and comment of `before`, in order. */
function preserves(before: ts.SourceFile, after: ts.SourceFile): boolean {
  const original = tokensAndComments(before);
  const updated = tokensAndComments(after);
  if (original.comments.join("\0") !== updated.comments.join("\0")) return false;
  let next = 0;
  for (const token of updated.tokens) {
    if (token === original.tokens[next]) next += 1;
  }
  return next === original.tokens.length;
}

interface List {
  readonly items: readonly ts.Node[];
  /** Position of the opening bracket. */
  readonly open: number;
  /** Position of the closing bracket. */
  readonly close: number;
  readonly padding: string;
}

function arrayList(node: ts.ArrayLiteralExpression): List {
  return { items: node.elements, open: node.getStart(), close: node.end - 1, padding: "" };
}

function objectList(node: ts.ObjectLiteralExpression): List {
  return { items: node.properties, open: node.getStart(), close: node.end - 1, padding: " " };
}

/** Insert `item` before the element at `index`, or append when `index` is the list length. */
function insertItem(text: string, list: List, index: number, item: string): string {
  const { items, open, close, padding } = list;
  const eol = newline(text);
  const multiline = text.slice(open, close).includes("\n");
  if (!multiline) {
    const inline =
      items.length === 0
        ? text.slice(open + 1, close).trim() === ""
          ? splice(text, open + 1, close, `${padding}${item}${padding}`)
          : splice(text, close, close, text[close - 1] === " " ? `${item} ` : ` ${item}`)
        : index < items.length
          ? splice(text, items[index].getStart(), items[index].getStart(), `${item}, `)
          : splice(text, items[items.length - 1].end, items[items.length - 1].end, `, ${item}`);
    const added = inline.length - text.length;
    const lineLength = lineEnd(inline, close + added) - lineStart(inline, open);
    const elements = items.map((entry) => entry.getText());
    let between = text.slice(open + 1, close);
    for (const element of elements) between = between.replace(element, "");
    // Keep the list on one line unless only separators lie between its elements.
    if (lineLength <= LINE_WIDTH || !/^[\s,]*$/.test(between)) return inline;
    elements.splice(index, 0, item);
    const indent = indentAt(text, open);
    const body = elements.map((element) => `${eol}${indent}  ${element},`).join("");
    return splice(text, open + 1, close, `${body}${eol}${indent}`);
  }

  if (items.length === 0) {
    const position = lineStart(text, close);
    if (text.slice(position, close).trim() === "") {
      return splice(text, position, position, `${indentAt(text, close)}  ${item},${eol}`);
    }
    // The closing line also ends something else, for example a comment.
    let start = close;
    while (text[start - 1] === " " || text[start - 1] === "\t") start -= 1;
    const indent = indentAt(text, open);
    return splice(text, start, close, `${eol}${indent}  ${item},${eol}${indent}`);
  }

  const reference = items[Math.min(index, items.length - 1)].getStart();
  const startsLine = text.slice(lineStart(text, reference), reference).trim() === "";
  const indent = startsLine ? indentAt(text, reference) : `${indentAt(text, close)}  `;
  let result = text;
  let position = open + 1;
  let offset = 0;
  if (index > 0) {
    const previousEnd = items[index - 1].end;
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true);
    scanner.setText(text, previousEnd);
    if (scanner.scan() === ts.SyntaxKind.CommaToken) {
      position = scanner.getTokenEnd();
    } else {
      result = splice(result, previousEnd, previousEnd, ",");
      position = previousEnd + 1;
      offset = 1;
    }
  }
  const trailing = ts.getTrailingCommentRanges(result, position);
  if (trailing?.length) position = trailing[trailing.length - 1].end;
  const rest = result.slice(position, close + offset);
  const closing = rest.includes("\n") ? "" : `${eol}${indentAt(text, open)}`;
  return splice(result, position, position, `${eol}${indent}${item},${closing}`);
}

interface ImportRequest {
  readonly name: string;
  readonly module: string;
  /** Specifier prefix of the sibling imports this one is sorted among. */
  readonly group: string;
  readonly specifier: string;
}

function importStyle(source: ts.SourceFile): { quote: string; extension: string } {
  const specifiers = source.statements.flatMap((statement) =>
    ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
      ? [statement.moduleSpecifier]
      : [],
  );
  const relative =
    specifiers.find((entry) => /^\.\.?\/actions\//.test(entry.text)) ??
    specifiers.find((entry) => entry.text.startsWith("."));
  return {
    quote: specifiers[0]?.getText().startsWith("'") ? "'" : '"',
    extension: /\.(?:js|ts)$/.exec(relative?.text ?? "")?.[0] ?? "",
  };
}

function importLine(request: ImportRequest & { local: string }, quote: string): string {
  const clause =
    request.local === request.name ? request.name : `${request.name} as ${request.local}`;
  return `import { ${clause} } from ${quote}${request.specifier}${quote};`;
}

function insertImport(source: ts.SourceFile, request: ImportRequest & { local: string }): string {
  const text = source.text;
  const eol = newline(text);
  const { quote } = importStyle(source);
  const line = importLine(request, quote);
  const imports = source.statements.filter(ts.isImportDeclaration);
  const siblings = imports.filter(
    (entry) =>
      ts.isStringLiteral(entry.moduleSpecifier) &&
      entry.moduleSpecifier.text.startsWith(request.group),
  );
  const next = siblings.find(
    (entry) =>
      (entry.moduleSpecifier as ts.StringLiteral).text.localeCompare(request.specifier) > 0,
  );
  // Always after an import, so comments and directives above the first one stay put.
  const previous = next
    ? (imports[imports.indexOf(next) - 1] ?? next)
    : (siblings.at(-1) ?? imports.at(-1));
  if (!previous) {
    // Without imports, stay clear of a comment that belongs to the first statement.
    const first = source.statements[0];
    if (first && !ts.getLeadingCommentRanges(text, first.pos)?.length) {
      return splice(text, first.getStart(), first.getStart(), `${line}${eol}`);
    }
    return `${text}${text.endsWith("\n") ? "" : eol}${line}${eol}`;
  }
  const trailing = ts.getTrailingCommentRanges(text, previous.end);
  const position = trailing?.length ? trailing[trailing.length - 1].end : previous.end;
  return splice(text, position, position, `${eol}${line}`);
}

interface ResolvedImport extends ImportRequest {
  readonly local: string;
  readonly exists: boolean;
}

/** The local name each export has, or can be imported under without clashing. */
function resolveImports(
  source: ts.SourceFile,
  requests: readonly ImportRequest[],
): ResolvedImport[] {
  const declared = declaredNames(source);
  const bindings = importBindings(source);
  const taken = usedNames(source);
  return requests.map((request) => {
    const existing = bindings.find(
      (entry) =>
        entry.module === request.module &&
        entry.imported === request.name &&
        !entry.typeOnly &&
        !declared.has(entry.local),
    );
    if (existing) return { ...request, local: existing.local, exists: true };
    let local = request.name;
    for (let suffix = 2; taken.has(local); suffix += 1) local = `${request.name}_${suffix}`;
    taken.add(local);
    return { ...request, local, exists: false };
  });
}

/** Names that two imports or top-level declarations of a file both claim. */
function duplicateNames(source: ts.SourceFile): string[] {
  const names: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name) names.push(clause.name.text);
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) names.push(named.name.text);
      else if (named) names.push(...named.elements.map((element) => element.name.text));
    } else if (ts.isVariableStatement(statement)) {
      for (const { name } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name)) names.push(name.text);
      }
    } else if (
      // Overload signatures have no body and may repeat a name.
      ((ts.isFunctionDeclaration(statement) && statement.body) ||
        ts.isClassDeclaration(statement)) &&
      statement.name
    ) {
      names.push(statement.name.text);
    }
  }
  return names.filter((name, index) => names.indexOf(name) !== index);
}

function addImports(filePath: string, content: string, imports: readonly ResolvedImport[]): string {
  let result = content;
  for (const request of imports) {
    if (!request.exists) result = insertImport(parse(filePath, result), request);
  }
  return result;
}

function unwrap(expression: ts.Expression): ts.Expression {
  if (
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isParenthesizedExpression(expression)
  ) {
    return unwrap(expression.expression);
  }
  if (
    ts.isCallExpression(expression) &&
    expression.expression.getText() === "Object.freeze" &&
    expression.arguments.length === 1
  ) {
    return unwrap(expression.arguments[0]);
  }
  return expression;
}

function topLevelFunction(
  source: ts.SourceFile,
  name: string,
): ts.FunctionLikeDeclaration | undefined {
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name && statement.body)
      return statement;
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const value = declaration.initializer;
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === name &&
        value &&
        (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
      )
        return value;
    }
  }
  return undefined;
}

function returnedExpression(declaration: ts.FunctionLikeDeclaration): ts.Expression | undefined {
  const body = declaration.body!;
  if (!ts.isBlock(body)) return unwrap(body);
  const returns: ts.ReturnStatement[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) returns.push(node);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  const expression =
    returns.length === 1 && returns[0] === body.statements.at(-1)
      ? returns[0].expression
      : undefined;
  return expression && unwrap(expression);
}

/** Whether a name anywhere outside the imports refers to the action's descriptor. */
function mentions(root: ts.Node, bindings: readonly Binding[], action: ActionEdit): boolean {
  let found = false;
  walk(root, (node) => {
    if (
      ts.isIdentifier(node) &&
      !ts.isImportSpecifier(node.parent) &&
      bindings.some(
        (entry) => entry.local === node.text && entry.imported === action.descriptorName,
      )
    )
      found = true;
  });
  return found;
}

/** What one file looks like with respect to the action. */
interface State {
  /** The rules already hold. */
  readonly done: boolean;
  /** Insert the entry into a file that already has the imports. */
  readonly insert: (source: ts.SourceFile, locals: readonly string[]) => string;
}

function registryImports(source: ts.SourceFile, action: ActionEdit): ImportRequest[] {
  const { extension } = importStyle(source);
  return [
    {
      name: "handleAction",
      module: SERVER_MODULE,
      group: SERVER_MODULE,
      specifier: SERVER_MODULE,
    },
    {
      name: action.descriptorName,
      module: `src/actions/${action.slug}`,
      group: "../actions/",
      specifier: `../actions/${action.slug}${extension}`,
    },
    {
      name: action.handlerName,
      module: `src/server/actions/${action.slug}`,
      group: "./actions/",
      specifier: `./actions/${action.slug}${extension}`,
    },
  ];
}

/** The list of `handleAction(...)` entries the server registry returns. */
function registrationList(source: ts.SourceFile): { list: List; first: number } {
  const handlers = topLevelFunction(source, "createActionHandlers");
  const actions = topLevelFunction(source, "createActions");
  if (handlers && !actions) {
    const value = returnedExpression(handlers);
    if (value && ts.isArrayLiteralExpression(value)) return { list: arrayList(value), first: 0 };
    refuse("createActionHandlers() does not end in a single returned array literal");
  }
  if (actions && !handlers) {
    const value = returnedExpression(actions);
    if (
      value &&
      ts.isCallExpression(value) &&
      value.expression.getText() === "defineServerActions" &&
      value.arguments.length > 0
    ) {
      const list = {
        items: value.arguments,
        open: value.arguments.pos - 1,
        close: value.end - 1,
        padding: "",
      };
      return { list, first: 1 };
    }
    refuse("createActions() does not end in a single returned defineServerActions(...) call");
  }
  refuse(
    handlers
      ? "it defines both createActionHandlers() and createActions()"
      : "it defines neither createActionHandlers() nor createActions()",
  );
}

function inspectRegistry(source: ts.SourceFile, action: ActionEdit): State {
  const bindings = importBindings(source);
  const declared = declaredNames(source);
  const runtime = bindings.filter((entry) => !declared.has(entry.local));
  const module = `src/actions/${action.slug}`;
  const { list, first } = registrationList(source);
  const entries = list.items.slice(first);
  const direct = entries.filter(
    (item) =>
      ts.isCallExpression(item) &&
      item.arguments.length === 2 &&
      refersTo(item.expression, runtime, SERVER_MODULE, "handleAction") &&
      refersTo(item.arguments[0], runtime, module, action.descriptorName),
  );
  if (direct.length > 1) refuse(`${action.descriptorName} is registered more than once`);
  if (direct.length === 0) {
    if (entries.some((item) => mentions(item, bindings, action))) {
      refuse(
        `${action.descriptorName} is used in the returned list in a form that cannot be checked`,
      );
    }
    if (entries.some(ts.isSpreadElement) && mentions(source, bindings, action)) {
      refuse(`${action.descriptorName} may already be part of a spread in the returned list`);
    }
  }
  return {
    done: direct.length === 1,
    insert(updated, [wrapper, descriptor, handler]) {
      const locals = importBindings(updated);
      const target = registrationList(updated);
      // Keep generated entries in slug order.
      const later = target.list.items.findIndex((item, index) => {
        if (index < target.first || !ts.isCallExpression(item)) return false;
        const [argument] = item.arguments;
        if (!argument || !ts.isIdentifier(argument)) return false;
        const found = locals.find((entry) => entry.local === argument.text)?.module;
        return !!found?.startsWith("src/actions/") && found.localeCompare(module) > 0;
      });
      return insertItem(
        updated.text,
        target.list,
        later === -1 ? target.list.items.length : later,
        `${wrapper}(${descriptor}, ${handler})`,
      );
    },
  };
}

function authorizationImports(source: ts.SourceFile, action: ActionEdit): ImportRequest[] {
  const { extension } = importStyle(source);
  return [
    {
      name: action.descriptorName,
      module: `src/actions/${action.slug}`,
      group: "./actions/",
      specifier: `./actions/${action.slug}${extension}`,
    },
  ];
}

function routeMap(source: ts.SourceFile): ts.ObjectLiteralExpression {
  let map: ts.ObjectLiteralExpression | undefined;
  for (const statement of source.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !(statement.declarationList.flags & ts.NodeFlags.Const)
    )
      continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        declaration.name.text !== "actionsByRoute" ||
        !declaration.initializer
      )
        continue;
      const value = unwrap(declaration.initializer);
      if (ts.isObjectLiteralExpression(value)) map = value;
    }
  }
  if (!map) refuse("it has no top-level `const actionsByRoute = { ... }` object literal");
  let references = 0;
  walk(source, (node) => {
    if (ts.isIdentifier(node) && node.text === "actionsByRoute") references += 1;
  });
  if (references < 2) refuse("nothing reads actionsByRoute");
  return map;
}

/**
 * The route map as literal route keys with lists of names. Anything else could
 * hide a route the action is authorized on, so it is refused.
 */
function routeEntries(
  map: ts.ObjectLiteralExpression,
  declared: ReadonlySet<string>,
): { route: string; value: ts.ArrayLiteralExpression }[] {
  const entries = map.properties.map((property) => {
    if (
      !ts.isPropertyAssignment(property) ||
      !(ts.isStringLiteralLike(property.name) || ts.isIdentifier(property.name))
    )
      refuse("actionsByRoute has a spread, computed or shorthand entry");
    const route = property.name.text;
    const value = unwrap(property.initializer);
    if (
      !ts.isArrayLiteralExpression(value) ||
      !value.elements.every((element) => ts.isIdentifier(element) && !declared.has(element.text))
    )
      refuse(`the entry for ${route} is not a list of imported descriptor names`);
    return { route, value };
  });
  if (new Set(entries.map((entry) => entry.route)).size !== entries.length) {
    refuse("actionsByRoute has a route more than once");
  }
  return entries;
}

function inspectAuthorizations(source: ts.SourceFile, action: ActionEdit): State {
  const bindings = importBindings(source);
  const declared = declaredNames(source);
  const module = `src/actions/${action.slug}`;
  const entries = routeEntries(routeMap(source), declared);
  const listed: string[] = [];
  for (const { route, value } of entries) {
    for (const element of value.elements) {
      if (refersTo(element, bindings, module, action.descriptorName)) listed.push(route);
      else if (mentions(element, bindings, action))
        refuse(`${action.descriptorName} is imported from somewhere other than ${module}.ts`);
    }
  }
  const other = listed.find((route) => route !== action.routePath);
  if (other !== undefined) {
    refuse(`${action.descriptorName} is already authorized on ${JSON.stringify(other)}`);
  }
  return {
    done: listed.length > 0,
    insert(updated, [descriptor]) {
      const locals = importBindings(updated);
      const map = routeMap(updated);
      const current = routeEntries(map, declaredNames(updated));
      const existing = current.find((entry) => entry.route === action.routePath);
      if (existing) {
        const { elements } = existing.value;
        const later = elements.findIndex((element) => {
          const name = (element as ts.Identifier).text;
          const found = locals.find((entry) => entry.local === name)?.module;
          return !!found?.startsWith("src/actions/") && found.localeCompare(module) > 0;
        });
        return insertItem(
          updated.text,
          arrayList(existing.value),
          later === -1 ? elements.length : later,
          descriptor,
        );
      }
      const key = JSON.stringify(action.routePath);
      const literal =
        importStyle(updated).quote === "'" ? `'${key.slice(1, -1).replaceAll("'", "\\'")}'` : key;
      const later = current.findIndex((entry) => entry.route.localeCompare(action.routePath) > 0);
      return insertItem(
        updated.text,
        objectList(map),
        later === -1 ? current.length : later,
        `${literal}: [${descriptor}]`,
      );
    },
  };
}

interface Target {
  readonly filePath: string;
  readonly inspect: (source: ts.SourceFile, action: ActionEdit) => State;
  readonly imports: (source: ts.SourceFile, action: ActionEdit) => ImportRequest[];
  /** Describe the state `inspect` accepts, so that following it always succeeds. */
  readonly describe: (action: ActionEdit, locals: readonly string[]) => string[];
}

function plan(target: Target, content: string, action: ActionEdit): RegistryPlan {
  const { filePath } = target;
  let source: ts.SourceFile;
  try {
    source = parse(filePath, content);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { ok: false, reason: error.message, steps: ["Fix the syntax error."] };
  }
  try {
    const state = target.inspect(source, action);
    if (state.done) return { ok: true, content };
    const imports = resolveImports(source, target.imports(source, action));
    const updated = state.insert(
      parse(filePath, addImports(filePath, content, imports)),
      imports.map((request) => request.local),
    );
    const result = parse(filePath, updated);
    const clashes = duplicateNames(source);
    if (
      !preserves(source, result) ||
      duplicateNames(result).some((name) => !clashes.includes(name)) ||
      !target.inspect(result, action).done
    ) {
      refuse("the edit could not be verified");
    }
    return { ok: true, content: updated };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const imports = resolveImports(source, target.imports(source, action));
    const { quote } = importStyle(source);
    return {
      ok: false,
      reason: error.message,
      steps: [
        ...imports
          .filter((request) => !request.exists)
          .map((request) => importLine(request, quote)),
        ...target.describe(
          action,
          imports.map((request) => request.local),
        ),
      ],
    };
  }
}

export function planServerRegistry(content: string, action: ActionEdit): RegistryPlan {
  return plan(
    {
      filePath: SERVER_REGISTRY_PATH,
      inspect: inspectRegistry,
      imports: registryImports,
      describe: (_, [wrapper, descriptor, handler]) => [
        "Keep one top-level function, createActionHandlers() or createActions(), whose last",
        "statement is its only return: an array literal in createActionHandlers(), or a",
        "defineServerActions(options, ...) call in createActions().",
        `List ${wrapper}(${descriptor}, ${handler}) directly in it, once. Replace any entry`,
        "already there for this action with that one, such as an entry whose descriptor is",
        `imported through another module, and use ${descriptor} nowhere else in that list or`,
        "in anything spread into it.",
      ],
    },
    content,
    action,
  );
}

export function planAuthorizations(content: string, action: ActionEdit): RegistryPlan {
  const route = JSON.stringify(action.routePath);
  return plan(
    {
      filePath: AUTHORIZATION_PATH,
      inspect: inspectAuthorizations,
      imports: authorizationImports,
      describe: (_, [descriptor]) => [
        "Keep a top-level `const actionsByRoute = { ... }` object literal that actionsFor()",
        "reads. Give every entry a literal string route, each route once, and a list of",
        "imported descriptor names: no spreads, computed keys or variables declared in this file.",
        `List ${descriptor} under ${route} and under no other route. Replace any element there`,
        "that refers to this action some other way, such as through another module, and",
        "remove such elements from other routes.",
      ],
    },
    content,
    action,
  );
}

/** Relative action imports of a registry file, as project-relative module paths. */
export function actionImports(filePath: string, content: string): string[] {
  const source = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
  return importBindings(source)
    .map((entry) => entry.module)
    .filter((module) => /^src\/(?:server\/)?actions\//.test(module));
}
