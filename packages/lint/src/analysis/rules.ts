import path from "node:path";
import ts from "typescript";
import {
  ASKR_MODULE_PATTERN,
  POSITIONAL_DATA_CONCEPTS,
  RENDER_SCOPED_CONCEPTS,
  type ImportedAskrBinding,
} from "./catalog";
import { exitCanSkip } from "./hook-order";
import { workspaceRelativeFile } from "./project";
import { isTestSourcePath } from "./source-paths";
import type {
  AnalyzeDiagnostic,
  AnalyzeRule,
  AnalyzeSeverity,
  WorkspaceAnalysisContext,
} from "./types";

interface SourceBindings {
  readonly named: Map<string, ImportedAskrBinding & { readonly symbol?: ts.Symbol }>;
  readonly namespaces: Map<string, ts.Symbol | undefined>;
  readonly checker?: ts.TypeChecker;
}

const SOURCE_BINDING_CACHE = new WeakMap<ts.SourceFile, SourceBindings>();

const ANALYZED_JSX_MODULE_PATTERN = /^@askrjs\/(?:ui(?:\/|$)|themes\/components$)/;

interface SourceCallFact {
  readonly node: ts.CallExpression;
  readonly name: string;
}

interface SourceJsxFact {
  readonly node: ts.JsxOpeningLikeElement;
  readonly name: string;
}

interface SourceFacts {
  readonly bindings: SourceBindings;
  readonly nodes: readonly ts.Node[];
  readonly calls: readonly SourceCallFact[];
  readonly allCalls: readonly ts.CallExpression[];
  readonly jsx: readonly SourceJsxFact[];
  readonly constructions: readonly ts.NewExpression[];
}

const SOURCE_FACT_CACHE = new WeakMap<
  ts.SourceFile,
  { readonly checker?: ts.TypeChecker; readonly facts: SourceFacts }
>();

function sourceBindings(sourceFile: ts.SourceFile, checker?: ts.TypeChecker): SourceBindings {
  const cached = SOURCE_BINDING_CACHE.get(sourceFile);
  const activeChecker = checker ?? cached?.checker;
  if (cached && cached.checker === activeChecker) return cached;
  const named = new Map<string, ImportedAskrBinding & { readonly symbol?: ts.Symbol }>();
  const namespaces = new Map<string, ts.Symbol | undefined>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      (!ASKR_MODULE_PATTERN.test(statement.moduleSpecifier.text) &&
        !ANALYZED_JSX_MODULE_PATTERN.test(statement.moduleSpecifier.text))
    ) {
      continue;
    }
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        named.set(element.name.text, {
          imported: element.propertyName?.text ?? element.name.text,
          module: statement.moduleSpecifier.text,
          ...(activeChecker ? { symbol: activeChecker.getSymbolAtLocation(element.name) } : {}),
        });
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.set(bindings.name.text, activeChecker?.getSymbolAtLocation(bindings.name));
    }
  }
  const bindings = { named, namespaces, ...(activeChecker ? { checker: activeChecker } : {}) };
  SOURCE_BINDING_CACHE.set(sourceFile, bindings);
  return bindings;
}

function canonicalCallName(
  expression: ts.LeftHandSideExpression,
  bindings: SourceBindings,
): string | null {
  if (ts.isIdentifier(expression)) {
    const binding = bindings.named.get(expression.text);
    if (
      !binding ||
      (bindings.checker && binding.symbol !== bindings.checker.getSymbolAtLocation(expression))
    )
      return null;
    return binding.imported;
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    bindings.namespaces.has(expression.expression.text) &&
    (!bindings.checker ||
      bindings.namespaces.get(expression.expression.text) ===
        bindings.checker.getSymbolAtLocation(expression.expression))
  ) {
    return expression.name.text;
  }
  return null;
}

function canonicalJsxName(name: ts.JsxTagNameExpression, bindings: SourceBindings): string | null {
  if (ts.isIdentifier(name)) {
    const binding = bindings.named.get(name.text);
    if (
      !binding ||
      (bindings.checker && binding.symbol !== bindings.checker.getSymbolAtLocation(name))
    )
      return null;
    return binding.imported;
  }
  if (
    ts.isPropertyAccessExpression(name) &&
    ts.isIdentifier(name.expression) &&
    bindings.namespaces.has(name.expression.text) &&
    (!bindings.checker ||
      bindings.namespaces.get(name.expression.text) ===
        bindings.checker.getSymbolAtLocation(name.expression))
  ) {
    return name.name.text;
  }
  return null;
}

function sourceFacts(sourceFile: ts.SourceFile, checker?: ts.TypeChecker): SourceFacts {
  const cached = SOURCE_FACT_CACHE.get(sourceFile);
  const activeChecker = checker ?? cached?.checker ?? SOURCE_BINDING_CACHE.get(sourceFile)?.checker;
  if (cached && cached.checker === activeChecker) return cached.facts;
  const bindings = sourceBindings(sourceFile, activeChecker);
  const nodes: ts.Node[] = [];
  const calls: SourceCallFact[] = [];
  const allCalls: ts.CallExpression[] = [];
  const jsx: SourceJsxFact[] = [];
  const constructions: ts.NewExpression[] = [];
  const walk = (node: ts.Node): void => {
    nodes.push(node);
    if (ts.isCallExpression(node)) {
      allCalls.push(node);
      const name = canonicalCallName(node.expression, bindings);
      if (name) calls.push({ node, name });
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = canonicalJsxName(node.tagName, bindings);
      if (name) jsx.push({ node, name });
    } else if (ts.isNewExpression(node)) {
      constructions.push(node);
    }
    ts.forEachChild(node, walk);
  };
  walk(sourceFile);
  const facts = { bindings, nodes, calls, allCalls, jsx, constructions };
  SOURCE_FACT_CACHE.set(sourceFile, { checker: activeChecker, facts });
  return facts;
}

function location(
  context: WorkspaceAnalysisContext,
  node: ts.Node,
): Pick<AnalyzeDiagnostic, "column" | "file" | "line" | "workspace"> {
  const sourceFile = node.getSourceFile();
  const point = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return {
    workspace: context.workspace.name,
    file: workspaceRelativeFile(context, sourceFile.fileName),
    line: point.line + 1,
    column: point.character + 1,
  };
}

function diagnostic(
  context: WorkspaceAnalysisContext,
  node: ts.Node,
  rule: Pick<AnalyzeRule, "category" | "id" | "severity">,
  message: string,
  remediation?: string,
  fix?: AnalyzeDiagnostic["fix"],
): AnalyzeDiagnostic {
  return {
    ruleId: rule.id,
    category: rule.category,
    severity: rule.severity,
    message,
    ...location(context, node),
    ...(remediation ? { remediation } : {}),
    ...(fix ? { fix } : {}),
  };
}

function visit(
  sourceFile: ts.SourceFile,
  callback: (node: ts.Node) => void,
  checker?: ts.TypeChecker,
): void {
  for (const node of sourceFacts(sourceFile, checker).nodes) {
    callback(node);
  }
}

function runtimeLiteralText(node: ts.Node): string | null {
  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    return node.text;
  }
  return null;
}

function containingFunction(node: ts.Node): ts.SignatureDeclaration | null {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionLike(current)) return current;
  }
  return null;
}

function isControlFlowAncestor(node: ts.Node, boundary: ts.Node): boolean {
  for (
    let child = node, current = node.parent;
    current && current !== boundary;
    child = current, current = current.parent
  ) {
    if (
      (ts.isIfStatement(current) && current.expression !== child) ||
      (ts.isConditionalExpression(current) && current.condition !== child) ||
      (ts.isSwitchStatement(current) && current.expression !== child) ||
      (ts.isForStatement(current) && current.initializer !== child) ||
      ts.isForInStatement(current) ||
      ts.isForOfStatement(current) ||
      ts.isWhileStatement(current) ||
      ts.isDoStatement(current) ||
      (ts.isTryStatement(current) && current.catchClause === child)
    ) {
      return true;
    }
    if (
      ts.isBinaryExpression(current) &&
      current.right === child &&
      [
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.AmpersandAmpersandEqualsToken,
        ts.SyntaxKind.BarBarEqualsToken,
        ts.SyntaxKind.QuestionQuestionEqualsToken,
      ].includes(current.operatorToken.kind)
    ) {
      return true;
    }
  }
  return false;
}

function functionName(node: ts.SignatureDeclaration): string | null {
  if ("name" in node && node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  }
  return null;
}

const stableRenderRule: AnalyzeRule = {
  id: "askr/stable-render-call",
  category: "correctness",
  severity: "error",
  description: "Render-scoped Askr primitives must have stable top-level call order.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        const name = canonicalCallName(node.expression, bindings);
        if (!name || (!RENDER_SCOPED_CONCEPTS.has(name) && !POSITIONAL_DATA_CONCEPTS.has(name))) {
          return;
        }
        const owner = containingFunction(node);
        if (!owner) {
          if (POSITIONAL_DATA_CONCEPTS.has(name)) return;
          diagnostics.push(
            diagnostic(
              context,
              node.expression,
              this,
              `${name}() is render-scoped and cannot be called at module scope.`,
              `Move ${name}() to the top level of an Askr component.`,
            ),
          );
          return;
        }
        const conditional = isControlFlowAncestor(node, owner);
        if (
          (conditional || exitCanSkip(node, owner, context.checker)) &&
          (!POSITIONAL_DATA_CONCEPTS.has(name) ||
            /^[A-Z]/.test(functionName(owner) ?? "") ||
            containsJsx(owner))
        ) {
          diagnostics.push(
            diagnostic(
              context,
              node.expression,
              this,
              conditional
                ? `${name}() is called conditionally, so its render position is unstable.`
                : `${name}() can be skipped by an earlier exit, so its render position is unstable.`,
              conditional
                ? `Call ${name}() unconditionally at the top level and branch on its result.`
                : `Call ${name}() before the first statement that can return or leave early.`,
            ),
          );
        }
      });
    }
    return diagnostics;
  },
};

interface StateBindings {
  readonly getters: Set<string>;
  readonly setters: Set<string>;
  readonly getterSymbols: Set<ts.Symbol>;
  readonly setterSymbols: Set<ts.Symbol>;
  readonly owners: Map<ts.Symbol, ts.SignatureDeclaration | null>;
}

function collectStateBindings(sourceFile: ts.SourceFile, checker: ts.TypeChecker): StateBindings {
  const getters = new Set<string>();
  const setters = new Set<string>();
  const getterSymbols = new Set<ts.Symbol>();
  const setterSymbols = new Set<ts.Symbol>();
  const owners = new Map<ts.Symbol, ts.SignatureDeclaration | null>();
  for (const { node: call, name } of sourceFacts(sourceFile, checker).calls) {
    if (
      name !== "state" ||
      !ts.isVariableDeclaration(call.parent) ||
      call.parent.initializer !== call
    ) {
      continue;
    }
    const node = call.parent;
    const owner = containingFunction(node);
    if (ts.isIdentifier(node.name)) {
      getters.add(node.name.text);
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol) {
        getterSymbols.add(symbol);
        owners.set(symbol, owner);
      }
    }
    if (ts.isArrayBindingPattern(node.name)) {
      const [getter, setter] = node.name.elements;
      if (getter && ts.isBindingElement(getter) && ts.isIdentifier(getter.name)) {
        getters.add(getter.name.text);
        const symbol = checker.getSymbolAtLocation(getter.name);
        if (symbol) {
          getterSymbols.add(symbol);
          owners.set(symbol, owner);
        }
      }
      if (setter && ts.isBindingElement(setter) && ts.isIdentifier(setter.name)) {
        setters.add(setter.name.text);
        const symbol = checker.getSymbolAtLocation(setter.name);
        if (symbol) {
          setterSymbols.add(symbol);
          owners.set(symbol, owner);
        }
      }
    }
  }
  return { getters, setters, getterSymbols, setterSymbols, owners };
}

function stateBindingSymbol(
  node: ts.Identifier,
  names: ReadonlySet<string>,
  symbols: ReadonlySet<ts.Symbol>,
  checker: ts.TypeChecker,
): ts.Symbol | null {
  if (!names.has(node.text)) return null;
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && symbols.has(symbol) ? symbol : null;
}

function stateGetterSymbol(
  node: ts.Identifier,
  state: StateBindings,
  checker: ts.TypeChecker,
): ts.Symbol | null {
  return stateBindingSymbol(node, state.getters, state.getterSymbols, checker);
}

function stateSetterSymbol(
  node: ts.Identifier,
  state: StateBindings,
  checker: ts.TypeChecker,
): ts.Symbol | null {
  return stateBindingSymbol(node, state.setters, state.setterSymbols, checker);
}

function isCallableJsxProp(node: ts.Identifier, checker: ts.TypeChecker): boolean {
  const expression = node.parent;
  if (!ts.isJsxExpression(expression) || !expression.expression) return false;
  const attribute = expression.parent;
  if (!ts.isJsxAttribute(attribute)) return false;
  const opening = attribute.parent.parent;
  if (!ts.isJsxOpeningLikeElement(opening)) return false;
  const attributeName = ts.isIdentifier(attribute.name)
    ? attribute.name.text
    : ts.isJsxNamespacedName(attribute.name) && ts.isIdentifier(attribute.name.name)
      ? attribute.name.name.text
      : null;
  if (!attributeName) return false;
  let expected = checker.getContextualType(expression.expression);
  if (!expected || expected.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
    const tagType = checker.getTypeAtLocation(opening.tagName);
    for (const signature of tagType.getCallSignatures()) {
      const propsParameter = signature.parameters[0];
      if (!propsParameter) continue;
      const propsType = checker.getTypeOfSymbolAtLocation(propsParameter, opening.tagName);
      const prop = propsType.getProperty(attributeName);
      if (!prop) continue;
      expected = checker.getTypeOfSymbolAtLocation(prop, attribute);
      if (expected.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) continue;
      if (expected.getCallSignatures().length > 0 || expected.isUnion()) break;
    }
  }
  if (!expected || expected.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
  return isCallableType(expected);
}

function isCallableType(type: ts.Type | undefined): boolean {
  return Boolean(
    type &&
    (type.isUnion() ? type.types.some(isCallableType) : type.getCallSignatures().length > 0),
  );
}

function identifierIsReadAsValue(node: ts.Identifier, checker: ts.TypeChecker): boolean {
  const parent = node.parent;
  if (ts.isCallExpression(parent) && parent.expression === node) return false;
  if (ts.isPropertyAccessExpression(parent)) {
    // A getter can be a receiver (`count.foo`) and a property name (`obj.count`)
    // without being read as the state value itself.
    if (parent.expression === node || parent.name === node) return false;
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && parent.name === node) return false;
  if (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isPropertyDeclaration(parent) && parent.name === node) ||
    (ts.isPropertySignature(parent) && parent.name === node) ||
    (ts.isMethodDeclaration(parent) && parent.name === node) ||
    (ts.isMethodSignature(parent) && parent.name === node) ||
    (ts.isExportSpecifier(parent) && (parent.name === node || parent.propertyName === node)) ||
    (ts.isTypeQueryNode(parent) && parent.exprName === node)
  ) {
    return false;
  }
  if (ts.isJsxAttribute(parent) && parent.name === node) return false;
  if (isCallableType(checker.getContextualType(node)) || isCallableJsxProp(node, checker))
    return false;
  if (isWatchSourceReference(node, checker)) return false;
  if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
    const opening = parent.parent.parent.parent;
    if (ts.isJsxOpeningLikeElement(opening) && ts.isIdentifier(parent.parent.name)) {
      const owners = sourceBindings(node.getSourceFile(), checker);
      const component = canonicalJsxName(opening.tagName, owners);
      const prop = parent.parent.name.text;
      if (
        (component === "For" && prop === "each") ||
        ((component === "Show" || component === "Match") && prop === "when")
      )
        return false;
    }
  }
  if (ts.isCallExpression(parent) && parent.arguments.some((argument) => argument === node)) {
    const parameter =
      checker.getResolvedSignature(parent)?.parameters[parent.arguments.indexOf(node)];
    if (!parameter) return false;
    const expected = checker.getTypeOfSymbolAtLocation(parameter, node);
    const primitive = (type: ts.Type): boolean =>
      type.isUnion()
        ? type.types.every(primitive)
        : Boolean(
            type.flags &
            (ts.TypeFlags.StringLike |
              ts.TypeFlags.NumberLike |
              ts.TypeFlags.BooleanLike |
              ts.TypeFlags.BigIntLike |
              ts.TypeFlags.Null |
              ts.TypeFlags.Undefined),
          );
    return primitive(expected);
  }
  if (
    ts.isConditionalExpression(parent) &&
    parent.condition !== node &&
    ts.isVariableDeclaration(parent.parent) &&
    !parent.parent.type
  )
    return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isShorthandPropertyAssignment(parent)) {
    const property = checker.getContextualType(parent.parent)?.getProperty(node.text);
    if (property && isCallableType(checker.getTypeOfSymbolAtLocation(property, node))) return false;
    return true;
  }
  // All remaining expression positions (arguments, operators, assignments,
  // object values, template substitutions, JSX expressions, and returns) read
  // the identifier's value.
  return true;
}

function isWatchSourceReference(node: ts.Identifier, checker: ts.TypeChecker): boolean {
  let sourceExpression: ts.Node = node;
  while (
    sourceExpression.parent &&
    (ts.isArrayLiteralExpression(sourceExpression.parent) ||
      ts.isAsExpression(sourceExpression.parent) ||
      ts.isParenthesizedExpression(sourceExpression.parent))
  ) {
    sourceExpression = sourceExpression.parent;
  }

  const call = sourceExpression.parent;
  if (!call || !ts.isCallExpression(call) || call.arguments[0] !== sourceExpression) return false;
  if (!ts.isIdentifier(call.expression)) return false;

  const localName = call.expression.text;
  return node.getSourceFile().statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "@askrjs/askr/resources"
    ) {
      return false;
    }
    if (
      !statement.importClause?.namedBindings ||
      !ts.isNamedImports(statement.importClause.namedBindings)
    ) {
      return false;
    }
    const callSymbol = checker.getSymbolAtLocation(call.expression);
    return statement.importClause.namedBindings.elements.some((specifier) => {
      if (
        specifier.name.text !== localName ||
        (specifier.propertyName?.text ?? specifier.name.text) !== "watch"
      ) {
        return false;
      }
      const importSymbol = checker.getSymbolAtLocation(specifier.name);
      return Boolean(callSymbol && importSymbol && callSymbol === importSymbol);
    });
  });
}

const stateAccessRule: AnalyzeRule = {
  id: "askr/state-access",
  category: "correctness",
  severity: "error",
  description: "State getters must be called and state setters require a value or updater.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const state = collectStateBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          stateSetterSymbol(node.expression, state, context.checker) &&
          node.arguments.length === 0
        ) {
          diagnostics.push(
            diagnostic(
              context,
              node.expression,
              this,
              `State setter '${node.expression.text}' is called without a value or updater.`,
              "Pass the next value or a functional updater.",
            ),
          );
        } else if (
          ts.isIdentifier(node) &&
          stateGetterSymbol(node, state, context.checker) &&
          identifierIsReadAsValue(node, context.checker)
        ) {
          diagnostics.push(
            diagnostic(
              context,
              node,
              this,
              `State getter '${node.text}' is used as a value instead of being called.`,
              `Read it with ${node.text}().`,
            ),
          );
        }
      });
    }
    return diagnostics;
  },
};

const stateRenderWriteRule: AnalyzeRule = {
  id: "askr/state-render-write",
  category: "correctness",
  severity: "error",
  description: "State must not be mutated during component render.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const state = collectStateBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        let cell: { name: string; symbol: ts.Symbol } | null = null;
        if (ts.isIdentifier(node.expression)) {
          const symbol = stateSetterSymbol(node.expression, state, context.checker);
          if (symbol) cell = { name: node.expression.text, symbol };
        } else if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "set" &&
          ts.isIdentifier(node.expression.expression)
        ) {
          const symbol = stateGetterSymbol(node.expression.expression, state, context.checker);
          if (symbol) cell = { name: node.expression.expression.text, symbol };
        }
        if (!cell) return;
        const declarationOwner = state.owners.get(cell.symbol);
        if (!declarationOwner || containingFunction(node) !== declarationOwner) return;
        diagnostics.push(
          diagnostic(
            context,
            node.expression,
            this,
            `State '${cell.name}' is mutated during component render.`,
            "Move the update to an event handler, task, or other post-render operation.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

type ResourceLoader =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration;

function resolveResourceLoader(
  expression: ts.Expression | undefined,
  checker: ts.TypeChecker,
  seen = new Set<ts.Symbol>(),
  depth = 0,
): ResourceLoader | undefined {
  if (!expression || depth > 8) return undefined;
  const candidate = unwrapStaticExpression(expression);
  if (ts.isArrowFunction(candidate) || ts.isFunctionExpression(candidate)) return candidate;
  if (!ts.isIdentifier(candidate)) return undefined;
  let symbol = checker.getSymbolAtLocation(candidate);
  if (!symbol || seen.has(symbol)) return undefined;
  seen.add(symbol);
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    try {
      symbol = checker.getAliasedSymbol(symbol);
    } catch {
      return undefined;
    }
  }
  const declaration = symbol.valueDeclaration;
  if (declaration && ts.isFunctionDeclaration(declaration)) return declaration;
  if (
    declaration &&
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer &&
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0
  )
    return resolveResourceLoader(declaration.initializer, checker, seen, depth + 1);
  return undefined;
}

const resourceCancellationRule: AnalyzeRule = {
  id: "askr/resource-cancellation",
  category: "correctness",
  severity: "warning",
  description: "Resource loaders should forward their AbortSignal to cancellable requests.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (
          !ts.isCallExpression(node) ||
          canonicalCallName(node.expression, bindings) !== "resource"
        ) {
          return;
        }
        const checker = context.checker;
        const firstLoader = resolveResourceLoader(node.arguments[0], checker);
        const sourceLoader = resolveResourceLoader(node.arguments[1], checker);
        const other = node.arguments[1];
        const deps =
          other && unwrapStaticExpression(cancellationConstInitializer(other, checker) ?? other);
        if (!sourceLoader && deps && !ts.isArrayLiteralExpression(deps)) return;
        const loader = sourceLoader ?? firstLoader;
        if (!loader) {
          if (node.arguments[0] && !isProvablyNonFunction(node.arguments[0])) return;
          diagnostics.push(
            diagnostic(
              context,
              node.expression,
              this,
              "resource() requires a loader function.",
              "Pass a loader that accepts { signal } and returns the resource value.",
            ),
          );
          return;
        }
        const parameter = loader.parameters[sourceLoader ? 1 : 0];
        const missing = uncancelledRequest(loader, parameter, checker);
        if (missing) {
          diagnostics.push(
            diagnostic(
              context,
              missing.call.expression,
              this,
              `resource() performs ${missing.name} without forwarding its own cancellation signal.`,
              "Pass the resource operation's signal in this request input or fetch options.",
            ),
          );
        }
      });
    }
    return diagnostics;
  },
};

function hasUnstableDependency(deps: ts.Expression): boolean {
  if (!ts.isArrayLiteralExpression(deps)) return false;
  return deps.elements.some(
    (element) =>
      ts.isObjectLiteralExpression(element) ||
      ts.isArrayLiteralExpression(element) ||
      ts.isArrowFunction(element) ||
      ts.isFunctionExpression(element) ||
      ts.isNewExpression(element),
  );
}

const stableDependenciesRule: AnalyzeRule = {
  id: "askr/stable-dependencies",
  category: "performance",
  severity: "warning",
  description: "Resource dependency entries should have stable identity.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        const name = canonicalCallName(node.expression, bindings);
        let deps: ts.Expression | undefined;
        if (name === "resource") {
          deps = node.arguments[1];
        } else if (name === "stream") {
          const options = node.arguments[1];
          if (options && ts.isObjectLiteralExpression(options)) {
            deps = optionExpression(options, "deps");
          }
        }
        if (!deps || !hasUnstableDependency(deps)) return;
        diagnostics.push(
          diagnostic(
            context,
            deps,
            this,
            `${name}() dependencies contain a render-time allocation with unstable identity.`,
            "Depend on primitive values or stable references.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

function jsxAttributes(node: ts.JsxOpeningLikeElement): Map<string, ts.JsxAttribute> {
  return new Map(
    node.attributes.properties.flatMap((attribute) =>
      ts.isJsxAttribute(attribute) && ts.isIdentifier(attribute.name)
        ? [[attribute.name.text, attribute] as const]
        : [],
    ),
  );
}

function hasJsxSpreadAttribute(node: ts.JsxOpeningLikeElement): boolean {
  return node.attributes.properties.some(ts.isJsxSpreadAttribute);
}

function hasNonEmptyJsxAttribute(attribute: ts.JsxAttribute | undefined): boolean {
  if (!attribute) return false;
  if (!attribute.initializer) return true;
  if (ts.isStringLiteral(attribute.initializer))
    return attribute.initializer.text.trim().length > 0;
  const expression = jsxExpression(attribute);
  if (!expression) return false;
  if (ts.isStringLiteralLike(expression)) return expression.text.trim().length > 0;
  return ![
    ts.SyntaxKind.FalseKeyword,
    ts.SyntaxKind.NullKeyword,
    ts.SyntaxKind.UndefinedKeyword,
  ].includes(expression.kind);
}

function staticallyNonFunction(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  if (
    ts.isArrowFunction(expression) ||
    ts.isFunctionExpression(expression) ||
    ts.isClassExpression(expression)
  ) {
    return false;
  }
  if (
    ts.isStringLiteral(expression) ||
    ts.isNumericLiteral(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword ||
    ts.isObjectLiteralExpression(expression) ||
    ts.isArrayLiteralExpression(expression)
  ) {
    return true;
  }
  const type = checker.getTypeAtLocation(expression);
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return false;
  if (type.isUnion()) return type.types.every((member) => staticallyNonFunctionType(member));
  return staticallyNonFunctionType(type);
}

function staticallyNonFunctionType(type: ts.Type): boolean {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return false;
  if (type.isUnion()) {
    return type.types.some(
      (member) =>
        !(member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.VoidLike)) &&
        staticallyNonFunctionType(member),
    );
  }
  return type.getCallSignatures().length === 0;
}

function staticallyNotTrue(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  if (expression.kind === ts.SyntaxKind.TrueKeyword) return false;
  if (
    ts.isStringLiteral(expression) ||
    ts.isNumericLiteral(expression) ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword ||
    ts.isObjectLiteralExpression(expression) ||
    ts.isArrayLiteralExpression(expression)
  ) {
    return true;
  }
  const type = checker.getTypeAtLocation(expression);
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return false;
  return staticallyNotTrueType(type, checker);
}

function staticallyNotTrueType(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return false;
  if (type.isUnion()) return type.types.every((member) => staticallyNotTrueType(member, checker));
  if (type.flags & ts.TypeFlags.BooleanLike) {
    return (type.flags & ts.TypeFlags.BooleanLiteral) !== 0 && type === checker.getFalseType();
  }
  return true;
}

const forContractRule: AnalyzeRule = {
  id: "askr/for-contract",
  category: "correctness",
  severity: "error",
  description: "For requires an each source and exactly one explicit key strategy.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) {
          return;
        }
        if (canonicalJsxName(node.tagName, bindings) !== "For" || hasJsxSpreadAttribute(node))
          return;
        const attributes = jsxAttributes(node);
        if (!attributes.has("each")) {
          diagnostics.push(
            diagnostic(
              context,
              node.tagName,
              this,
              "<For> is missing its required each source.",
              "Pass an array or accessor with each={...}.",
            ),
          );
        }
        const by = attributes.get("by");
        const byIndex = attributes.get("byIndex");
        if (!by && !byIndex) {
          diagnostics.push(
            diagnostic(
              context,
              node.tagName,
              this,
              "<For> requires a stable by function or explicit byIndex.",
              "Prefer by={(item) => item.id}; use byIndex only for positional lists.",
            ),
          );
        } else if (by && byIndex) {
          diagnostics.push(
            diagnostic(
              context,
              byIndex,
              this,
              "<For> accepts either by or byIndex, not both.",
              "Remove one key strategy.",
            ),
          );
        }
        if (by) {
          const expression =
            by.initializer && ts.isJsxExpression(by.initializer)
              ? by.initializer.expression
              : undefined;
          if (!expression || staticallyNonFunction(expression, context.checker)) {
            diagnostics.push(
              diagnostic(
                context,
                by,
                this,
                "<For> by must be a function.",
                "Pass by={(item) => item.id} or use byIndex for positional lists.",
              ),
            );
          }
        }
        if (byIndex?.initializer) {
          const expression = ts.isJsxExpression(byIndex.initializer)
            ? byIndex.initializer.expression
            : undefined;
          if (!expression || staticallyNotTrue(expression, context.checker)) {
            diagnostics.push(
              diagnostic(
                context,
                byIndex,
                this,
                "<For> byIndex must be true.",
                "Use bare byIndex or byIndex={true} for positional lists.",
              ),
            );
          }
        }
        const element =
          ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent) ? node.parent : null;
        if (
          ts.isJsxSelfClosingElement(node) ||
          (element &&
            element.children.every(
              (child) => ts.isJsxText(child) && child.text.trim().length === 0,
            ))
        ) {
          diagnostics.push(
            diagnostic(
              context,
              node.tagName,
              this,
              "<For> is missing its item renderer child.",
              "Provide a function child such as {(item) => <Row item={item} />}.",
            ),
          );
        }
      });
    }
    return diagnostics;
  },
};

const controlContractRule: AnalyzeRule = {
  id: "askr/control-contract",
  category: "correctness",
  severity: "error",
  description: "Show, Case, and Match must satisfy their structural JSX contracts.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
        const name = canonicalJsxName(node.tagName, bindings);
        if (name !== "Show" && name !== "Match" && name !== "Case") return;
        const attributes = jsxAttributes(node);
        if (
          (name === "Show" || name === "Match") &&
          !hasJsxSpreadAttribute(node) &&
          !attributes.has("when")
        ) {
          diagnostics.push(
            diagnostic(
              context,
              node.tagName,
              this,
              `<${name}> is missing its required when condition.`,
              "Pass a value or reactive accessor with when={...}.",
            ),
          );
        }
        if (name === "Match") {
          const ownElement =
            ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent) ? node.parent : node;
          const parentElement = ownElement.parent;
          const parentOpening = ts.isJsxElement(parentElement)
            ? parentElement.openingElement
            : null;
          if (!parentOpening || canonicalJsxName(parentOpening.tagName, bindings) !== "Case") {
            diagnostics.push(
              diagnostic(
                context,
                node.tagName,
                this,
                "<Match> may only be used as a direct child of <Case>.",
                "Move this branch directly inside a <Case> boundary.",
              ),
            );
          }
        }
        if (name === "Case" && ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent)) {
          for (const child of node.parent.children) {
            if (ts.isJsxText(child) && child.text.trim() === "") continue;
            if (
              ts.isJsxExpression(child) &&
              (!child.expression ||
                child.expression.kind === ts.SyntaxKind.NullKeyword ||
                child.expression.kind === ts.SyntaxKind.FalseKeyword)
            ) {
              continue;
            }
            if (
              ts.isJsxElement(child) &&
              canonicalJsxName(child.openingElement.tagName, bindings) === "Match"
            ) {
              continue;
            }
            diagnostics.push(
              diagnostic(
                context,
                child,
                this,
                "<Case> may only contain direct <Match> branches, null, false, or whitespace.",
                "Move non-branch content into a <Match> child.",
              ),
            );
          }
        }
      });
    }
    return diagnostics;
  },
};

const stableKeyRule: AnalyzeRule = {
  id: "askr/stable-key",
  category: "performance",
  severity: "warning",
  description: "Dynamic lists should use stable data keys instead of positions.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
        if (canonicalJsxName(node.tagName, bindings) !== "For" || hasJsxSpreadAttribute(node))
          return;
        const by = jsxAttributes(node).get("by");
        if (
          !by ||
          !ts.isJsxAttribute(by) ||
          !by.initializer ||
          !ts.isJsxExpression(by.initializer)
        ) {
          return;
        }
        const expression = by.initializer.expression;
        if (
          !expression ||
          (!ts.isArrowFunction(expression) && !ts.isFunctionExpression(expression))
        ) {
          return;
        }
        const indexName = expression.parameters[1]?.name.getText();
        const bodyText = expression.body.getText();
        if (indexName && bodyText === indexName) {
          diagnostics.push(
            diagnostic(
              context,
              expression.body,
              this,
              "<For> uses its item index as a key, which is unstable across insertions.",
              "Use a stable identifier from the item, or spell byIndex explicitly for a positional list.",
            ),
          );
        }
      });
    }
    return diagnostics;
  },
};

function reactiveMapReceiver(
  expression: ts.Expression,
  state: StateBindings,
  checker: ts.TypeChecker,
): boolean {
  if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) {
    return Boolean(stateGetterSymbol(expression.expression, state, checker));
  }
  if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)) {
    return reactiveMapReceiver(expression.expression.expression, state, checker);
  }
  if (ts.isPropertyAccessExpression(expression)) {
    return reactiveMapReceiver(expression.expression, state, checker);
  }
  return false;
}

const preferForRule: AnalyzeRule = {
  id: "askr/prefer-for",
  category: "performance",
  severity: "warning",
  description: "Reactive JSX collections should use For for keyed reconciliation.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const state = collectStateBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (
          !ts.isCallExpression(node) ||
          !ts.isPropertyAccessExpression(node.expression) ||
          node.expression.name.text !== "map" ||
          !reactiveMapReceiver(node.expression.expression, state, context.checker) ||
          !node.parent ||
          !ts.isJsxExpression(node.parent)
        ) {
          return;
        }
        diagnostics.push(
          diagnostic(
            context,
            node.expression.name,
            this,
            "A reactive collection is rendered with .map(), bypassing keyed <For> reconciliation.",
            "Render it with <For each={...} by={...}>. This semantic rewrite is report-only.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

function containsJsx(node: ts.Node): boolean {
  let found = false;
  const walk = (candidate: ts.Node): void => {
    if (found) return;
    if (ts.isJsxElement(candidate) || ts.isJsxSelfClosingElement(candidate)) {
      found = true;
      return;
    }
    ts.forEachChild(candidate, walk);
  };
  walk(node);
  return found;
}

function isAsyncFunction(node: ts.SignatureDeclaration): boolean {
  return (
    (ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined)?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
    ) ?? false
  );
}

function resolvedFunction(
  expression: ts.Expression | undefined,
  context: WorkspaceAnalysisContext,
): ts.SignatureDeclaration | null {
  if (!expression) return null;
  if (
    ts.isArrowFunction(expression) ||
    ts.isFunctionExpression(expression) ||
    ts.isFunctionDeclaration(expression)
  ) {
    return expression;
  }
  if (!ts.isIdentifier(expression)) return null;
  let symbol = context.checker.getSymbolAtLocation(expression);
  if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    symbol = context.checker.getAliasedSymbol(symbol);
  }
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (declaration && ts.isFunctionDeclaration(declaration)) return declaration;
  if (
    declaration &&
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer &&
    (ts.isArrowFunction(declaration.initializer) ||
      ts.isFunctionExpression(declaration.initializer))
  ) {
    return declaration.initializer;
  }
  return null;
}

type RoutePageAnalysisScope = {
  readonly pathPrefix: string | null;
  indexCount: number;
};

type RouteDefinitionAnalysisScope = {
  readonly page: RoutePageAnalysisScope | null;
  readonly protectedAccess?: "present" | "absent" | "unknown";
};

type RouteDefinitionCallVisitor = (
  call: ts.CallExpression,
  name: string,
  scope: RouteDefinitionAnalysisScope,
) => void;

function routeDefinitionCallback(
  call: ts.CallExpression,
  name: "group" | "page",
  context: WorkspaceAnalysisContext,
): ts.SignatureDeclaration | null {
  const candidate = name === "group" ? call.arguments[1] : call.arguments.at(-1);
  return resolvedFunction(candidate, context);
}

function normalizeRoutePrefix(pathname: string): string | null {
  if (!pathname.startsWith("/")) return null;
  if (pathname === "/") return pathname;
  return pathname.replace(/\/+$/, "") || "/";
}

function analyzedPagePrefix(pathname: string): string | null {
  if (!pathname) return null;
  return normalizeRoutePrefix(pathname.startsWith("/") ? pathname : `/${pathname}`);
}

function joinAnalyzedRoutePath(prefix: string, pathname: string): string {
  const child = pathname.replace(/^\/+|\/+$/g, "");
  if (!child) return prefix;
  return prefix === "/" ? `/${child}` : `${prefix}/${child}`;
}

function analyzedRoutePath(
  call: ts.CallExpression,
  name: string,
  scope: RouteDefinitionAnalysisScope,
): string | null {
  if (name !== "route" && name !== "page") return null;
  const literal = call.arguments[0];
  if (!literal || !ts.isStringLiteral(literal)) return null;
  if (name === "page") return scope.page ? null : analyzedPagePrefix(literal.text);
  if (literal.text.startsWith("/")) return scope.page ? null : normalizeRoutePrefix(literal.text);
  return scope.page?.pathPrefix ? joinAnalyzedRoutePath(scope.page.pathPrefix, literal.text) : null;
}

const ROUTE_DEFINITION_CALLS = new Set(["route", "page", "index", "group", "fallback"]);

function walkRouteDefinition(
  context: WorkspaceAnalysisContext,
  definition: ts.SignatureDeclaration,
  scope: RouteDefinitionAnalysisScope,
  visitor: RouteDefinitionCallVisitor,
  active = new Set<ts.SignatureDeclaration>(),
): void {
  if (active.has(definition)) return;
  active.add(definition);
  const bindings = sourceBindings(definition.getSourceFile(), context.checker);
  const body =
    ts.isArrowFunction(definition) ||
    ts.isFunctionExpression(definition) ||
    ts.isFunctionDeclaration(definition)
      ? definition.body
      : undefined;
  if (body) {
    const walkNode = (node: ts.Node): void => {
      if (node !== body && ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node)) {
        if (scope.protectedAccess !== undefined) {
          // These expressions execute in the caller's access scope before a
          // helper or DSL callback runs. Function bodies remain uninvoked here.
          walkNode(node.expression);
          for (const argument of node.arguments) walkNode(argument);
        }
        const name =
          scope.protectedAccess === undefined
            ? canonicalCallName(node.expression, bindings)
            : cancellationImportName(node.expression, context.checker, /^@askrjs\/askr\/router$/);
        if (name && ROUTE_DEFINITION_CALLS.has(name)) {
          visitor(node, name, scope);
          if (scope.protectedAccess !== undefined && (name === "group" || name === "page")) {
            const callback = protectedDefinition(
              name === "group" ? node.arguments[1] : node.arguments.at(-1),
              context,
            );
            if (callback)
              walkRouteDefinition(
                context,
                callback,
                {
                  ...scope,
                  protectedAccess: inheritedProtectedAccess(
                    scope.protectedAccess,
                    protectedCallAccess(node, name, context),
                  ),
                },
                visitor,
                active,
              );
            return;
          }
          if (name === "group") {
            const callback = routeDefinitionCallback(node, "group", context);
            if (callback) walkRouteDefinition(context, callback, scope, visitor, active);
          } else if (name === "page" && !scope.page) {
            const callback = routeDefinitionCallback(node, "page", context);
            const pathname = node.arguments[0];
            const pathPrefix =
              pathname && ts.isStringLiteral(pathname) ? analyzedPagePrefix(pathname.text) : null;
            if (callback) {
              walkRouteDefinition(
                context,
                callback,
                { page: { pathPrefix, indexCount: 0 } },
                visitor,
                active,
              );
            }
          }
          return;
        }

        const called =
          scope.protectedAccess === undefined
            ? resolvedFunction(node.expression, context)
            : protectedDefinition(node.expression, context);
        if (
          called &&
          (scope.protectedAccess === undefined ||
            context.sourceFiles.includes(called.getSourceFile()))
        ) {
          walkRouteDefinition(context, called, scope, visitor, active);
          return;
        }
        if (scope.protectedAccess !== undefined) return;
      }
      ts.forEachChild(node, walkNode);
    };
    walkNode(body);
  }
  active.delete(definition);
}

function walkRouteDefinitions(
  context: WorkspaceAnalysisContext,
  visitor: RouteDefinitionCallVisitor,
): void {
  const entrypoints: ts.SignatureDeclaration[] = [];
  for (const sourceFile of context.sourceFiles) {
    const bindings = sourceBindings(sourceFile, context.checker);
    visit(sourceFile, (node) => {
      if (
        ts.isCallExpression(node) &&
        canonicalCallName(node.expression, bindings) === "createRouteRegistry"
      ) {
        const definition = resolvedFunction(node.arguments[0], context);
        if (definition) entrypoints.push(definition);
      }
    });
  }

  for (const definition of entrypoints) {
    walkRouteDefinition(context, definition, { page: null }, visitor);
  }
}

type ProtectedAccess = "present" | "absent" | "unknown";
type ProtectedProperty = ProtectedAccess | "unset";

function inheritedProtectedAccess(left: ProtectedAccess, right: ProtectedAccess): ProtectedAccess {
  return left === "present" || right === "present"
    ? "present"
    : left === "unknown" || right === "unknown"
      ? "unknown"
      : "absent";
}

function protectedAccessValue(
  expression: ts.Expression,
  kind: "auth" | "policies",
  context: WorkspaceAnalysisContext,
  depth = 0,
): ProtectedAccess {
  const value = unwrapStaticExpression(expression);
  if (
    value.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(value) &&
      value.text === "undefined" &&
      !context.checker.getSymbolAtLocation(value)?.declarations?.length) ||
    ts.isVoidExpression(value)
  )
    return "absent";
  if (kind === "policies") {
    if (!ts.isArrayLiteralExpression(value)) return "unknown";
    return value.elements.some((entry) => !ts.isSpreadElement(entry))
      ? "present"
      : value.elements.length
        ? "unknown"
        : "absent";
  }
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return "present";
  if (ts.isIdentifier(value)) {
    let symbol = context.checker.getSymbolAtLocation(value);
    if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
      symbol = context.checker.getAliasedSymbol(symbol);
    if (symbol?.valueDeclaration && ts.isFunctionDeclaration(symbol.valueDeclaration))
      return "present";
    const initializer = cancellationConstInitializer(value, context.checker);
    return initializer && depth < 8
      ? protectedAccessValue(initializer, kind, context, depth + 1)
      : "unknown";
  }
  return ts.isLiteralExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword
    ? "absent"
    : "unknown";
}

// Last-write classification is local to literal options. Opaque objects,
// getters and unknown spreads cannot establish either presence or absence.
function protectedOptionProperties(
  expression: ts.Expression | undefined,
  context: WorkspaceAnalysisContext,
): Record<"auth" | "policies", ProtectedProperty> {
  const result: Record<"auth" | "policies", ProtectedProperty> = {
    auth: "unset",
    policies: "unset",
  };
  if (!expression) return result;
  const options = unwrapStaticExpression(expression);
  if (!ts.isObjectLiteralExpression(options)) return { auth: "unknown", policies: "unknown" };
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = protectedOptionProperties(property.expression, context);
      for (const key of ["auth", "policies"] as const)
        if (spread[key] !== "unset") result[key] = spread[key];
      continue;
    }
    const key =
      property.name &&
      (ts.isComputedPropertyName(property.name)
        ? literalString(property.name.expression)
        : ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)
          ? property.name.text
          : null);
    if (key === null) {
      result.auth = "unknown";
      result.policies = "unknown";
      continue;
    }
    if (key !== "auth" && key !== "policies") continue;
    if (ts.isMethodDeclaration(property)) {
      result[key] = key === "auth" ? "present" : "unknown";
      continue;
    }
    const value =
      ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)
        ? propertyInitializer(property)
        : undefined;
    result[key] = value ? protectedAccessValue(value, key, context) : "unknown";
  }
  return result;
}

function protectedCallAccess(
  call: ts.CallExpression,
  name: string,
  context: WorkspaceAnalysisContext,
): ProtectedAccess {
  const options =
    name === "group"
      ? call.arguments[0]
      : name === "page"
        ? call.arguments.length >= 4
          ? call.arguments[2]
          : undefined
        : name === "route"
          ? call.arguments[2]
          : name === "index"
            ? call.arguments[1]
            : undefined;
  const properties = protectedOptionProperties(options, context);
  return inheritedProtectedAccess(
    properties.auth === "unset" ? "absent" : properties.auth,
    properties.policies === "unset" ? "absent" : properties.policies,
  );
}

function protectedRegistryCall(
  symbol: ts.Symbol | undefined,
  context: WorkspaceAnalysisContext,
): ts.CallExpression | undefined {
  if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = context.checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  if (
    declaration &&
    ts.isVariableDeclaration(declaration) &&
    (!ts.isVariableDeclarationList(declaration.parent) ||
      (declaration.parent.flags & ts.NodeFlags.Const) === 0)
  )
    return undefined;
  let expression =
    declaration && (ts.isVariableDeclaration(declaration) || ts.isExportAssignment(declaration))
      ? ts.isExportAssignment(declaration)
        ? declaration.expression
        : declaration.initializer
      : undefined;
  const seen = new Set<ts.Node>();
  for (let depth = 0; expression && depth < 8; depth++) {
    const value = unwrapStaticExpression(expression);
    if (seen.has(value)) return undefined;
    seen.add(value);
    if (ts.isCallExpression(value))
      return cancellationImportName(
        value.expression,
        context.checker,
        /^@askrjs\/askr\/router$/,
      ) === "createRouteRegistry"
        ? value
        : undefined;
    expression = cancellationConstInitializer(value, context.checker);
  }
  return undefined;
}

function protectedDefinition(
  expression: ts.Expression | undefined,
  context: WorkspaceAnalysisContext,
): ts.SignatureDeclaration | undefined {
  const seen = new Set<ts.Node>();
  for (let depth = 0; expression && depth < 8; depth++) {
    const value = unwrapStaticExpression(expression);
    if (seen.has(value)) return undefined;
    seen.add(value);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
      return (ts.isFunctionExpression(value) && value.asteriskToken) ||
        value.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
        ? undefined
        : value;
    }
    if (!ts.isIdentifier(value)) return undefined;
    let symbol = context.checker.getSymbolAtLocation(value);
    if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
      symbol = context.checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (declaration && ts.isFunctionDeclaration(declaration)) {
      return declaration.asteriskToken ||
        declaration.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
        ? undefined
        : declaration;
    }
    expression =
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      (declaration.parent.flags & ts.NodeFlags.Const) !== 0
        ? declaration.initializer
        : undefined;
  }
  return undefined;
}

type ProtectedRegistryDefinition = {
  readonly identity: { readonly file: string; readonly export: string };
  readonly definition: ts.SignatureDeclaration;
};
const PROTECTED_REGISTRY_DEFINITIONS = new WeakMap<
  WorkspaceAnalysisContext,
  readonly ProtectedRegistryDefinition[]
>();

function protectedRegistryDefinitions(
  context: WorkspaceAnalysisContext,
): readonly ProtectedRegistryDefinition[] {
  const cached = PROTECTED_REGISTRY_DEFINITIONS.get(context);
  if (cached) return cached;
  const definitions: ProtectedRegistryDefinition[] = [];
  for (const identity of context.configuration.protectedRegistries) {
    const invalid = () =>
      new Error(
        `Invalid askr.analyze.protectedRegistries: ${identity.file}#${identity.export} must resolve to an analyzed canonical createRouteRegistry() with a synchronous local definition.`,
      );
    const file = context.sourceFiles.find(
      (source) => path.resolve(source.fileName) === path.resolve(context.root, identity.file),
    );
    if (!file) throw invalid();
    const module = context.checker.getSymbolAtLocation(file);
    const exported =
      module &&
      context.checker.getExportsOfModule(module).find((symbol) => symbol.name === identity.export);
    const call = protectedRegistryCall(exported, context);
    if (!call || !context.sourceFiles.includes(call.getSourceFile())) throw invalid();
    const definition = protectedDefinition(call.arguments[0], context);
    if (!definition || !context.sourceFiles.includes(definition.getSourceFile())) throw invalid();
    definitions.push({ identity, definition });
  }
  PROTECTED_REGISTRY_DEFINITIONS.set(context, definitions);
  return definitions;
}

export function validateProtectedRegistries(context: WorkspaceAnalysisContext): void {
  protectedRegistryDefinitions(context);
}

const routeAccessPolicyRule: AnalyzeRule = {
  id: "askr/route-access-policy",
  category: "correctness",
  severity: "warning",
  description: "Explicit protected registries require a native access policy on each leaf.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const { identity, definition } of protectedRegistryDefinitions(context)) {
      const reported = new Set<ts.CallExpression>();
      walkRouteDefinition(
        context,
        definition,
        { page: null, protectedAccess: "absent" },
        (leaf, name, scope) => {
          if (name !== "route" && name !== "index" && name !== "fallback") return;
          const access = inheritedProtectedAccess(
            scope.protectedAccess ?? "absent",
            protectedCallAccess(leaf, name, context),
          );
          if (access !== "absent" || reported.has(leaf)) return;
          reported.add(leaf);
          diagnostics.push(
            diagnostic(
              context,
              leaf,
              this,
              `Protected registry ${identity.file}#${identity.export} has a ${name}() leaf without an explicit native access policy.`,
              "Add auth or a non-empty policies array on this leaf or an enclosing group/page, or remove this registry from protectedRegistries if it is public.",
            ),
          );
        },
      );
    }
    return diagnostics;
  },
};

const asyncComponentRule: AnalyzeRule = {
  id: "askr/no-async-component",
  category: "correctness",
  severity: "error",
  description: "Askr components render synchronously.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    const usedAsJsx = new Set<ts.Symbol>();
    for (const sourceFile of context.sourceFiles) {
      for (const node of sourceFacts(sourceFile, context.checker).nodes) {
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) continue;
        let symbol = context.checker.getSymbolAtLocation(node.tagName);
        if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
          symbol = context.checker.getAliasedSymbol(symbol);
        if (symbol) usedAsJsx.add(symbol);
      }
    }
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        let name: ts.Identifier | undefined;
        let asyncToken = false;
        if (ts.isFunctionDeclaration(node)) {
          name = node.name;
          asyncToken =
            node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ??
            false;
        } else if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer &&
          (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
        ) {
          name = node.name;
          asyncToken =
            node.initializer.modifiers?.some(
              (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
            ) ?? false;
        }
        if (!name || !asyncToken) return;
        const symbol = context.checker.getSymbolAtLocation(name);
        if (!symbol || !usedAsJsx.has(symbol)) return;
        diagnostics.push(
          diagnostic(
            context,
            name,
            this,
            `Component '${name.text}' is async, but Askr components must return synchronously.`,
            "Load data with resource(), route data, or server prefetching.",
          ),
        );
      });
      visit(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        const name = canonicalCallName(node.expression, bindings);
        const componentIndex =
          name === "route" || name === "page"
            ? 1
            : name === "index" || name === "fallback"
              ? 0
              : -1;
        if (componentIndex < 0) return;
        const component = resolvedFunction(node.arguments[componentIndex], context);
        if (!component || !isAsyncFunction(component)) return;
        diagnostics.push(
          diagnostic(
            context,
            node.arguments[componentIndex],
            this,
            `Route component passed to ${name}() is async.`,
            "Keep the component synchronous and use route data, lazy(), or resource() for async work.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

function routeRegistrationAncestor(
  node: ts.Node,
  definitions: ReadonlySet<ts.SignatureDeclaration>,
): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionLike(current)) return definitions.has(current);
  }
  return false;
}

const routeRegistryRule: AnalyzeRule = {
  id: "askr/route-registry",
  category: "correctness",
  severity: "error",
  description: "Route DSL calls must be synchronous and owned by a route registry.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    const routeCalls = new Set(["route", "page", "index", "group", "fallback"]);
    const definitions = new Set<ts.SignatureDeclaration>();
    const callsByFunction = new Map<ts.SignatureDeclaration, ts.CallExpression[]>();
    const argumentUses = new Map<
      ts.SignatureDeclaration,
      { call: ts.CallExpression; index: number }[]
    >();
    const registryCalls: ts.CallExpression[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        const name = canonicalCallName(node.expression, bindings);
        if (name === "createRouteRegistry") registryCalls.push(node);
        // Framework calls cannot be workspace factories. Their registry/group
        // definitions are handled below; index only workspace callback flow.
        if (name) return;
        const called = resolvedFunction(node.expression, context);
        if (called) {
          const calls = callsByFunction.get(called) ?? [];
          calls.push(node);
          callsByFunction.set(called, calls);
        }
        node.arguments.forEach((argument, index) => {
          const callback = resolvedFunction(argument, context);
          if (!callback) return;
          const uses = argumentUses.get(callback) ?? [];
          uses.push({ call: node, index });
          argumentUses.set(callback, uses);
        });
      });
    }

    // Resolve only workspace function arguments, with a cycle/depth bound.
    // Parameter invocation remains distinct from an uninvoked nested callback.
    const resolveDefinitions = (
      expression: ts.Expression | undefined,
      active = new Set<ts.ParameterDeclaration>(),
    ): ts.SignatureDeclaration[] => {
      const direct = resolvedFunction(expression, context);
      if (direct) return [direct];
      if (!expression || !ts.isIdentifier(expression)) return [];
      const declaration = context.checker.getSymbolAtLocation(expression)?.valueDeclaration;
      if (
        !declaration ||
        !ts.isParameter(declaration) ||
        active.has(declaration) ||
        active.size >= 16
      )
        return [];
      const owner = declaration.parent;
      if (!ts.isFunctionLike(owner)) return [];
      const index = owner.parameters.indexOf(declaration);
      const next = new Set(active).add(declaration);
      return (callsByFunction.get(owner) ?? []).flatMap((call) =>
        resolveDefinitions(call.arguments[index], next),
      );
    };
    for (const call of registryCalls)
      for (const definition of resolveDefinitions(call.arguments[0])) definitions.add(definition);

    for (const definition of definitions) {
      const body =
        ts.isArrowFunction(definition) ||
        ts.isFunctionExpression(definition) ||
        ts.isFunctionDeclaration(definition)
          ? definition.body
          : undefined;
      if (!body) continue;
      const bindings = sourceBindings(definition.getSourceFile(), context.checker);
      const walk = (node: ts.Node): void => {
        if (node !== body && ts.isFunctionLike(node)) return;
        if (ts.isCallExpression(node)) {
          for (const called of resolveDefinitions(node.expression))
            if (!isAsyncFunction(called)) definitions.add(called);
          const name = canonicalCallName(node.expression, bindings);
          const callback =
            name === "group"
              ? node.arguments[1]
              : name === "page"
                ? node.arguments.at(-1)
                : undefined;
          for (const called of resolveDefinitions(callback))
            if (!isAsyncFunction(called)) definitions.add(called);
        }
        ts.forEachChild(node, walk);
      };
      walk(body);
    }

    const unresolvedArgumentFlow = (
      call: ts.CallExpression,
      index: number,
      active = new Set<ts.ParameterDeclaration>(),
    ): boolean => {
      const known = canonicalCallName(
        call.expression,
        sourceBindings(call.getSourceFile(), context.checker),
      );
      const callerName = ts.isPropertyAccessExpression(call.expression)
        ? call.expression.name.text
        : ts.isIdentifier(call.expression)
          ? call.expression.text
          : "";
      const local = resolvedFunction(call.expression, context);
      const body =
        local &&
        (ts.isArrowFunction(local) ||
          ts.isFunctionExpression(local) ||
          ts.isFunctionDeclaration(local))
          ? local.body
          : undefined;
      if (
        known ||
        (!body &&
          [
            "setTimeout",
            "setInterval",
            "queueMicrotask",
            "requestAnimationFrame",
            "addEventListener",
            "then",
            "catch",
            "finally",
            "on",
            "once",
          ].includes(callerName))
      )
        return false;
      const parameter = local?.parameters[index];
      if (
        !body ||
        !parameter ||
        !ts.isIdentifier(parameter.name) ||
        active.has(parameter) ||
        active.size >= 16
      )
        return true;
      const symbol = context.checker.getSymbolAtLocation(parameter.name);
      const next = new Set(active).add(parameter);
      let observed = false;
      let unresolved = false;
      const walk = (node: ts.Node): void => {
        if (unresolved) return;
        if (ts.isIdentifier(node) && context.checker.getSymbolAtLocation(node) === symbol) {
          const parent = node.parent;
          if (ts.isCallExpression(parent)) {
            observed = true;
            if (parent.expression !== node) {
              const argumentIndex = parent.arguments.indexOf(node);
              unresolved = argumentIndex < 0 || unresolvedArgumentFlow(parent, argumentIndex, next);
            }
          } else unresolved = true;
        }
        ts.forEachChild(node, walk);
      };
      walk(body);
      return unresolved || !observed;
    };
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        const name = canonicalCallName(node.expression, bindings);
        if (name === "createRouteRegistry") {
          const definition = node.arguments[0];
          const resolved = resolveDefinitions(definition);
          if (
            !definition ||
            (resolved.length === 0 && staticallyNonFunction(definition, context.checker))
          ) {
            diagnostics.push(
              diagnostic(
                context,
                node.expression,
                this,
                "createRouteRegistry() requires a synchronous definition callback.",
                "Pass () => { ...route declarations... }.",
              ),
            );
          } else if (resolved.some(isAsyncFunction)) {
            diagnostics.push(
              diagnostic(
                context,
                definition ?? node.expression,
                this,
                "createRouteRegistry() cannot use an async definition callback.",
                "Keep route declaration synchronous and use lazy(), loaders, or resources for async work.",
              ),
            );
          }
          return;
        }
        if (!name || !routeCalls.has(name) || routeRegistrationAncestor(node, definitions)) return;
        // Unresolved factory flow is uncertainty, including named callbacks and
        // local wrappers. Known delayed/render calls still establish violations.
        let callback: ts.Node | undefined = node.parent;
        while (callback && !ts.isFunctionLike(callback)) callback = callback.parent;
        if (
          callback &&
          ts.isFunctionLike(callback) &&
          (argumentUses.get(callback) ?? []).some((use) =>
            unresolvedArgumentFlow(use.call, use.index),
          )
        )
          return;
        diagnostics.push(
          diagnostic(
            context,
            node.expression,
            this,
            `${name}() is declared outside createRouteRegistry().`,
            "Move route DSL calls into the synchronous createRouteRegistry(() => { ... }) callback.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

type RouteScopeProof = "root" | "page" | "unknown";

// Route modules declare many calls in one function; prove each function once.
const ROUTE_SCOPE_CACHE = new WeakMap<ts.TypeChecker, WeakMap<ts.Node, RouteScopeProof>>();

function routeScopeProof(
  call: ts.CallExpression,
  context: WorkspaceAnalysisContext,
): RouteScopeProof {
  const owner = containingFunction(call);
  if (!owner) return "root";
  const cache = ROUTE_SCOPE_CACHE.get(context.checker) ?? new WeakMap();
  ROUTE_SCOPE_CACHE.set(context.checker, cache);
  const proof = cache.get(owner) ?? proveRouteScope(call, context, new Set());
  cache.set(owner, proof);
  return proof;
}

// The route walk only shows where a call can run. Rewriting a path also needs
// proof that it cannot run anywhere else, so follow every use of each enclosing
// function back to the registry, group() or page() callback that receives it.
const IDENTIFIER_CACHE = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();

function identifiersNamed(
  sourceFile: ts.SourceFile,
  text: string,
  checker: ts.TypeChecker,
): readonly ts.Identifier[] {
  let index = IDENTIFIER_CACHE.get(sourceFile);
  if (!index) {
    index = new Map();
    for (const node of sourceFacts(sourceFile, checker).nodes) {
      if (!ts.isIdentifier(node)) continue;
      const uses = index.get(node.text);
      if (uses) uses.push(node);
      else index.set(node.text, [node]);
    }
    IDENTIFIER_CACHE.set(sourceFile, index);
  }
  return index.get(text) ?? [];
}

function proveRouteScope(
  node: ts.Node,
  context: WorkspaceAnalysisContext,
  seen: Set<ts.Node>,
): RouteScopeProof {
  const owner = containingFunction(node);
  if (!owner) return "root";
  if (seen.has(owner)) return "unknown";
  const next = new Set(seen).add(owner);
  let name: ts.Identifier | undefined;
  let declaration: ts.Node = owner;
  if (ts.isFunctionDeclaration(owner)) name = owner.name;
  else if (ts.isArrowFunction(owner) || ts.isFunctionExpression(owner)) {
    if (!ts.isVariableDeclaration(owner.parent)) return routeCallbackProof(owner, context, next);
    declaration = owner.parent;
    if (ts.isIdentifier(owner.parent.name) && owner.parent.parent.flags & ts.NodeFlags.Const) {
      name = owner.parent.name;
    }
  }
  if (!name || ts.getCombinedModifierFlags(declaration as ts.Declaration) & ts.ModifierFlags.Export)
    return "unknown";
  const symbol = context.checker.getSymbolAtLocation(name);
  const proofs = new Set<RouteScopeProof>();
  for (const use of identifiersNamed(owner.getSourceFile(), name.text, context.checker)) {
    if (use === name) continue;
    const used = ts.isShorthandPropertyAssignment(use.parent)
      ? context.checker.getShorthandAssignmentValueSymbol(use.parent)
      : ts.isExportSpecifier(use.parent)
        ? context.checker.getExportSpecifierLocalTargetSymbol(use.parent)
        : context.checker.getSymbolAtLocation(use);
    if (used !== symbol) continue;
    proofs.add(
      ts.isCallExpression(use.parent) && use.parent.expression === use
        ? proveRouteScope(use.parent, context, next)
        : routeCallbackProof(use, context, next),
    );
  }
  return proofs.size === 1 ? [...proofs][0] : "unknown";
}

function routeCallbackProof(
  callback: ts.Expression,
  context: WorkspaceAnalysisContext,
  seen: Set<ts.Node>,
): RouteScopeProof {
  const call = callback.parent;
  if (!ts.isCallExpression(call)) return "unknown";
  const bindings = sourceBindings(call.getSourceFile(), context.checker);
  const name = canonicalCallName(call.expression, bindings);
  const index = call.arguments.indexOf(callback);
  if (name === "createRouteRegistry" && index === 0) return "root";
  if (name === "group" && index === 1) return proveRouteScope(call, context, seen);
  if (name === "page" && index >= 1 && index === call.arguments.length - 1) return "page";
  return "unknown";
}

// ":name" is only certainly a parameter when it is a whole segment.
function normalizeRouteLiteral(pathname: string): string {
  return pathname.replace(/\/{2,}/g, "/").replace(/(^|\/):([A-Za-z_$][\w$-]*)(?=\/|$)/g, "$1{$2}");
}

function lineEnding(source: string): string {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

/**
 * Says what to write for `:name?` and `:name.ext`. Neither has a rewrite that
 * matches the same URLs with the same parameters, so there is no fix.
 */
function partialParameterRemediation(pathname: string): string | undefined {
  const segments = pathname.split("/");
  const colons = segments.flatMap((segment, index) => (segment.includes(":") ? [index] : []));
  const odd = colons.flatMap((index) => {
    const match = /^:([A-Za-z_$][\w$-]*)(\?|\.[\w.-]+)$/.exec(segments[index]);
    return match ? [{ index, name: match[1], suffix: match[2] }] : [];
  });
  if (odd.length !== 1) return undefined;
  const [{ index, name, suffix }] = odd;
  const write = (...replacement: string[]): string | undefined => {
    const written = [...segments];
    written.splice(index, 1, ...replacement);
    const result =
      normalizeRouteLiteral(written.join("/")) || (pathname.startsWith("/") ? "/" : "");
    return result && !result.includes(":") && !routeSegmentProblem(result) ? result : undefined;
  };
  const present = write(`{${name}}`);
  if (!present) return undefined;
  if (suffix !== "?") {
    return `A parameter fills a whole segment. Use '${present}'; {${name}} then includes '${suffix}'.`;
  }
  const absent = write();
  return absent
    ? `There are no optional parameters. Declare two routes, '${absent}' and '${present}'.`
    : undefined;
}

function routeSegmentProblem(pathname: string): readonly [string, string] | null {
  const segments = pathname.split("/").filter(Boolean);
  const seenParameters = new Set<string>();
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === "*") continue;
    const hasOpenBrace = segment.includes("{");
    const hasCloseBrace = segment.includes("}");
    if (!hasOpenBrace && !hasCloseBrace) continue;
    if (!(segment.startsWith("{") && segment.endsWith("}"))) {
      return [
        "Route parameter segments must use complete {name} interpolation.",
        "Make the entire path segment a {name} or {*name} interpolation.",
      ];
    }

    const rawParameter = segment.slice(1, -1).trim();
    const splat = rawParameter.startsWith("*");
    const parameter = (splat ? rawParameter.slice(1) : rawParameter).trim();
    if (!parameter) {
      return [
        splat
          ? "Route splat parameter name cannot be empty."
          : "Route parameter name cannot be empty.",
        "Give every route parameter a non-empty name.",
      ];
    }
    if (splat && parameter === "*") {
      return [
        'Route named splat parameter name cannot be "*".',
        "Use a descriptive named splat such as {*path}.",
      ];
    }
    if (splat && index !== segments.length - 1) {
      return [
        "Route named splat parameters must be the final segment.",
        "Move the named splat to the end of the route path.",
      ];
    }
    if (seenParameters.has(parameter)) {
      return [
        `Route path cannot reuse duplicate parameter name "${parameter}".`,
        "Use a unique name for each route parameter.",
      ];
    }
    seenParameters.add(parameter);
  }
  return null;
}

const routePathRule: AnalyzeRule = {
  id: "askr/route-path-syntax",
  category: "correctness",
  severity: "error",
  description: "Static route paths must satisfy the runtime authoring contract.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    const visits = new Map<
      ts.StringLiteral,
      {
        readonly call: ts.CallExpression;
        readonly name: "page" | "route";
        page: RoutePageAnalysisScope | null;
        atRoot: boolean;
      }
    >();
    const record = (
      call: ts.CallExpression,
      name: string,
      scope?: RouteDefinitionAnalysisScope,
    ): void => {
      if (name !== "route" && name !== "page") return;
      const literal = call.arguments[0];
      if (!literal || !ts.isStringLiteral(literal)) return;
      const visit = visits.get(literal) ?? { call, name, page: null, atRoot: false };
      if (scope?.page) visit.page ??= scope.page;
      else if (scope) visit.atRoot = true;
      visits.set(literal, visit);
    };
    walkRouteDefinitions(context, record);
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        record(node, name);
      }
    }

    for (const [literal, { call, name, page, atRoot }] of visits) {
      if (name === "page" && literal.text.length === 0) {
        diagnostics.push(
          diagnostic(
            context,
            literal,
            this,
            "page() requires a non-empty path.",
            "Pass a non-empty path to page().",
          ),
        );
        continue;
      }

      const proof = routeScopeProof(call, context);
      const inPage = page !== null || proof === "page";
      const atRootScope = atRoot || proof === "root";
      // The nested-page and absolute-child diagnostics belong to route-scope-structure.
      if (inPage && name === "page") continue;
      const absolute = literal.text.startsWith("/");
      if (inPage && absolute && !atRootScope) continue;

      const sourceFile = literal.getSourceFile();
      const fixTo = (replacement: string): AnalyzeDiagnostic["fix"] => ({
        description: "Rewrite the route path to the Askr path syntax",
        filePath: sourceFile.fileName,
        expectedContent: sourceFile.text,
        start: literal.getStart(sourceFile),
        end: literal.getEnd(),
        replacement: JSON.stringify(replacement),
      });

      if (name === "route" && !absolute && atRootScope) {
        const replacement = normalizeRouteLiteral(`/${literal.text}`);
        diagnostics.push(
          diagnostic(
            context,
            literal,
            this,
            `Route path '${literal.text}' must begin with "/" outside a page scope.`,
            `Use '/${literal.text}'.`,
            proof === "root" && !inPage && !routeSegmentProblem(replacement)
              ? fixTo(replacement)
              : undefined,
          ),
        );
        continue;
      }

      // A relative path of unknown parent is checked as a child, which it may be.
      const pathname = absolute
        ? literal.text
        : joinAnalyzedRoutePath(page?.pathPrefix ?? "/", literal.text);
      const slashes = /\/{2,}/.test(pathname);
      const colons = /:([^/{}]+)/.test(pathname);
      if (slashes || colons) {
        const replacement = normalizeRouteLiteral(literal.text);
        const safe = !/\/{2,}|:([^/{}]+)/.test(replacement) && !routeSegmentProblem(replacement);
        const remediation = safe
          ? `Use '${replacement}'.`
          : (partialParameterRemediation(literal.text) ??
            "Write every parameter as a whole {name} segment and separate segments with one slash.");
        diagnostics.push(
          diagnostic(
            context,
            literal,
            this,
            slashes
              ? `Route path '${literal.text}' contains consecutive slashes.`
              : `Route path '${literal.text}' uses colon parameters instead of {name} segments.`,
            remediation,
            safe ? fixTo(replacement) : undefined,
          ),
        );
        continue;
      }

      const problem = routeSegmentProblem(pathname);
      if (problem) {
        diagnostics.push(diagnostic(context, literal, this, problem[0], problem[1]));
      }
    }
    return diagnostics;
  },
};

function propertyInitializer(
  property: ts.PropertyAssignment | ts.ShorthandPropertyAssignment | undefined,
): ts.Expression | undefined {
  if (!property) return undefined;
  return ts.isPropertyAssignment(property) ? property.initializer : property.name;
}

// Cancellation provenance is deliberately local. Import symbols establish the
// owner; bounded const aliases preserve it without guessing at service calls.
function cancellationConstInitializer(
  expression: ts.Expression,
  checker: ts.TypeChecker,
): ts.Expression | undefined {
  if (!ts.isIdentifier(expression)) return undefined;
  const symbol = ts.isShorthandPropertyAssignment(expression.parent)
    ? checker.getShorthandAssignmentValueSymbol(expression.parent)
    : checker.getSymbolAtLocation(expression);
  const declaration = symbol?.valueDeclaration;
  return declaration &&
    ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0
    ? declaration.initializer
    : undefined;
}

function resolveLocalCallback(
  expression: ts.Expression | undefined,
  checker: ts.TypeChecker,
): ResourceLoader | undefined {
  const seen = new Set<ts.Node>();
  for (let depth = 0; expression; depth++) {
    const candidate = unwrapStaticExpression(expression);
    if (seen.has(candidate)) return undefined;
    seen.add(candidate);
    if (ts.isArrowFunction(candidate) || ts.isFunctionExpression(candidate)) return candidate;
    if (ts.isIdentifier(candidate)) {
      const symbol = ts.isShorthandPropertyAssignment(candidate.parent)
        ? checker.getShorthandAssignmentValueSymbol(candidate.parent)
        : checker.getSymbolAtLocation(candidate);
      const declaration = symbol?.valueDeclaration;
      if (declaration && ts.isFunctionDeclaration(declaration)) return declaration;
    }
    if (depth >= 8) return undefined;
    expression = cancellationConstInitializer(candidate, checker);
  }
  return undefined;
}

// Undefined means absent. Null means a later spread or computed key can decide the value.
function authoredOption(
  options: ts.ObjectLiteralExpression,
  key: string,
): ts.ObjectLiteralElementLike | null | undefined {
  let found: ts.ObjectLiteralElementLike | null | undefined;
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = unwrapStaticExpression(property.expression);
      const nested = ts.isObjectLiteralExpression(spread) ? authoredOption(spread, key) : null;
      if (nested !== undefined) found = nested;
      continue;
    }
    const name = property.name;
    const text = ts.isComputedPropertyName(name)
      ? literalString(name.expression)
      : ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)
        ? name.text
        : null;
    if (text === null) found = null;
    else if (text === key) found = property;
  }
  return found;
}

function authoredValue(property: ts.ObjectLiteralElementLike | null | undefined) {
  return property &&
    (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
    ? propertyInitializer(property)
    : undefined;
}

function authoredCallback(
  property: ts.ObjectLiteralElementLike | null | undefined,
  checker: ts.TypeChecker,
): ResourceLoader | undefined {
  if (property && ts.isMethodDeclaration(property)) return property;
  return resolveLocalCallback(authoredValue(property), checker);
}

function cancellationImportName(
  expression: ts.Expression,
  checker: ts.TypeChecker,
  module: RegExp,
  seen = new Set<ts.Node>(),
  depth = 0,
): string | null {
  const candidate = unwrapStaticExpression(expression);
  if (seen.has(candidate)) return null;
  seen.add(candidate);
  const binding = ts.isIdentifier(candidate)
    ? candidate
    : ts.isPropertyAccessExpression(candidate) && ts.isIdentifier(candidate.expression)
      ? candidate.expression
      : null;
  if (!binding) return null;
  const declaration = checker
    .getSymbolAtLocation(binding)
    ?.declarations?.find((node) => ts.isImportSpecifier(node) || ts.isNamespaceImport(node));
  if (declaration) {
    let owner: ts.Node = declaration;
    while (owner.parent && !ts.isImportDeclaration(owner)) owner = owner.parent;
    if (
      ts.isImportDeclaration(owner) &&
      ts.isStringLiteral(owner.moduleSpecifier) &&
      module.test(owner.moduleSpecifier.text)
    ) {
      if (ts.isImportSpecifier(declaration) && ts.isIdentifier(candidate)) {
        return declaration.propertyName?.text ?? declaration.name.text;
      }
      if (ts.isNamespaceImport(declaration) && ts.isPropertyAccessExpression(candidate)) {
        return candidate.name.text;
      }
    }
    return null;
  }
  const initializer = cancellationConstInitializer(candidate, checker);
  return initializer && depth < 8
    ? cancellationImportName(initializer, checker, module, seen, depth + 1)
    : null;
}

function cancellationClientKind(
  expression: ts.Expression,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
  depth = 0,
): "client" | "fetch" | null {
  const candidate = unwrapStaticExpression(expression);
  if (seen.has(candidate)) return null;
  seen.add(candidate);
  if (ts.isCallExpression(candidate)) {
    const name = cancellationImportName(candidate.expression, checker, /^@askrjs\/fetch$/);
    return name === "createClient" ? "client" : name === "createFetch" ? "fetch" : null;
  }
  const initializer = cancellationConstInitializer(candidate, checker);
  if (!initializer) return null;
  const ownsFactory = ts.isCallExpression(unwrapStaticExpression(initializer));
  return ownsFactory || depth < 8
    ? cancellationClientKind(initializer, checker, seen, depth + (ownsFactory ? 0 : 1))
    : null;
}

function isGlobalIdentifier(
  node: ts.Node,
  name: string,
  checker: ts.TypeChecker,
): node is ts.Identifier {
  if (!ts.isIdentifier(node) || node.text !== name) return false;
  const symbol = checker.getSymbolAtLocation(node);
  return (
    !symbol ||
    Boolean(
      symbol.declarations?.every((declaration) =>
        /(?:^|[/\\])lib\.(?:dom|es\w*)\.d\.ts$/.test(declaration.getSourceFile().fileName),
      ),
    )
  );
}

function cancellationRequestInput(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
): {
  readonly name: string;
  readonly input: ts.Expression | undefined;
  readonly fetchTarget?: ts.Expression;
} | null {
  const target = unwrapStaticExpression(call.expression);
  if (cancellationClientKind(target, checker) === "fetch") {
    return { name: `${target.getText()}()`, input: call.arguments[0] };
  }
  if (
    ts.isPropertyAccessExpression(target) &&
    cancellationClientKind(target.expression, checker) === "client"
  ) {
    return { name: `${target.getText()}()`, input: call.arguments[0] };
  }
  if (isGlobalIdentifier(target, "fetch", checker)) {
    return { name: "fetch()", input: call.arguments[1], fetchTarget: call.arguments[0] };
  }
  return null;
}

type CancellationForwarding = "forwarded" | "missing" | "unknown";

function cancellationSignalProperty(name: ts.PropertyName | ts.BindingName): boolean {
  return (
    (ts.isComputedPropertyName(name)
      ? literalString(name.expression)
      : ts.isIdentifier(name) || ts.isStringLiteralLike(name)
        ? name.text
        : null) === "signal"
  );
}

const INPUT_CHANGE_VERDICTS = new WeakMap<ts.Symbol, boolean>();

// A const binding does not freeze its object. Only follow an input initializer
// while all observed uses are canonical request inputs or bounded const aliases.
function cancellationInputMayChange(identifier: ts.Identifier, checker: ts.TypeChecker): boolean {
  const symbol = checker.getSymbolAtLocation(identifier);
  if (!symbol) return true;
  let verdict = INPUT_CHANGE_VERDICTS.get(symbol);
  if (verdict === undefined) {
    verdict = scanCancellationInput(identifier, checker);
    INPUT_CHANGE_VERDICTS.set(symbol, verdict);
  }
  return verdict;
}

function scanCancellationInput(
  identifier: ts.Identifier,
  checker: ts.TypeChecker,
  seen = new Set<ts.Symbol>(),
  depth = 0,
): boolean {
  const symbol = checker.getSymbolAtLocation(identifier);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || !declaration || !ts.isVariableDeclaration(declaration) || seen.has(symbol))
    return true;
  if ((ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export) !== 0) return true;
  seen.add(symbol);
  // Every reference to a local binding, and any export of it, spells its name.
  for (const node of identifiersNamed(identifier.getSourceFile(), identifier.text, checker)) {
    if (node === declaration.name) continue;
    if (
      ts.isExportSpecifier(node.parent) &&
      checker.getExportSpecifierLocalTargetSymbol(node.parent) === symbol
    )
      return true;
    const owner = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    if (owner !== symbol) continue;
    const parent = node.parent;
    if (ts.isCallExpression(parent) && cancellationRequestInput(parent, checker)?.input === node)
      continue;
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === node &&
      ts.isIdentifier(parent.name) &&
      ts.isVariableDeclarationList(parent.parent) &&
      (parent.parent.flags & ts.NodeFlags.Const) !== 0 &&
      depth < 8 &&
      !scanCancellationInput(parent.name, checker, new Set(seen), depth + 1)
    )
      continue;
    return true;
  }
  return false;
}

function isOperationContext(
  expression: ts.Expression,
  parameter: ts.ParameterDeclaration,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
  depth = 0,
): CancellationForwarding {
  const candidate = unwrapStaticExpression(expression);
  if (!ts.isIdentifier(candidate) || seen.has(candidate)) return "unknown";
  seen.add(candidate);
  if (
    ts.isIdentifier(parameter.name) &&
    checker.getSymbolAtLocation(candidate) === checker.getSymbolAtLocation(parameter.name)
  )
    return "forwarded";
  const initializer = cancellationConstInitializer(candidate, checker);
  if (!initializer) {
    const declaration = checker.getSymbolAtLocation(candidate)?.valueDeclaration;
    if (declaration && ts.isBindingElement(declaration) && declaration.dotDotDotToken)
      return "unknown";
    return declaration &&
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      (declaration.parent.flags & ts.NodeFlags.Const) === 0
      ? "unknown"
      : "missing";
  }
  return depth < 8
    ? isOperationContext(initializer, parameter, checker, seen, depth + 1)
    : "unknown";
}

function isOperationSignal(
  expression: ts.Expression,
  parameter: ts.ParameterDeclaration | undefined,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
  depth = 0,
): CancellationForwarding {
  if (!parameter) return "missing";
  const candidate = unwrapStaticExpression(expression);
  if (
    candidate.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(candidate) &&
      candidate.text === "undefined" &&
      !checker.getSymbolAtLocation(candidate)?.declarations?.length)
  )
    return "missing";
  if (seen.has(candidate)) return "unknown";
  seen.add(candidate);
  if (ts.isPropertyAccessExpression(candidate) && candidate.name.text === "signal") {
    return isOperationContext(candidate.expression, parameter, checker, seen, depth);
  }
  if (
    ts.isElementAccessExpression(candidate) &&
    candidate.argumentExpression &&
    literalString(candidate.argumentExpression) === "signal"
  ) {
    return isOperationContext(candidate.expression, parameter, checker, seen, depth);
  }
  if (!ts.isIdentifier(candidate))
    return isNullishLiteral(candidate) ||
      ts.isStringLiteralLike(candidate) ||
      ts.isNumericLiteral(candidate) ||
      candidate.kind === ts.SyntaxKind.TrueKeyword ||
      candidate.kind === ts.SyntaxKind.FalseKeyword
      ? "missing"
      : "unknown";
  const symbol = ts.isShorthandPropertyAssignment(candidate.parent)
    ? checker.getShorthandAssignmentValueSymbol(candidate.parent)
    : checker.getSymbolAtLocation(candidate);
  if (!symbol) return "unknown";
  const declaration = symbol.valueDeclaration;
  if (
    declaration &&
    ts.isBindingElement(declaration) &&
    !declaration.dotDotDotToken &&
    ts.isObjectBindingPattern(declaration.parent)
  ) {
    const owner = declaration.parent.parent;
    const signalProperty = cancellationSignalProperty(declaration.propertyName ?? declaration.name);
    if (
      signalProperty &&
      ts.isVariableDeclaration(owner) &&
      owner.initializer &&
      ts.isVariableDeclarationList(owner.parent) &&
      (owner.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      return depth < 8
        ? isOperationContext(owner.initializer, parameter, checker, seen, depth + 1)
        : "unknown";
    }
  }
  if (ts.isObjectBindingPattern(parameter.name)) {
    for (const element of parameter.name.elements) {
      if (
        !element.dotDotDotToken &&
        ts.isIdentifier(element.name) &&
        cancellationSignalProperty(element.propertyName ?? element.name) &&
        checker.getSymbolAtLocation(element.name) === symbol
      )
        return "forwarded";
    }
  }
  const initializer = cancellationConstInitializer(candidate, checker);
  if (!initializer)
    return declaration &&
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent) &&
      ts.isParameter(declaration.parent.parent)
      ? "missing"
      : "unknown";
  return depth < 8
    ? isOperationSignal(initializer, parameter, checker, seen, depth + 1)
    : "unknown";
}

function cancellationForwarding(
  input: ts.Expression | undefined,
  parameter: ts.ParameterDeclaration | undefined,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
  depth = 0,
): CancellationForwarding {
  if (!input) return "missing";
  const candidate = unwrapStaticExpression(input);
  if (seen.has(candidate)) return "unknown";
  seen.add(candidate);
  const initializer = cancellationConstInitializer(candidate, checker);
  if (initializer)
    if (ts.isIdentifier(candidate) && cancellationInputMayChange(candidate, checker))
      return "unknown";
  if (initializer)
    return depth < 8
      ? cancellationForwarding(initializer, parameter, checker, seen, depth + 1)
      : "unknown";
  if (
    candidate.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(candidate) &&
      candidate.text === "undefined" &&
      !checker.getSymbolAtLocation(candidate)?.declarations?.length)
  )
    return "missing";
  if (!ts.isObjectLiteralExpression(candidate)) return "unknown";
  let result: CancellationForwarding = "missing";
  for (const property of candidate.properties) {
    if (ts.isSpreadAssignment(property)) {
      result = "unknown";
      continue;
    }
    const name = property.name;
    if (!name) continue;
    const text = ts.isComputedPropertyName(name)
      ? literalString(name.expression)
      : ts.isIdentifier(name) || ts.isStringLiteralLike(name)
        ? name.text
        : null;
    if (text === null) {
      result = "unknown";
      continue;
    }
    if (text !== "signal") continue;
    if (ts.isGetAccessorDeclaration(property) || ts.isSetAccessorDeclaration(property)) {
      result = "unknown";
      continue;
    }
    const value =
      ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)
        ? propertyInitializer(property)
        : undefined;
    result = value ? isOperationSignal(value, parameter, checker) : "missing";
  }
  return result;
}

function fetchTargetMayCarrySignal(
  expression: ts.Expression,
  parameter: ts.ParameterDeclaration | undefined,
  checker: ts.TypeChecker,
): boolean {
  const target = unwrapStaticExpression(expression);
  if (ts.isNewExpression(target) && isGlobalIdentifier(target.expression, "Request", checker)) {
    const url = target.arguments?.[0];
    const init = target.arguments?.[1];
    return (
      cancellationForwarding(init, parameter, checker) !== "missing" ||
      (url !== undefined && fetchTargetMayCarrySignal(url, parameter, checker))
    );
  }
  if (
    ts.isStringLiteralLike(target) ||
    ts.isTemplateExpression(target) ||
    (ts.isNewExpression(target) && isGlobalIdentifier(target.expression, "URL", checker))
  )
    return false;
  const type = checker.getTypeAtLocation(target);
  return (
    !(type.flags & ts.TypeFlags.StringLike) &&
    !(type.isUnion() && type.types.every((entry) => entry.flags & ts.TypeFlags.StringLike))
  );
}

function uncancelledRequest(
  loader: ResourceLoader,
  parameter: ts.ParameterDeclaration | undefined,
  checker: ts.TypeChecker,
): { readonly call: ts.CallExpression; readonly name: string } | undefined {
  if (!loader.body) return undefined;
  let missing: { readonly call: ts.CallExpression; readonly name: string } | undefined;
  const inspect = (child: ts.Node): void => {
    if (missing || ts.isFunctionLike(child)) return;
    if (ts.isCallExpression(child)) {
      const request = cancellationRequestInput(child, checker);
      if (
        request &&
        cancellationForwarding(request.input, parameter, checker) === "missing" &&
        !(request.fetchTarget && fetchTargetMayCarrySignal(request.fetchTarget, parameter, checker))
      ) {
        missing = { call: child, name: request.name };
        return;
      }
    }
    ts.forEachChild(child, inspect);
  };
  inspect(loader.body);
  return missing;
}

const dataCancellationRule: AnalyzeRule = {
  id: "askr/data-cancellation",
  category: "correctness",
  severity: "warning",
  description: "Query and mutation requests should forward their cancellation signal.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name: importedName } of sourceFacts(sourceFile, context.checker).calls) {
        if (importedName !== "createQuery" && importedName !== "createMutation") continue;
        const name = cancellationImportName(
          node.expression,
          context.checker,
          /^@askrjs\/askr(?:\/data)?$/,
        );
        if (name !== "createQuery" && name !== "createMutation") continue;
        const options = node.arguments[0] && unwrapStaticExpression(node.arguments[0]);
        if (!options || !ts.isObjectLiteralExpression(options)) continue;
        const loader = authoredCallback(
          authoredOption(options, name === "createQuery" ? "fetch" : "action"),
          context.checker,
        );
        if (!loader) continue;
        const missing = uncancelledRequest(
          loader,
          loader.parameters[name === "createMutation" ? 1 : 0],
          context.checker,
        );
        if (!missing) continue;
        diagnostics.push(
          diagnostic(
            context,
            missing.call.expression,
            this,
            `${name}() performs ${missing.name} without forwarding its own cancellation signal.`,
            "Pass the operation context's signal in this request input or fetch options.",
          ),
        );
      }
    }
    return diagnostics;
  },
};

const routeLoaderCancellationRule: AnalyzeRule = {
  id: "askr/route-loader-cancellation",
  category: "correctness",
  severity: "warning",
  description: "Direct requests in route loaders should forward the route's cancellation signal.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        const position =
          name === "group"
            ? 0
            : name === "index"
              ? 1
              : name === "route" || name === "page"
                ? 2
                : -1;
        if (
          position < 0 ||
          !cancellationImportName(node.expression, context.checker, /^@askrjs\/askr(?:\/router)?$/)
        )
          continue;
        const argument = node.arguments[position];
        const options = argument && unwrapStaticExpression(argument);
        if (!options || !ts.isObjectLiteralExpression(options)) continue;
        const loader = authoredCallback(authoredOption(options, "loader"), context.checker);
        if (!loader) continue;
        const missing = uncancelledRequest(loader, loader.parameters[0], context.checker);
        if (missing)
          diagnostics.push(
            diagnostic(
              context,
              missing.call.expression,
              this,
              `${name}() loader performs ${missing.name} without forwarding the route cancellation signal.`,
              "Pass the route context's signal in this request input or fetch options.",
            ),
          );
      }
    }
    return diagnostics;
  },
};

const watchCancellationRule: AnalyzeRule = {
  id: "askr/watch-cancellation",
  category: "correctness",
  severity: "warning",
  description: "Direct requests in watch callbacks should forward the current generation's signal.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (
          name !== "watch" ||
          cancellationImportName(
            node.expression,
            context.checker,
            /^@askrjs\/askr(?:\/resources)?$/,
          ) !== "watch"
        )
          continue;
        const callback = resolveLocalCallback(node.arguments[1], context.checker);
        if (!callback) continue;
        const missing = uncancelledRequest(callback, callback.parameters[1], context.checker);
        if (missing)
          diagnostics.push(
            diagnostic(
              context,
              missing.call.expression,
              this,
              `watch() callback performs ${missing.name} without forwarding its cancellation signal.`,
              "Pass the second callback argument's signal in this request input or fetch options.",
            ),
          );
      }
    }
    return diagnostics;
  },
};

const mutationInvalidationRule: AnalyzeRule = {
  id: "askr/mutation-invalidation",
  category: "correctness",
  severity: "warning",
  description: "Mutation affects callbacks need afterSuccess set to invalidate.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (
          name !== "createMutation" ||
          cancellationImportName(node.expression, context.checker, /^@askrjs\/askr(?:\/data)?$/) !==
            name
        )
          continue;
        const options = node.arguments[0] && unwrapStaticExpression(node.arguments[0]);
        if (!options || !ts.isObjectLiteralExpression(options)) continue;
        const affects = authoredOption(options, "affects");
        if (
          !affects ||
          !authoredCallback(affects, context.checker) ||
          authoredOption(options, "afterSuccess") !== undefined
        )
          continue;
        diagnostics.push(
          diagnostic(
            context,
            affects,
            this,
            "createMutation() ignores affects unless afterSuccess is set to 'invalidate'.",
            "Set afterSuccess: 'invalidate' to refresh the affected queries after success.",
          ),
        );
      }
    }
    return diagnostics;
  },
};

function literalString(expression: ts.Expression | undefined): string | null {
  if (!expression) return null;
  if (ts.isStringLiteralLike(expression)) return expression.text;
  return null;
}

function isNullishLiteral(expression: ts.Expression): boolean {
  return (
    expression.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(expression) && expression.text === "undefined")
  );
}

function isProvablyNonFunction(expression: ts.Expression | undefined): boolean {
  return Boolean(
    expression &&
    (ts.isLiteralExpression(expression) ||
      isNullishLiteral(expression) ||
      ts.isObjectLiteralExpression(expression) ||
      ts.isArrayLiteralExpression(expression)),
  );
}

function numericConstant(expression: ts.Expression | undefined): number | null {
  if (!expression) return null;
  if (ts.isNumericLiteral(expression)) return Number(expression.text);
  if (
    ts.isPrefixUnaryExpression(expression) &&
    (expression.operator === ts.SyntaxKind.MinusToken ||
      expression.operator === ts.SyntaxKind.PlusToken)
  ) {
    const operand = numericConstant(expression.operand);
    return operand === null
      ? null
      : expression.operator === ts.SyntaxKind.MinusToken
        ? -operand
        : operand;
  }
  if (ts.isIdentifier(expression)) {
    if (expression.text === "NaN") return Number.NaN;
    if (expression.text === "Infinity") return Number.POSITIVE_INFINITY;
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "Number" &&
    ["NaN", "POSITIVE_INFINITY", "NEGATIVE_INFINITY"].includes(expression.name.text)
  ) {
    return Number[expression.name.text as "NaN" | "POSITIVE_INFINITY" | "NEGATIVE_INFINITY"];
  }
  return null;
}

function invalidPositiveInterval(expression: ts.Expression | undefined): boolean {
  const value = numericConstant(expression);
  return value !== null && (!Number.isFinite(value) || value <= 0);
}

function optionExpression(
  object: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined {
  return authoredValue(authoredOption(object, name));
}

function invalidAsyncIterableReturn(source: ts.Expression): ts.Expression | null {
  if (!ts.isArrowFunction(source) && !ts.isFunctionExpression(source)) return null;
  if (source.asteriskToken) return null;
  let returned: ts.Expression | undefined;
  if (ts.isArrowFunction(source) && !ts.isBlock(source.body)) {
    returned = source.body;
  } else if (ts.isBlock(source.body)) {
    const returns = source.body.statements.filter(ts.isReturnStatement);
    if (returns.length === 0) return source.body.statements.length === 0 ? source : null;
    if (returns.length !== 1) return null;
    returned = returns[0]?.expression;
  }
  if (!returned) return source;
  if (
    ts.isNumericLiteral(returned) ||
    ts.isStringLiteralLike(returned) ||
    isNullishLiteral(returned) ||
    ts.isArrayLiteralExpression(returned)
  ) {
    return returned;
  }
  if (
    ts.isCallExpression(returned) &&
    ts.isPropertyAccessExpression(returned.expression) &&
    ts.isIdentifier(returned.expression.expression) &&
    returned.expression.expression.text === "Promise" &&
    returned.expression.name.text === "resolve"
  ) {
    const resolved = returned.arguments[0];
    if (
      resolved &&
      (ts.isLiteralExpression(resolved) ||
        isNullishLiteral(resolved) ||
        ts.isArrayLiteralExpression(resolved))
    ) {
      return resolved;
    }
  }
  return null;
}

const lifecycleContractRule: AnalyzeRule = {
  id: "askr/lifecycle-contract",
  category: "correctness",
  severity: "error",
  description: "Lifecycle primitives require valid targets, events, callbacks, and intervals.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name === "on") {
          const [target, event, handler] = node.arguments;
          if (!target || isNullishLiteral(target) || ts.isLiteralExpression(target)) {
            diagnostics.push(
              diagnostic(
                context,
                target ?? node.expression,
                this,
                "on() requires an EventTarget as its first argument.",
                "Pass the concrete event target owned by this component.",
              ),
            );
          }
          if (!event || (literalString(event) !== null && literalString(event)?.trim() === "")) {
            diagnostics.push(
              diagnostic(
                context,
                event ?? node.expression,
                this,
                "on() requires a non-empty event name.",
                "Pass a concrete event name such as 'click'.",
              ),
            );
          } else if (ts.isLiteralExpression(event) && !ts.isStringLiteralLike(event)) {
            diagnostics.push(
              diagnostic(
                context,
                event,
                this,
                "on() event names must be strings.",
                "Pass a non-empty string event name.",
              ),
            );
          }
          if (!handler || isProvablyNonFunction(handler)) {
            diagnostics.push(
              diagnostic(
                context,
                handler ?? node.expression,
                this,
                "on() requires an event handler function.",
                "Pass a function as the third argument.",
              ),
            );
          }
        } else if (name === "timer") {
          const [interval, callback] = node.arguments;
          if (!interval) {
            diagnostics.push(
              diagnostic(
                context,
                node.expression,
                this,
                "timer() requires a positive finite interval.",
                "Pass a positive interval in milliseconds.",
              ),
            );
          } else if (invalidPositiveInterval(interval)) {
            diagnostics.push(
              diagnostic(
                context,
                interval,
                this,
                "timer() interval must be positive and finite.",
                "Use a finite interval greater than zero.",
              ),
            );
          }
          if (!callback || isProvablyNonFunction(callback)) {
            diagnostics.push(
              diagnostic(
                context,
                callback ?? node.expression,
                this,
                "timer() requires a callback function.",
                "Pass the work to run as the second argument.",
              ),
            );
          }
        } else if (name === "task") {
          const callback = node.arguments[0];
          if (!callback || isProvablyNonFunction(callback)) {
            diagnostics.push(
              diagnostic(
                context,
                callback ?? node.expression,
                this,
                "task() requires a function.",
                "Pass a function that performs the lifecycle-owned work.",
              ),
            );
          }
        }
      }
    }
    return diagnostics;
  },
};

const streamContractRule: AnalyzeRule = {
  id: "askr/stream-contract",
  category: "correctness",
  severity: "error",
  description: "stream requires a source function returning an AsyncIterable and valid options.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name !== "stream") continue;
        const second = node.arguments[1];
        const connector = resolveLocalCallback(second, context.checker);
        const source = connector ?? node.arguments[0];
        if (!source || (!connector && isProvablyNonFunction(node.arguments[0]))) {
          diagnostics.push(
            diagnostic(
              context,
              node.arguments[0] ?? node.expression,
              this,
              "stream() requires a source function.",
              "Pass ({ signal }) => AsyncIterable or a Promise of one.",
            ),
          );
        } else {
          const uncertainOverload =
            second && !ts.isObjectLiteralExpression(unwrapStaticExpression(second)) && !connector;
          const invalidReturn =
            uncertainOverload || !ts.isExpression(source)
              ? null
              : invalidAsyncIterableReturn(source);
          if (invalidReturn) {
            diagnostics.push(
              diagnostic(
                context,
                invalidReturn,
                this,
                "stream() source has a return shape that is not an AsyncIterable.",
                "Return an async generator or another AsyncIterable.",
              ),
            );
          }
        }
        const options = node.arguments[connector ? 2 : 1];
        if (!options) continue;
        if (!ts.isObjectLiteralExpression(options)) {
          if (
            ts.isLiteralExpression(options) ||
            isNullishLiteral(options) ||
            ts.isArrayLiteralExpression(options)
          ) {
            diagnostics.push(
              diagnostic(
                context,
                options,
                this,
                "stream() options must be an object.",
                "Pass { deps, initialValue } or omit the options argument.",
              ),
            );
          }
          continue;
        }
        const deps = optionExpression(options, "deps");
        if (
          deps &&
          !ts.isArrayLiteralExpression(deps) &&
          (ts.isLiteralExpression(deps) ||
            isNullishLiteral(deps) ||
            ts.isObjectLiteralExpression(deps))
        ) {
          diagnostics.push(
            diagnostic(
              context,
              deps,
              this,
              "stream() deps must be an array.",
              "Pass a readonly dependency array.",
            ),
          );
        }
      }
    }
    return diagnostics;
  },
};

const dataContractRule: AnalyzeRule = {
  id: "askr/data-contract",
  category: "correctness",
  severity: "error",
  description: "Queries and mutations require their identifying and executable options.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name !== "createQuery" && name !== "createMutation") continue;
        const options = node.arguments[0];
        if (!options) {
          diagnostics.push(
            diagnostic(
              context,
              node.expression,
              this,
              `${name}() requires an options object.`,
              name === "createQuery"
                ? "Pass a non-empty key and fetch function."
                : "Pass an action function.",
            ),
          );
          continue;
        }
        if (!ts.isObjectLiteralExpression(options)) {
          if (
            ts.isLiteralExpression(options) ||
            isNullishLiteral(options) ||
            ts.isArrayLiteralExpression(options)
          ) {
            diagnostics.push(
              diagnostic(
                context,
                options,
                this,
                `${name}() options must be an object or a declared query definition.`,
              ),
            );
          }
          continue;
        }
        if (name === "createQuery") {
          const keyProperty = authoredOption(options, "key");
          const key = authoredValue(keyProperty);
          if (
            keyProperty === undefined ||
            (key && (isNullishLiteral(key) || literalString(key)?.trim() === ""))
          ) {
            diagnostics.push(
              diagnostic(
                context,
                key ?? options,
                this,
                "createQuery() requires a non-empty key.",
                "Pass a stable query key.",
              ),
            );
          } else if (key && ts.isLiteralExpression(key) && !ts.isStringLiteralLike(key)) {
            diagnostics.push(
              diagnostic(context, key, this, "createQuery() key must be a string or key function."),
            );
          } else if (
            key &&
            (ts.isObjectLiteralExpression(key) || ts.isArrayLiteralExpression(key))
          ) {
            diagnostics.push(
              diagnostic(
                context,
                key,
                this,
                "createQuery() key must not be an object or array allocation.",
                "Use a stable string or a key function that returns the runtime-supported key shape.",
              ),
            );
          }
          const fetchProperty = authoredOption(options, "fetch");
          const fetcher = authoredValue(fetchProperty);
          if (fetchProperty === undefined || isProvablyNonFunction(fetcher)) {
            diagnostics.push(
              diagnostic(
                context,
                fetcher ?? options,
                this,
                "createQuery() requires a fetch function.",
                "Pass a cancellable fetch function.",
              ),
            );
          }
        } else {
          const actionProperty = authoredOption(options, "action");
          const action = authoredValue(actionProperty);
          if (actionProperty === undefined || isProvablyNonFunction(action)) {
            diagnostics.push(
              diagnostic(
                context,
                action ?? options,
                this,
                "createMutation() requires an action function.",
                "Pass the mutation implementation as action.",
              ),
            );
          }
        }
      }
    }
    return diagnostics;
  },
};

const invalidationContractRule: AnalyzeRule = {
  id: "askr/invalidation-contract",
  category: "correctness",
  severity: "error",
  description: "Invalidation prefixes, scopes, and intervals must be concrete and non-empty.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (!["invalidate", "queryScope", "invalidateOnInterval"].includes(name)) continue;
        const prefix = node.arguments[0];
        if (
          !prefix ||
          (name === "queryScope" && literalString(prefix)?.trim() === "") ||
          (ts.isLiteralExpression(prefix) && !ts.isStringLiteralLike(prefix))
        ) {
          diagnostics.push(
            diagnostic(
              context,
              prefix ?? node.expression,
              this,
              name === "queryScope"
                ? "queryScope() requires a non-empty string namespace."
                : `${name}() requires a string prefix.`,
              "Use a stable non-empty query-key prefix.",
            ),
          );
        }
        if (name !== "invalidateOnInterval") continue;
        const options = node.arguments[1];
        if (!options || !ts.isObjectLiteralExpression(options)) {
          if (
            !options ||
            ts.isLiteralExpression(options) ||
            isNullishLiteral(options) ||
            ts.isArrayLiteralExpression(options)
          ) {
            diagnostics.push(
              diagnostic(
                context,
                options ?? node.expression,
                this,
                "invalidateOnInterval() requires an options object with intervalMs.",
              ),
            );
          }
          continue;
        }
        const intervalProperty = authoredOption(options, "intervalMs");
        const interval = authoredValue(intervalProperty);
        if (intervalProperty === undefined || invalidPositiveInterval(interval)) {
          diagnostics.push(
            diagnostic(
              context,
              interval ?? options,
              this,
              "invalidateOnInterval() intervalMs must be positive and finite.",
              "Pass a finite interval greater than zero.",
            ),
          );
        }
      }
    }
    return diagnostics;
  },
};

function validateIslandObject(
  context: WorkspaceAnalysisContext,
  rule: AnalyzeRule,
  object: ts.ObjectLiteralExpression,
  diagnostics: AnalyzeDiagnostic[],
): void {
  const rootProperty = authoredOption(object, "root");
  const componentProperty = authoredOption(object, "component");
  const root = authoredValue(rootProperty);
  const component = authoredValue(componentProperty);
  if (
    rootProperty === undefined ||
    (root && (isNullishLiteral(root) || literalString(root)?.trim() === ""))
  ) {
    diagnostics.push(
      diagnostic(
        context,
        root ?? object,
        rule,
        "Island configuration requires a root.",
        "Pass a root element or non-empty selector.",
      ),
    );
  }
  if (componentProperty === undefined || isProvablyNonFunction(component)) {
    diagnostics.push(
      diagnostic(
        context,
        component ?? object,
        rule,
        "Island configuration requires a component function.",
        "Pass a synchronous Askr component.",
      ),
    );
  } else if (component || (componentProperty && ts.isMethodDeclaration(componentProperty))) {
    const resolved = component
      ? resolvedFunction(component, context)
      : (componentProperty as ts.MethodDeclaration);
    if (resolved && isAsyncFunction(resolved)) {
      diagnostics.push(
        diagnostic(
          context,
          component ?? resolved,
          rule,
          "Island components must be synchronous.",
          "Move asynchronous work into resource(), stream(), or task().",
        ),
      );
    }
  }
  const routes = authoredOption(object, "routes");
  if (routes) {
    diagnostics.push(
      diagnostic(
        context,
        routes,
        rule,
        "Island configuration cannot include routes.",
        "Use createSPA() for routed applications.",
      ),
    );
  }
}

const islandContractRule: AnalyzeRule = {
  id: "askr/island-contract",
  category: "correctness",
  severity: "error",
  description: "Island boot requires roots, synchronous components, and no routes.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name !== "createIsland" && name !== "createIslands") continue;
        const config = node.arguments[0];
        if (!config || !ts.isObjectLiteralExpression(config)) {
          if (
            !config ||
            ts.isLiteralExpression(config) ||
            isNullishLiteral(config) ||
            ts.isArrayLiteralExpression(config)
          ) {
            diagnostics.push(
              diagnostic(
                context,
                config ?? node.expression,
                this,
                `${name}() requires a configuration object.`,
              ),
            );
          }
          continue;
        }
        if (name === "createIsland") {
          validateIslandObject(context, this, config, diagnostics);
          continue;
        }
        const islandsProperty = authoredOption(config, "islands");
        const islands = authoredValue(islandsProperty);
        if (
          islandsProperty === undefined ||
          (islands && ts.isArrayLiteralExpression(islands) && islands.elements.length === 0)
        ) {
          diagnostics.push(
            diagnostic(
              context,
              islands ?? config,
              this,
              "createIslands() requires a non-empty islands array.",
            ),
          );
        } else if (islands && ts.isArrayLiteralExpression(islands)) {
          for (const island of islands.elements) {
            if (ts.isObjectLiteralExpression(island)) {
              validateIslandObject(context, this, island, diagnostics);
            }
          }
        }
      }
    }
    return diagnostics;
  },
};

const executionModelRule: AnalyzeRule = {
  id: "askr/execution-model",
  category: "correctness",
  severity: "error",
  description: "A workspace must not mix routed SPA boot and island boot.",
  analyze(context) {
    const routed: SourceCallFact[] = [];
    const islands: SourceCallFact[] = [];
    for (const sourceFile of context.sourceFiles) {
      if (isTestSourcePath(sourceFile.fileName)) continue;
      for (const fact of sourceFacts(sourceFile, context.checker).calls) {
        if (fact.name === "createSPA" || fact.name === "hydrateSPA") routed.push(fact);
        if (fact.name === "createIsland" || fact.name === "createIslands") islands.push(fact);
      }
    }
    if (routed.length === 0 || islands.length === 0) return [];
    return [
      diagnostic(
        context,
        islands[0]!.node.expression,
        this,
        "This workspace mixes SPA/hydration boot with island boot.",
        "Choose one execution model per workspace and move the other boot entry to a separate workspace.",
      ),
    ];
  },
};

function invalidPrefixElements(expression: ts.Expression | undefined): ts.Expression[] {
  if (!expression || !ts.isArrayLiteralExpression(expression)) return [];
  return expression.elements.filter(
    (element): element is ts.Expression =>
      ts.isExpression(element) &&
      ((literalString(element) !== null && literalString(element)?.trim() === "") ||
        (ts.isLiteralExpression(element) && !ts.isStringLiteralLike(element))),
  );
}

const actionContractRule: AnalyzeRule = {
  id: "askr/action-contract",
  category: "correctness",
  severity: "error",
  description: "Actions require stable unique IDs, schemas, and valid invalidation prefixes.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    const literalIds = new Map<string, ts.Expression>();
    for (const sourceFile of context.sourceFiles) {
      const facts = sourceFacts(sourceFile, context.checker);
      for (const { node, name } of facts.calls) {
        if (name !== "defineAction") continue;
        const options = node.arguments[0];
        if (
          !options ||
          (isProvablyNonFunction(options) && !ts.isObjectLiteralExpression(options))
        ) {
          diagnostics.push(
            diagnostic(
              context,
              options ?? node.expression,
              this,
              "defineAction() requires an options object with id and input.",
            ),
          );
          continue;
        }
        if (!ts.isObjectLiteralExpression(options)) continue;
        const idProperty = authoredOption(options, "id");
        const id = authoredValue(idProperty);
        const idText = literalString(id);
        if (idProperty === undefined || idText?.trim() === "") {
          diagnostics.push(
            diagnostic(
              context,
              id ?? options,
              this,
              "defineAction() requires a non-empty id.",
              "Use a stable workspace-unique action ID.",
            ),
          );
        } else if (id && idText !== null) {
          if (literalIds.has(idText)) {
            diagnostics.push(
              diagnostic(
                context,
                id,
                this,
                `Action ID '${idText}' is declared more than once in this workspace.`,
                "Give every action a unique stable ID.",
              ),
            );
          } else {
            literalIds.set(idText, id);
          }
        } else if (id && ts.isLiteralExpression(id)) {
          diagnostics.push(diagnostic(context, id, this, "defineAction() id must be a string."));
        }
        const inputProperty = authoredOption(options, "input");
        const input = authoredValue(inputProperty);
        if (inputProperty === undefined || (input && isNullishLiteral(input))) {
          diagnostics.push(
            diagnostic(
              context,
              input ?? options,
              this,
              "defineAction() requires an input schema.",
              "Pass an object schema as input.",
            ),
          );
        }
        for (const invalid of invalidPrefixElements(optionExpression(options, "invalidates"))) {
          diagnostics.push(
            diagnostic(
              context,
              invalid,
              this,
              "Action invalidation prefixes must be non-empty strings.",
            ),
          );
        }
      }
      for (const { node, name } of facts.jsx) {
        if (name !== "ActionForm") continue;
        if (!hasJsxSpreadAttribute(node) && !jsxAttributes(node).has("action")) {
          diagnostics.push(
            diagnostic(
              context,
              node.tagName,
              this,
              "<ActionForm> requires an action descriptor.",
              "Pass action={descriptor}.",
            ),
          );
        }
      }
    }
    return diagnostics;
  },
};

const actionPromiseRule: AnalyzeRule = {
  id: "askr/action-promise",
  category: "correctness",
  severity: "error",
  description: "Action submit promises must be observed or explicitly discarded.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const facts = sourceFacts(sourceFile, context.checker);
      const handles = new Set<ts.Symbol>();
      for (const { node, name } of facts.calls) {
        if (name !== "action") continue;
        const parent = node.parent;
        if (
          ts.isVariableDeclaration(parent) &&
          ts.isIdentifier(parent.name) &&
          ts.isVariableDeclarationList(parent.parent) &&
          (parent.parent.flags & ts.NodeFlags.Const) !== 0
        ) {
          const symbol = context.checker.getSymbolAtLocation(parent.name);
          if (symbol) handles.add(symbol);
        }
      }
      for (const node of facts.allCalls) {
        if (
          !ts.isPropertyAccessExpression(node.expression) ||
          node.expression.name.text !== "submit"
        ) {
          continue;
        }
        const receiver = node.expression.expression;
        const owned =
          (ts.isIdentifier(receiver) &&
            handles.has(context.checker.getSymbolAtLocation(receiver)!)) ||
          (ts.isCallExpression(receiver) &&
            canonicalCallName(receiver.expression, facts.bindings) === "action");
        if (!owned || !ts.isExpressionStatement(node.parent)) continue;
        diagnostics.push(
          diagnostic(
            context,
            node.expression.name,
            this,
            "Action submit Promise is discarded.",
            "Await it, return it, or use void when fire-and-forget is intentional.",
          ),
        );
      }
    }
    return diagnostics;
  },
};

function allocationName(expression: ts.LeftHandSideExpression): string | null {
  if (ts.isIdentifier(expression) && ["RegExp", "Map", "Set"].includes(expression.text)) {
    return expression.text;
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "Intl"
  ) {
    return `Intl.${expression.name.text}`;
  }
  return null;
}

const renderAllocationRule: AnalyzeRule = {
  id: "askr/render-allocation",
  category: "performance",
  severity: "info",
  description: "Repeated render-time constructors should be hoisted or memoized.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const construction of sourceFacts(sourceFile, context.checker).constructions) {
        const name = allocationName(construction.expression);
        const constructor = ts.isPropertyAccessExpression(construction.expression)
          ? construction.expression.expression
          : construction.expression;
        if (
          !name ||
          context.checker
            .getSymbolAtLocation(constructor)
            ?.declarations?.some((declaration) => !declaration.getSourceFile().isDeclarationFile)
        )
          continue;
        const owner = containingFunction(construction);
        if (!owner || !containsJsx(owner)) {
          continue;
        }
        diagnostics.push(
          diagnostic(
            context,
            construction,
            this,
            `new ${name}() is allocated during component render.`,
            "Hoist stable instances or cache them outside the repeated render path.",
          ),
        );
      }
    }
    return diagnostics;
  },
};

const bootRegistryRule: AnalyzeRule = {
  id: "askr/boot-registry",
  category: "correctness",
  severity: "error",
  description: "Routed app boot requires an explicit route registry.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        const name = canonicalCallName(node.expression, bindings);
        if (name !== "createSPA" && name !== "hydrateSPA") return;
        const config = node.arguments[0];
        if (!config || (isProvablyNonFunction(config) && !ts.isObjectLiteralExpression(config))) {
          diagnostics.push(
            diagnostic(
              context,
              node.expression,
              this,
              `${name}() must receive an object containing registry.`,
              "Pass the RouteRegistry returned by createRouteRegistry() as registry.",
            ),
          );
          return;
        }
        if (
          ts.isObjectLiteralExpression(config) &&
          authoredOption(config, "registry") === undefined
        ) {
          diagnostics.push(
            diagnostic(
              context,
              config,
              this,
              `${name}() is missing its required registry property.`,
              "Pass the RouteRegistry returned by createRouteRegistry() as registry.",
            ),
          );
        }
        const parent = node.parent;
        if (
          ts.isExpressionStatement(parent) &&
          !ts.isAwaitExpression(node.parent) &&
          !ts.isVoidExpression(node.parent)
        ) {
          diagnostics.push(
            diagnostic(
              context,
              node.expression,
              this,
              `${name}() returns a Promise that is not awaited.`,
              `Use await ${name}(...), return the Promise, or explicitly use void when fire-and-forget is intentional.`,
            ),
          );
        }
      });
    }
    return diagnostics;
  },
};

function isTypeofGuard(node: ts.Identifier): boolean {
  return ts.isTypeOfExpression(node.parent);
}

function ensuresBrowserGlobal(expression: ts.Expression, name: string, truthy: boolean): boolean {
  const value = unwrapStaticExpression(expression);
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken)
    return ensuresBrowserGlobal(value.operand, name, !truthy);
  if (!ts.isBinaryExpression(value)) return false;
  const operator = value.operatorToken.kind;
  if (
    (operator === ts.SyntaxKind.AmpersandAmpersandToken && truthy) ||
    (operator === ts.SyntaxKind.BarBarToken && !truthy)
  ) {
    return (
      ensuresBrowserGlobal(value.left, name, truthy) ||
      ensuresBrowserGlobal(value.right, name, truthy)
    );
  }
  const equality =
    operator === ts.SyntaxKind.EqualsEqualsToken ||
    operator === ts.SyntaxKind.EqualsEqualsEqualsToken;
  const inequality =
    operator === ts.SyntaxKind.ExclamationEqualsToken ||
    operator === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  if (!(equality ? !truthy : inequality && truthy)) return false;
  const matches = (check: ts.Expression, other: ts.Expression) =>
    ts.isTypeOfExpression(check) &&
    ts.isIdentifier(check.expression) &&
    check.expression.text === name &&
    literalString(other) === "undefined";
  return matches(value.left, value.right) || matches(value.right, value.left);
}

function isInsideTypeofGuard(node: ts.Identifier): boolean {
  for (
    let child: ts.Node = node, current = node.parent;
    current;
    child = current, current = current.parent
  ) {
    if (ts.isIfStatement(current)) {
      if (
        child === current.thenStatement &&
        ensuresBrowserGlobal(current.expression, node.text, true)
      )
        return true;
      if (
        child === current.elseStatement &&
        ensuresBrowserGlobal(current.expression, node.text, false)
      )
        return true;
    } else if (ts.isConditionalExpression(current)) {
      if (child === current.whenTrue && ensuresBrowserGlobal(current.condition, node.text, true))
        return true;
      if (child === current.whenFalse && ensuresBrowserGlobal(current.condition, node.text, false))
        return true;
    } else if (ts.isBinaryExpression(current) && child === current.right) {
      if (
        current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        ensuresBrowserGlobal(current.left, node.text, true)
      )
        return true;
      if (
        current.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
        ensuresBrowserGlobal(current.left, node.text, false)
      )
        return true;
    } else if (ts.isBlock(current) && ts.isStatement(child)) {
      for (const previous of current.statements) {
        if (previous === child) break;
        if (!ts.isIfStatement(previous) || previous.elseStatement) continue;
        const branch = previous.thenStatement;
        const terminal = ts.isBlock(branch) ? branch.statements.at(-1) : branch;
        if (
          terminal &&
          (ts.isReturnStatement(terminal) || ts.isThrowStatement(terminal)) &&
          ensuresBrowserGlobal(previous.expression, node.text, false)
        )
          return true;
      }
    }
    if (ts.isFunctionLike(current) || ts.isSourceFile(current)) break;
  }
  return false;
}

const ssrGlobalsRule: AnalyzeRule = {
  id: "askr/ssr-browser-global",
  category: "correctness",
  severity: "error",
  description: "SSR code must not access browser-only globals during rendering.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    const globals = new Set(["window", "document", "localStorage", "sessionStorage", "navigator"]);
    for (const sourceFile of context.sourceFiles) {
      if (isTestSourcePath(sourceFile.fileName)) continue;
      const normalized = sourceFile.fileName.split(path.sep).join("/");
      const bindings = sourceBindings(sourceFile, context.checker);
      const importsSsr = sourceFile.statements.some(
        (statement) =>
          ts.isImportDeclaration(statement) &&
          ts.isStringLiteral(statement.moduleSpecifier) &&
          /^@askrjs\/askr\/(?:ssr|ssg)$/.test(statement.moduleSpecifier.text),
      );
      const serverEntry =
        /(?:^|[/.])(?:server|entry-server|server-entry|ssr|ssg)\.[cm]?[jt]sx?$/.test(normalized);
      if (!importsSsr && !serverEntry) continue;
      visit(sourceFile, (node) => {
        if (
          !ts.isIdentifier(node) ||
          !globals.has(node.text) ||
          isTypeofGuard(node) ||
          ts.isTypeQueryNode(node.parent) ||
          isInsideTypeofGuard(node)
        ) {
          return;
        }
        if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
          return;
        }
        if (
          (ts.isPropertyAssignment(node.parent) ||
            ts.isMethodDeclaration(node.parent) ||
            ts.isPropertyDeclaration(node.parent) ||
            ts.isPropertySignature(node.parent)) &&
          node.parent.name === node
        ) {
          return;
        }
        let serverCallback = false;
        for (
          let ancestor: ts.Node = node.parent;
          ancestor && !ts.isSourceFile(ancestor);
          ancestor = ancestor.parent
        ) {
          if (!ts.isFunctionLike(ancestor) || !ts.isCallExpression(ancestor.parent)) continue;
          const call = ancestor.parent;
          const name = canonicalCallName(call.expression, bindings);
          if (
            (name === "task" && call.arguments[0] === ancestor) ||
            (name === "on" && call.arguments[2] === ancestor)
          )
            return;
          if (
            call.arguments[0] === ancestor &&
            (name === "renderToString" ||
              name === "renderToStream" ||
              name === "renderToAsyncString")
          )
            serverCallback = true;
        }
        if (!serverEntry && !serverCallback) return;
        const symbol = context.checker.getSymbolAtLocation(node);
        if (
          symbol?.declarations?.some(
            (declaration) =>
              !declaration.getSourceFile().isDeclarationFile ||
              !/[\\/]typescript[\\/]lib[\\/]lib\./.test(declaration.getSourceFile().fileName),
          )
        ) {
          return;
        }
        diagnostics.push(
          diagnostic(
            context,
            node,
            this,
            `Browser global '${node.text}' is accessed in SSR/SSG code.`,
            "Move the access to client lifecycle code or guard it behind a browser-only branch.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

function dependencyRecord(
  manifest: Record<string, unknown>,
  section: string,
): Record<string, unknown> {
  const value = manifest[section];
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function hasDependency(manifest: Record<string, unknown>, packageName: string): boolean {
  return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].some(
    (section) => packageName in dependencyRecord(manifest, section),
  );
}

interface ReferencedConfig {
  readonly path: string;
  readonly files: ReadonlySet<string>;
  readonly jsxImportSource: string | undefined;
}

function parseProjectConfig(configPath: string): ts.ParsedCommandLine | null {
  const loaded = ts.readConfigFile(configPath, ts.sys.readFile);
  if (loaded.error) return null;
  return ts.parseJsonConfigFileContent(
    loaded.config,
    ts.sys,
    path.dirname(configPath),
    undefined,
    configPath,
  );
}

// A solution tsconfig compiles nothing itself; the configs it references do.
// Returns null for any other config.
function solutionReferences(configPath: string): ReferencedConfig[] | null {
  const root = parseProjectConfig(configPath);
  if (!root || root.fileNames.length > 0 || !root.projectReferences?.length) return null;
  const found: ReferencedConfig[] = [];
  const seen = new Set([path.resolve(configPath)]);
  const pending = [...root.projectReferences];
  for (let reference = pending.pop(); reference; reference = pending.pop()) {
    const file = path.resolve(ts.resolveProjectReferencePath(reference));
    if (seen.has(file)) continue;
    seen.add(file);
    const parsed = parseProjectConfig(file);
    if (!parsed) continue;
    pending.push(...(parsed.projectReferences ?? []));
    found.push({
      path: file,
      files: new Set(parsed.fileNames.map((name) => path.resolve(name))),
      jsxImportSource: parsed.options.jsxImportSource,
    });
  }
  return found;
}

const frameworkConfigRule: AnalyzeRule = {
  id: "askr/framework-config",
  category: "configuration",
  severity: "error",
  description: "TypeScript and Vite must use Askr's JSX/runtime wiring.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    const directory = context.workspace.directory;
    const sources = context.sourceFiles.filter((sourceFile) => {
      if (!sourceFile.fileName.endsWith(".tsx") || isTestSourcePath(sourceFile.fileName))
        return false;
      const config = ts.findConfigFile(path.dirname(sourceFile.fileName), ts.sys.fileExists);
      return !config || path.relative(directory, path.dirname(config)) === "";
    });
    const tsx = sources[0];
    if (!tsx || !hasDependency(context.workspace.manifest, "@askrjs/askr")) return diagnostics;

    const tsconfigPath = path.join(context.workspace.directory, "tsconfig.json");
    const tsconfigSource = ts.sys.readFile(tsconfigPath);
    const jsxImportSource = context.program.getCompilerOptions().jsxImportSource;
    const references = jsxImportSource === "@askrjs/askr" ? null : solutionReferences(tsconfigPath);
    if (references) {
      // A file that no readable reference includes gets no JSX settings.
      for (const sourceFile of sources) {
        const owners = references.filter((config) =>
          config.files.has(path.resolve(sourceFile.fileName)),
        );
        if (owners.some((config) => config.jsxImportSource === "@askrjs/askr")) continue;
        const name = owners[0]
          ? workspaceRelativeFile(context, owners[0].path)
          : "a referenced config that includes this file";
        diagnostics.push(
          diagnostic(
            context,
            sourceFile,
            this,
            `TSX is present but compilerOptions.jsxImportSource in ${name} is not '@askrjs/askr'.`,
            `Set jsx to react-jsx and jsxImportSource to @askrjs/askr in ${name}.`,
          ),
        );
        break;
      }
    } else if (jsxImportSource !== "@askrjs/askr") {
      let fix: AnalyzeDiagnostic["fix"];
      if (tsconfigSource) {
        try {
          const parsed = JSON.parse(tsconfigSource) as Record<string, unknown>;
          if (parsed.extends) throw new Error("Inherited config");
          // Another JSX runtime is a choice this fix must not overwrite.
          if (jsxImportSource !== undefined) throw new Error("Explicit JSX import source");
          const compilerOptions =
            parsed.compilerOptions &&
            typeof parsed.compilerOptions === "object" &&
            !Array.isArray(parsed.compilerOptions)
              ? (parsed.compilerOptions as Record<string, unknown>)
              : {};
          parsed.compilerOptions = {
            ...compilerOptions,
            jsx: "react-jsx",
            jsxImportSource: "@askrjs/askr",
          };
          fix = {
            description: "Configure TypeScript to use the Askr JSX runtime",
            filePath: tsconfigPath,
            expectedContent: tsconfigSource,
            start: 0,
            end: tsconfigSource.length,
            replacement: `${JSON.stringify(parsed, null, 2)}\n`.replaceAll(
              "\n",
              lineEnding(tsconfigSource),
            ),
          };
        } catch {
          // JSONC and extended configs remain report-only.
        }
      }
      diagnostics.push(
        diagnostic(
          context,
          tsx,
          this,
          "TSX is present but compilerOptions.jsxImportSource is not '@askrjs/askr'.",
          "Set jsx to react-jsx and jsxImportSource to @askrjs/askr.",
          fix,
        ),
      );
    }

    const viteConfig = context.sourceFiles.find(
      (sourceFile) =>
        path.dirname(sourceFile.fileName) === directory &&
        /^vite\.config\.[cm]?[jt]s$/.test(path.basename(sourceFile.fileName)),
    );
    const build = dependencyRecord(context.workspace.manifest, "scripts").build;
    const app =
      ts.sys.fileExists(path.join(directory, "index.html")) ||
      (typeof build === "string" &&
        /\b(?:vp|vite) build\b/.test(build) &&
        !/\bvp pack\b/.test(build));
    if (viteConfig && app) {
      let pluginLocalName: string | null = null;
      for (const statement of viteConfig.statements) {
        if (
          !ts.isImportDeclaration(statement) ||
          !ts.isStringLiteral(statement.moduleSpecifier) ||
          statement.moduleSpecifier.text !== "@askrjs/vite" ||
          !statement.importClause?.namedBindings ||
          !ts.isNamedImports(statement.importClause.namedBindings)
        ) {
          continue;
        }
        const plugin = statement.importClause.namedBindings.elements.find(
          (element) => (element.propertyName?.text ?? element.name.text) === "askr",
        );
        pluginLocalName = plugin?.name.text ?? null;
      }
      let pluginCalled = false;
      if (pluginLocalName) {
        visit(
          viteConfig,
          (node) => {
            if (
              ts.isCallExpression(node) &&
              ts.isIdentifier(node.expression) &&
              node.expression.text === pluginLocalName
            ) {
              pluginCalled = true;
            }
          },
          context.checker,
        );
      }
      const dependencyPresent = hasDependency(context.workspace.manifest, "@askrjs/vite");
      if (dependencyPresent && pluginCalled) return diagnostics;
      diagnostics.push(
        diagnostic(
          context,
          viteConfig,
          this,
          !dependencyPresent
            ? "This Askr Vite project does not declare @askrjs/vite."
            : "Vite is configured without calling the @askrjs/vite askr() plugin.",
          "Declare @askrjs/vite, import askr, and include askr() in the plugin list.",
        ),
      );
    }
    return diagnostics;
  },
};

const parseErrorRule: AnalyzeRule = {
  id: "askr/parse-error",
  category: "correctness",
  severity: "error",
  description: "Source must parse before framework analysis is reliable.",
  analyze(context) {
    return context.program
      .getSyntacticDiagnostics()
      .filter((entry): entry is ts.DiagnosticWithLocation =>
        Boolean(
          entry.file &&
          context.sourceFiles.some((sourceFile) => sourceFile.fileName === entry.file?.fileName),
        ),
      )
      .map((entry) => {
        const start = entry.start ?? 0;
        const point = entry.file.getLineAndCharacterOfPosition(start);
        return {
          ruleId: this.id,
          category: this.category,
          severity: this.severity,
          message: ts.flattenDiagnosticMessageText(entry.messageText, "\n"),
          workspace: context.workspace.name,
          file: workspaceRelativeFile(context, entry.file.fileName),
          line: point.line + 1,
          column: point.character + 1,
          remediation: "Fix the syntax error so framework rules can inspect this file reliably.",
        };
      });
  },
};

function nearestComponent(node: ts.Node): ts.SignatureDeclaration | null {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionLike(current)) {
      const name = functionName(current);
      if ((name && /^[A-Z]/.test(name)) || containsJsx(current)) return current;
    }
  }
  return null;
}

function isInsideNestedFunction(node: ts.Node, owner: ts.SignatureDeclaration): boolean {
  for (let current = node.parent; current && current !== owner; current = current.parent) {
    if (ts.isFunctionLike(current)) return true;
  }
  return false;
}

function jsxExpression(
  attribute: ts.JsxAttribute | ts.JsxSpreadAttribute | undefined,
): ts.Expression | null {
  if (
    !attribute ||
    !ts.isJsxAttribute(attribute) ||
    !attribute.initializer ||
    !ts.isJsxExpression(attribute.initializer)
  ) {
    return null;
  }
  return attribute.initializer.expression ?? null;
}

const stableControlBoundaryRule: AnalyzeRule = {
  id: "askr/stable-control-boundary",
  category: "correctness",
  severity: "error",
  description: "Explicit scopes must not change identity between renders.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      const facts = sourceFacts(sourceFile, context.checker);
      if (!facts.calls.some((fact) => fact.name === "defineScope")) {
        continue;
      }
      visit(sourceFile, (node) => {
        let candidate: ts.Node | null = null;
        if (
          ts.isCallExpression(node) &&
          canonicalCallName(node.expression, bindings) === "defineScope"
        ) {
          candidate = node;
        }
        if (!candidate) return;
        const owner = nearestComponent(candidate);
        if (!owner || !isControlFlowAncestor(candidate, owner)) return;
        diagnostics.push(
          diagnostic(
            context,
            candidate,
            this,
            "An Askr scope is created conditionally, so its render identity is unstable.",
            "Create the scope unconditionally and read it from the render-owned component.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

function dependencyNames(array: ts.ArrayLiteralExpression): Set<string> {
  const names = new Set<string>();
  for (const element of array.elements) {
    if (ts.isIdentifier(element)) names.add(element.text);
    if (ts.isCallExpression(element) && ts.isIdentifier(element.expression)) {
      names.add(element.expression.text);
    }
  }
  return names;
}

const exhaustiveDependenciesRule: AnalyzeRule = {
  id: "askr/exhaustive-dependencies",
  category: "correctness",
  severity: "warning",
  description: "Resource and stream dependency arrays must list directly read reactive values.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      if (
        !sourceFacts(sourceFile, context.checker).calls.some(
          (fact) => fact.name === "resource" || fact.name === "stream",
        )
      ) {
        continue;
      }
      const state = collectStateBindings(sourceFile, context.checker);
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name !== "resource" && name !== "stream") continue;
        const loader = node.arguments[0];
        const deps =
          name === "resource"
            ? node.arguments[1]
            : node.arguments[1] && ts.isObjectLiteralExpression(node.arguments[1])
              ? optionExpression(node.arguments[1], "deps")
              : node.arguments[1];
        if (
          !loader ||
          (!ts.isArrowFunction(loader) && !ts.isFunctionExpression(loader)) ||
          !deps ||
          !ts.isArrayLiteralExpression(deps) ||
          deps.elements.some(ts.isSpreadElement)
        ) {
          continue;
        }
        const declared = dependencyNames(deps);
        const missing = new Set<string>();
        const walk = (candidate: ts.Node): void => {
          if (candidate !== loader && ts.isFunctionLike(candidate)) return;
          if (
            ts.isCallExpression(candidate) &&
            ts.isIdentifier(candidate.expression) &&
            stateGetterSymbol(candidate.expression, state, context.checker) &&
            !declared.has(candidate.expression.text)
          ) {
            missing.add(candidate.expression.text);
          }
          ts.forEachChild(candidate, walk);
        };
        walk(loader.body);
        for (const name of [...missing].sort()) {
          diagnostics.push(
            diagnostic(
              context,
              loader,
              this,
              `${name}() is read by ${canonicalCallName(node.expression, bindings)}() but is missing from its dependency array.`,
              `Add ${name}() to the literal dependency array.`,
            ),
          );
        }
      }
    }
    return diagnostics;
  },
};

const forRowClosureCaptureRule: AnalyzeRule = {
  id: "askr/for-row-closure-capture",
  category: "correctness",
  severity: "warning",
  description: "For row renderers must not capture changing component reactive values.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      if (!sourceFacts(sourceFile, context.checker).jsx.some((fact) => fact.name === "For"))
        continue;
      const state = collectStateBindings(sourceFile, context.checker);
      const snapshots = new Set<ts.Symbol>();
      visit(sourceFile, (candidate) => {
        if (
          ts.isVariableDeclaration(candidate) &&
          ts.isIdentifier(candidate.name) &&
          candidate.initializer &&
          ts.isCallExpression(candidate.initializer) &&
          ts.isIdentifier(candidate.initializer.expression) &&
          stateGetterSymbol(candidate.initializer.expression, state, context.checker)
        ) {
          const symbol = context.checker.getSymbolAtLocation(candidate.name);
          if (symbol) snapshots.add(symbol);
        }
      });
      visit(sourceFile, (node) => {
        if (
          !ts.isJsxElement(node) ||
          canonicalJsxName(node.openingElement.tagName, bindings) !== "For"
        ) {
          return;
        }
        for (const child of node.children) {
          if (
            !ts.isJsxExpression(child) ||
            !child.expression ||
            (!ts.isArrowFunction(child.expression) && !ts.isFunctionExpression(child.expression))
          ) {
            continue;
          }
          const renderer = child.expression;
          const captured = new Set<string>();
          const walk = (candidate: ts.Node): void => {
            for (
              let current = candidate.parent;
              current && current !== renderer;
              current = current.parent
            ) {
              if (ts.isJsxAttribute(current)) return;
            }
            if (
              ts.isCallExpression(candidate) &&
              ts.isIdentifier(candidate.expression) &&
              stateGetterSymbol(candidate.expression, state, context.checker)
            ) {
              captured.add(candidate.expression.text);
            }
            if (snapshots.size > 0 && ts.isIdentifier(candidate)) {
              const symbol = context.checker.getSymbolAtLocation(candidate);
              if (
                symbol &&
                snapshots.has(symbol) &&
                !(
                  ts.isPropertyAccessExpression(candidate.parent) &&
                  candidate.parent.name === candidate
                )
              ) {
                captured.add(candidate.text);
              }
            }
            ts.forEachChild(candidate, walk);
          };
          walk(renderer.body);
          for (const name of [...captured].sort()) {
            diagnostics.push(
              diagnostic(
                context,
                renderer,
                this,
                `<For> row rendering captures reactive value '${name}' from its component closure.`,
                "Read changing values through row data, a selector predicate, or a function-valued JSX prop.",
              ),
            );
          }
        }
      });
    }
    return diagnostics;
  },
};

const RENDER_REQUIRED_CONCEPTS = new Set(["readScope", "getSignal", "routeData", "ErrorBoundary"]);
const NON_RENDER_SCHEDULERS = new Set([
  "setTimeout",
  "setInterval",
  "queueMicrotask",
  "requestAnimationFrame",
]);
const PROMISE_CONTINUATIONS = new Set(["then", "catch", "finally"]);

const PROMISE_FACTORIES = new Set(["all", "allSettled", "any", "race", "reject", "resolve", "try"]);

// The analysis program loads no lib files, so promises have no type to inspect.
// Recognize only what the source itself shows to be one.
function isPromiseTypeNode(type: ts.TypeNode | undefined, checker: ts.TypeChecker): boolean {
  if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return false;
  // An undeclared name resolves to no declarations; any declaration means a local type.
  return (
    (type.typeName.text === "Promise" || type.typeName.text === "PromiseLike") &&
    !checker.getSymbolAtLocation(type.typeName)?.declarations?.length
  );
}

function returnsPromise(callee: ts.Identifier, checker: ts.TypeChecker): boolean {
  let symbol = checker.getSymbolAtLocation(callee);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  if (!declaration) return false;
  let callable: ts.FunctionLikeDeclaration;
  if (ts.isFunctionDeclaration(declaration)) {
    callable = declaration;
  } else {
    if (
      !ts.isVariableDeclaration(declaration) ||
      !declaration.initializer ||
      !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
    )
      return false;
    const initializer = unwrapStaticExpression(declaration.initializer);
    if (!ts.isArrowFunction(initializer) && !ts.isFunctionExpression(initializer)) return false;
    callable = initializer;
  }
  if (callable.asteriskToken) return false;
  return (
    Boolean(ts.getCombinedModifierFlags(callable) & ts.ModifierFlags.Async) ||
    isPromiseTypeNode(callable.type, checker)
  );
}

function isPromiseValue(expression: ts.Expression, checker: ts.TypeChecker, depth = 0): boolean {
  if (depth > 8) return false;
  const value = unwrapStaticExpression(expression);
  if (ts.isNewExpression(value)) return isGlobalIdentifier(value.expression, "Promise", checker);
  if (ts.isCallExpression(value)) {
    if (value.expression.kind === ts.SyntaxKind.ImportKeyword) return true;
    const callee = unwrapStaticExpression(value.expression);
    if (ts.isPropertyAccessExpression(callee)) {
      if (PROMISE_CONTINUATIONS.has(callee.name.text))
        return isPromiseValue(callee.expression, checker, depth + 1);
      return (
        PROMISE_FACTORIES.has(callee.name.text) &&
        isGlobalIdentifier(callee.expression, "Promise", checker)
      );
    }
    return (
      isGlobalIdentifier(callee, "fetch", checker) ||
      (ts.isIdentifier(callee) && returnsPromise(callee, checker))
    );
  }
  if (!ts.isIdentifier(value)) return false;
  const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (
    !declaration ||
    !(ts.isVariableDeclaration(declaration) || ts.isParameter(declaration)) ||
    !ts.isIdentifier(declaration.name)
  )
    return false;
  if (declaration.type) return isPromiseTypeNode(declaration.type, checker);
  return (
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer !== undefined &&
    Boolean(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) &&
    isPromiseValue(declaration.initializer, checker, depth + 1)
  );
}

function nonRenderCallbackOwner(
  callback: ts.SignatureDeclaration,
  bindings: SourceBindings,
): boolean {
  const parent = callback.parent;
  if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
    const attribute = parent.parent;
    const element = attribute.parent.parent;
    return (
      ts.isJsxOpeningLikeElement(element) &&
      ts.isIdentifier(element.tagName) &&
      /^[a-z]/.test(element.tagName.text) &&
      ts.isIdentifier(attribute.name) &&
      /^on[A-Z]/.test(attribute.name.text)
    );
  }
  if (ts.isCallExpression(parent) && parent.arguments.some((argument) => argument === callback)) {
    const canonical = canonicalCallName(parent.expression, bindings);
    if (canonical === "task") return true;
    if (ts.isIdentifier(parent.expression)) {
      return (
        NON_RENDER_SCHEDULERS.has(parent.expression.text) &&
        (!bindings.checker ||
          isGlobalIdentifier(parent.expression, parent.expression.text, bindings.checker))
      );
    }
    if (ts.isPropertyAccessExpression(parent.expression)) {
      if (!PROMISE_CONTINUATIONS.has(parent.expression.name.text) || !bindings.checker)
        return false;
      return isPromiseValue(parent.expression.expression, bindings.checker);
    }
  }
  if (ts.isPropertyAssignment(parent) && parent.name.getText() === "body") {
    const options = parent.parent;
    const call = options.parent;
    return (
      ts.isObjectLiteralExpression(options) &&
      ts.isCallExpression(call) &&
      call.arguments.some((argument) => argument === options) &&
      canonicalCallName(call.expression, bindings) === "task"
    );
  }
  return false;
}

// The askr functions that register or render the callbacks passed to them.
const COMPONENT_CONSUMERS = new Set([
  "createIsland",
  "createIslands",
  "createSPA",
  "createStaticGen",
  "fallback",
  "hydrateSPA",
  "index",
  "layout",
  "page",
  "render",
  "renderRoute",
  "renderToStream",
  "renderToString",
  "renderToStringSync",
  "route",
]);

function returnsJsx(callback: ts.SignatureDeclaration): boolean {
  const isJsx = (expression: ts.Expression): boolean => {
    const value = unwrapStaticExpression(expression);
    if (ts.isConditionalExpression(value)) return isJsx(value.whenTrue) || isJsx(value.whenFalse);
    if (ts.isBinaryExpression(value)) return isJsx(value.right) || isJsx(value.left);
    return ts.isJsxElement(value) || ts.isJsxSelfClosingElement(value) || ts.isJsxFragment(value);
  };
  const body = (callback as ts.FunctionLikeDeclaration).body;
  if (!body) return false;
  if (!ts.isBlock(body)) return isJsx(body);
  const search = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isReturnStatement(node)) return node.expression !== undefined && isJsx(node.expression);
    return ts.forEachChild(node, search) ?? false;
  };
  return search(body);
}

// Whether a function, or a reference to one, is used as something to render.
function isRenderPosition(node: ts.Node, bindings: SourceBindings): boolean {
  let value = node;
  let parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name.text === "component";
  while (
    ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isConditionalExpression(parent) ||
    ts.isBinaryExpression(parent)
  ) {
    value = parent;
    parent = parent.parent;
  }
  if (ts.isPropertyAssignment(parent)) return parent.name.getText() === "component";
  if (ts.isCallExpression(parent) && parent.expression !== value) {
    const name = canonicalCallName(parent.expression, bindings);
    return name !== null && COMPONENT_CONSUMERS.has(name);
  }
  if (!ts.isJsxExpression(parent)) return false;
  const attribute = parent.parent;
  // An element's event listener is a handler, not something it renders.
  return !(
    ts.isJsxAttribute(attribute) &&
    /^on[A-Z]/.test(attribute.name.getText()) &&
    /^[a-z]/.test(attribute.parent.parent.tagName.getText())
  );
}

// A component gets its own render scope, so the handler or continuation it is
// written in says nothing about its body.
function startsRenderScope(callback: ts.SignatureDeclaration, bindings: SourceBindings): boolean {
  if (/^[A-Z]/.test(functionName(callback) ?? "") || returnsJsx(callback)) return true;
  if (ts.isMethodDeclaration(callback)) return callback.name.getText() === "component";
  if (isRenderPosition(callback, bindings)) return true;
  // A named function counts by how it is used, such as `component: view`.
  const name = functionName(callback);
  const checker = bindings.checker;
  if (!name || !checker) return false;
  const declared = ts.isFunctionDeclaration(callback) ? callback : callback.parent;
  const identifier = (declared as ts.NamedDeclaration).name;
  if (!identifier || !ts.isIdentifier(identifier)) return false;
  const symbol = checker.getSymbolAtLocation(identifier);
  return identifiersNamed(callback.getSourceFile(), name, checker).some(
    (use) =>
      use !== identifier &&
      isRenderPosition(use, bindings) &&
      (ts.isShorthandPropertyAssignment(use.parent)
        ? checker.getShorthandAssignmentValueSymbol(use.parent)
        : checker.getSymbolAtLocation(use)) === symbol,
  );
}

function isResourceLoader(callback: ts.SignatureDeclaration, bindings: SourceBindings): boolean {
  const parent = callback.parent;
  return (
    ts.isCallExpression(parent) &&
    (parent.arguments[0] === callback || parent.arguments[1] === callback) &&
    canonicalCallName(parent.expression, bindings) === "resource"
  );
}

const renderScopeRequiredRule: AnalyzeRule = {
  id: "askr/render-scope-required",
  category: "correctness",
  severity: "error",
  description: "Render-scoped APIs cannot be created in callbacks that execute outside rendering.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      if (
        !sourceFacts(sourceFile, context.checker).calls.some(
          (fact) =>
            RENDER_REQUIRED_CONCEPTS.has(fact.name) || RENDER_SCOPED_CONCEPTS.has(fact.name),
        )
      ) {
        continue;
      }
      visit(sourceFile, (node) => {
        if (!ts.isCallExpression(node)) return;
        const name = canonicalCallName(node.expression, bindings);
        if (!name || (!RENDER_REQUIRED_CONCEPTS.has(name) && !RENDER_SCOPED_CONCEPTS.has(name))) {
          return;
        }
        const required = RENDER_REQUIRED_CONCEPTS.has(name);
        const owner = containingFunction(node);
        if (!owner) {
          if (!required) return;
          diagnostics.push(
            diagnostic(
              context,
              node.expression,
              this,
              `${name}() requires an active render scope and cannot be called at module scope.`,
              `Move ${name}() into component rendering.`,
            ),
          );
          return;
        }

        for (let current: ts.Node | undefined = owner; current; current = current.parent) {
          if (!ts.isFunctionLike(current)) continue;
          if (nonRenderCallbackOwner(current, bindings)) {
            diagnostics.push(
              diagnostic(
                context,
                node.expression,
                this,
                `${name}() is called in a callback that is statically outside component rendering.`,
                `Read ${name}() during component render and use its value from the callback.`,
              ),
            );
            return;
          }
          if (name === "readScope" && isResourceLoader(current, bindings)) return;
          if (startsRenderScope(current, bindings)) return;
        }
      });
    }
    return diagnostics;
  },
};

const stableModuleIdentityRule: AnalyzeRule = {
  id: "askr/stable-module-identity",
  category: "correctness",
  severity: "error",
  description: "Lazy modules and scopes must have stable identity across renders.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name !== "lazy" && name !== "defineScope") continue;
        const owner = nearestComponent(node);
        if (!owner || isInsideNestedFunction(node, owner)) continue;
        diagnostics.push(
          diagnostic(
            context,
            node.expression,
            this,
            `${name}() is created during component rendering and receives a new identity each render.`,
            `Move ${name}() to module scope.`,
          ),
        );
      }
    }
    return diagnostics;
  },
};

const queryKeyContractRule: AnalyzeRule = {
  id: "askr/query-key-contract",
  category: "correctness",
  severity: "error",
  description: "Query keys and scopes must be deterministic and serializable.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      if (
        !sourceFacts(sourceFile, context.checker).calls.some(
          (fact) => fact.name === "createQuery" || fact.name === "queryScope",
        )
      ) {
        continue;
      }
      for (const call of sourceFacts(sourceFile, context.checker).allCalls) {
        const name = canonicalCallName(call.expression, bindings);
        let expression: ts.Expression | undefined;
        if (name === "createQuery") {
          const options = call.arguments[0];
          if (options && ts.isObjectLiteralExpression(options))
            expression = optionExpression(options, "key");
        } else if (name === "queryScope") {
          expression = call.arguments[0];
        } else {
          continue;
        }
        if (!expression) continue;
        let invalid: ts.Node | null = null;
        const walk = (node: ts.Node): void => {
          if (invalid) return;
          if (
            ts.isCallExpression(node) &&
            ((ts.isPropertyAccessExpression(node.expression) &&
              ((node.expression.name.text === "random" &&
                isGlobalIdentifier(node.expression.expression, "Math", context.checker)) ||
                (node.expression.name.text === "now" &&
                  isGlobalIdentifier(node.expression.expression, "Date", context.checker)) ||
                (node.expression.name.text === "randomUUID" &&
                  isGlobalIdentifier(node.expression.expression, "crypto", context.checker)))) ||
              isGlobalIdentifier(node.expression, "Symbol", context.checker))
          ) {
            invalid = node;
            return;
          }
          ts.forEachChild(node, walk);
        };
        const key = unwrapStaticExpression(expression);
        if (ts.isArrowFunction(key) || ts.isFunctionExpression(key)) {
          if (ts.isBlock(key.body)) {
            const collectReturns = (node: ts.Node): void => {
              if (ts.isFunctionLike(node)) return;
              if (ts.isReturnStatement(node) && node.expression) walk(node.expression);
              else ts.forEachChild(node, collectReturns);
            };
            collectReturns(key.body);
          } else {
            walk(key.body);
          }
        } else {
          walk(key);
        }
        if (!invalid) continue;
        diagnostics.push(
          diagnostic(
            context,
            invalid,
            this,
            `${name}() contains a directly provable nondeterministic or Symbol key part.`,
            "Use stable serializable primitives derived from route, props, or state.",
          ),
        );
      }
    }
    return diagnostics;
  },
};

const routeScopeStructureRule: AnalyzeRule = {
  id: "askr/route-scope-structure",
  category: "correctness",
  severity: "error",
  description: "Nested page route scopes must have one index and relative child routes.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    const seen = new Set<string>();
    const visitedCalls = new Set<ts.CallExpression>();
    const rootCalls = new Set<ts.CallExpression>();
    const absoluteChildren = new Map<ts.CallExpression, ts.StringLiteral>();
    const reportOnce = (node: ts.Node, kind: string, create: () => AnalyzeDiagnostic): void => {
      const sourceFile = node.getSourceFile();
      const key = `${sourceFile.fileName}:${node.getStart(sourceFile)}:${kind}`;
      if (seen.has(key)) return;
      seen.add(key);
      diagnostics.push(create());
    };

    const inspect: RouteDefinitionCallVisitor = (call, name, scope) => {
      visitedCalls.add(call);
      if (!scope.page) {
        rootCalls.add(call);
        return;
      }
      if (name === "page") {
        reportOnce(call, "nested-page", () =>
          diagnostic(
            context,
            call.expression,
            this,
            "page() cannot be nested inside another page().",
            "Use route() for child leaves or group() for inherited behavior in the page scope.",
          ),
        );
        return;
      }
      if (name === "index") {
        scope.page.indexCount += 1;
        if (scope.page.indexCount > 1) {
          reportOnce(call, "multiple-index", () =>
            diagnostic(
              context,
              call.expression,
              this,
              "A page scope declares more than one index route.",
              "Keep exactly one index() declaration in a page scope.",
            ),
          );
        }
        return;
      }
      if (name !== "route") return;
      const routePath = call.arguments[0];
      if (
        !routePath ||
        !ts.isStringLiteral(routePath) ||
        !routePath.text.startsWith("/") ||
        routePath.text.length <= 1
      ) {
        return;
      }
      absoluteChildren.set(call, routePath);
    };

    walkRouteDefinitions(context, inspect);
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name !== "page" || visitedCalls.has(node)) continue;
        const callback = routeDefinitionCallback(node, "page", context);
        if (!callback) continue;
        const literal = node.arguments[0];
        const pathPrefix =
          literal && ts.isStringLiteral(literal) ? analyzedPagePrefix(literal.text) : null;
        walkRouteDefinition(context, callback, { page: { pathPrefix, indexCount: 0 } }, inspect);
      }
    }
    for (const [call, routePath] of absoluteChildren) {
      const sourceFile = routePath.getSourceFile();
      const replacement = normalizeRouteLiteral(routePath.text.replace(/^\/+/, ""));
      const proven = !rootCalls.has(call) && routeScopeProof(call, context) === "page";
      diagnostics.push(
        diagnostic(
          context,
          routePath,
          this,
          `Child route '${routePath.text}' is absolute inside a page scope.`,
          `Use the relative child path '${replacement}'.`,
          proven && replacement
            ? {
                description: "Strip the leading slash from a proven child route",
                filePath: sourceFile.fileName,
                expectedContent: sourceFile.text,
                start: routePath.getStart(sourceFile),
                end: routePath.getEnd(),
                replacement: JSON.stringify(replacement),
              }
            : undefined,
        ),
      );
    }
    return diagnostics;
  },
};

const IMPORT_SUBPATHS: Readonly<Record<string, string>> = {
  ActionForm: "actions",
  action: "actions",
  defineAction: "actions",
  createSPA: "boot",
  hydrateSPA: "boot",
  createIsland: "boot",
  createIslands: "boot",
  Case: "control",
  CaseProps: "control",
  For: "control",
  ForGetterProps: "control",
  ForProps: "control",
  Match: "control",
  MatchProps: "control",
  Show: "control",
  ShowProps: "control",
  createDataRuntime: "data",
  createQuery: "data",
  createQueryCollection: "data",
  createMutation: "data",
  createQueryPrefetchContext: "data",
  DataRuntime: "data",
  DataRuntimeOptions: "data",
  defineQuery: "data",
  defineServerQueries: "data",
  dehydrateDataRuntime: "data",
  getDefaultDataRuntime: "data",
  hydrateDataRuntime: "data",
  invalidate: "data",
  invalidateOnInterval: "data",
  InvalidateOnIntervalOptions: "data",
  InvalidateOptions: "data",
  Mutation: "data",
  MutationOptions: "data",
  prefetchQuery: "data",
  Query: "data",
  QueryCollection: "data",
  QueryCollectionEntry: "data",
  QueryCollectionKey: "data",
  QueryCollectionOptions: "data",
  QueryConsistency: "data",
  QueryDefinition: "data",
  QueryKeyPart: "data",
  QueryPrefetchContext: "data",
  queryScope: "data",
  QueryScope: "data",
  QueryStaleReason: "data",
  serveQuery: "data",
  ServerQueryEntry: "data",
  ServerQueryHandler: "data",
  ServerQueryRegistry: "data",
  route: "router",
  page: "router",
  index: "router",
  group: "router",
  fallback: "router",
  lazy: "router",
  createRouteRegistry: "router",
  resource: "resources",
  task: "resources",
  timer: "resources",
  stream: "resources",
  on: "resources",
  onRouteChange: "router",
  renderToString: "ssr",
  renderToStream: "ssr",
  createStaticGen: "ssg",
};

const importSubpathRule: AnalyzeRule = {
  id: "askr/import-subpath",
  category: "configuration",
  severity: "error",
  description: "Askr APIs must be imported from their public owning subpath.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      for (const statement of sourceFile.statements) {
        if (
          !ts.isImportDeclaration(statement) ||
          !ts.isStringLiteral(statement.moduleSpecifier) ||
          statement.moduleSpecifier.text !== "@askrjs/askr" ||
          !statement.importClause?.namedBindings ||
          !ts.isNamedImports(statement.importClause.namedBindings)
        ) {
          continue;
        }
        const elements = statement.importClause.namedBindings.elements;
        const misplaced = elements.filter(
          (element) => IMPORT_SUBPATHS[element.propertyName?.text ?? element.name.text],
        );
        if (misplaced.length === 0) continue;
        const valid = elements.filter((element) => !misplaced.includes(element));
        const groups = new Map<string, ts.ImportSpecifier[]>();
        for (const element of misplaced) {
          const imported = element.propertyName?.text ?? element.name.text;
          const subpath = IMPORT_SUBPATHS[imported];
          const list = groups.get(subpath) ?? [];
          list.push(element);
          groups.set(subpath, list);
        }
        const clauseType = statement.importClause.isTypeOnly ? "type " : "";
        const lines: string[] = [];
        const rootBindings = [
          statement.importClause.name?.getText(sourceFile),
          valid.length > 0
            ? `{ ${valid.map((entry) => entry.getText(sourceFile)).join(", ")} }`
            : null,
        ].filter(Boolean);
        if (rootBindings.length > 0) {
          lines.push(`import ${clauseType}${rootBindings.join(", ")} from "@askrjs/askr";`);
        }
        for (const [subpath, entries] of [...groups].sort(([left], [right]) =>
          left.localeCompare(right),
        )) {
          lines.push(
            `import ${clauseType}{ ${entries.map((entry) => entry.getText(sourceFile)).join(", ")} } from "@askrjs/askr/${subpath}";`,
          );
        }
        diagnostics.push(
          diagnostic(
            context,
            misplaced[0],
            this,
            `Root import contains ${misplaced.length} API specifier${misplaced.length === 1 ? "" : "s"} owned by public subpaths.`,
            "Import each API from its documented public subpath.",
            statement.attributes || /\/[/*]/.test(statement.getText(sourceFile))
              ? undefined
              : {
                  description: "Split misplaced Askr root imports by public subpath",
                  filePath: sourceFile.fileName,
                  expectedContent: sourceFile.text,
                  start: statement.getStart(sourceFile),
                  end: statement.getEnd(),
                  replacement: lines.join(lineEnding(sourceFile.text)),
                },
          ),
        );
      }
    }
    return diagnostics;
  },
};

function literalJsxString(
  attribute: ts.JsxAttribute | ts.JsxSpreadAttribute | undefined,
): string | null {
  if (!attribute || !ts.isJsxAttribute(attribute) || !attribute.initializer) return null;
  if (ts.isStringLiteral(attribute.initializer)) return attribute.initializer.text;
  const expression = jsxExpression(attribute);
  return expression && ts.isStringLiteralLike(expression) ? expression.text : null;
}

function unwrapStaticExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function routeReferencePath(
  expression: ts.Expression,
  context: WorkspaceAnalysisContext,
  routePaths: ReadonlyMap<ts.CallExpression, string>,
): string | null {
  const candidate = unwrapStaticExpression(expression);
  if (ts.isCallExpression(candidate)) return routePaths.get(candidate) ?? null;
  if (!ts.isIdentifier(candidate) && !ts.isPropertyAccessExpression(candidate)) return null;
  const symbolNode = ts.isPropertyAccessExpression(candidate) ? candidate.name : candidate;
  const localSymbol = context.checker.getSymbolAtLocation(symbolNode);
  let symbol = localSymbol;
  if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    symbol = context.checker.getAliasedSymbol(symbol);
  }
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
    const initializer = unwrapStaticExpression(declaration.initializer);
    if (ts.isCallExpression(initializer)) return routePaths.get(initializer) ?? null;
  }

  if (!ts.isIdentifier(candidate)) return null;
  const importSpecifier = localSymbol?.declarations?.find(ts.isImportSpecifier);
  if (!importSpecifier) return null;
  let importDeclaration: ts.Node = importSpecifier;
  while (importDeclaration.parent && !ts.isImportDeclaration(importDeclaration)) {
    importDeclaration = importDeclaration.parent;
  }
  if (
    !ts.isImportDeclaration(importDeclaration) ||
    !ts.isStringLiteral(importDeclaration.moduleSpecifier) ||
    !importDeclaration.moduleSpecifier.text.startsWith(".")
  ) {
    return null;
  }
  const modulePath = path.resolve(
    path.dirname(importDeclaration.getSourceFile().fileName),
    importDeclaration.moduleSpecifier.text,
  );
  const sourceStem = (filePath: string): string => {
    const stem = filePath.replace(/\\/g, "/").replace(/\.[cm]?[jt]sx?$/, "");
    return process.platform === "win32" ? stem.toLowerCase() : stem;
  };
  const target = context.sourceFiles.find((sourceFile) => {
    const stem = sourceStem(sourceFile.fileName);
    const expected = sourceStem(modulePath);
    return stem === expected || stem === `${expected}/index`;
  });
  if (!target) return null;
  const importedName = importSpecifier.propertyName?.text ?? importSpecifier.name.text;
  let pathname: string | null = null;
  visit(
    target,
    (node) => {
      if (
        pathname !== null ||
        !ts.isVariableDeclaration(node) ||
        !ts.isIdentifier(node.name) ||
        node.name.text !== importedName ||
        !node.initializer ||
        containingFunction(node)
      ) {
        return;
      }
      const initializer = unwrapStaticExpression(node.initializer);
      if (ts.isCallExpression(initializer)) pathname = routePaths.get(initializer) ?? null;
    },
    context.checker,
  );
  return pathname;
}

function staticObjectKeys(object: ts.ObjectLiteralExpression): Set<string> | null {
  const keys = new Set<string>();
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) return null;
    if (
      !ts.isPropertyAssignment(property) &&
      !ts.isShorthandPropertyAssignment(property) &&
      !ts.isMethodDeclaration(property)
    ) {
      return null;
    }
    if (ts.isComputedPropertyName(property.name)) return null;
    if (
      !ts.isIdentifier(property.name) &&
      !ts.isStringLiteralLike(property.name) &&
      !ts.isNumericLiteral(property.name)
    ) {
      return null;
    }
    keys.add(property.name.text);
  }
  return keys;
}

function routeParameterNames(pathname: string): string[] {
  const names = new Set<string>();
  for (const segment of pathname.split("/")) {
    if (!segment.startsWith("{") || !segment.endsWith("}")) continue;
    const raw = segment.slice(1, -1).trim();
    const name = (raw.startsWith("*") ? raw.slice(1) : raw).trim();
    if (name) names.add(name);
  }
  return [...names];
}

const linkContractRule: AnalyzeRule = {
  id: "askr/link-contract",
  category: "correctness",
  severity: "error",
  description: "Link destinations must be unambiguous and use runtime-safe schemes.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    const unsafe = /^(?:javascript|data|vbscript):/i;
    const routePaths = new Map<ts.CallExpression, string>();
    for (const sourceFile of context.sourceFiles) {
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name !== "route" && name !== "page") continue;
        const literal = node.arguments[0];
        if (!literal || !ts.isStringLiteral(literal)) continue;
        const pathname = literal.text.startsWith("/")
          ? normalizeRoutePrefix(literal.text)
          : name === "page"
            ? analyzedPagePrefix(literal.text)
            : null;
        if (pathname) routePaths.set(node, pathname);
      }
    }
    walkRouteDefinitions(context, (call, name, scope) => {
      const pathname = analyzedRoutePath(call, name, scope);
      if (pathname) routePaths.set(call, pathname);
    });

    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      if (!sourceFacts(sourceFile, context.checker).jsx.some((fact) => fact.name === "Link"))
        continue;
      visit(sourceFile, (node) => {
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
        if (canonicalJsxName(node.tagName, bindings) !== "Link") return;
        const attributes = jsxAttributes(node);
        if (hasJsxSpreadAttribute(node)) return;
        const destinationAttribute = (name: string) => {
          const attribute = attributes.get(name);
          const expression = jsxExpression(attribute);
          return expression && isGlobalIdentifier(expression, "undefined", context.checker)
            ? undefined
            : attribute;
        };
        const to = destinationAttribute("to");
        const href = destinationAttribute("href");
        if (!to && !href) {
          diagnostics.push(
            diagnostic(context, node.tagName, this, "<Link> requires a to or href destination."),
          );
        } else if (to && href) {
          diagnostics.push(
            diagnostic(context, node.tagName, this, "<Link> cannot specify both to and href."),
          );
        }
        const destination = literalJsxString(href ?? to);
        if (destination && unsafe.test(destination.trim())) {
          diagnostics.push(
            diagnostic(
              context,
              href ?? to ?? node.tagName,
              this,
              `<Link> uses the unsafe '${destination.split(":")[0]}:' URL scheme.`,
              "Use http, https, mailto, tel, sms, a relative URL, or a route reference.",
            ),
          );
        }
        const rawToExpression = jsxExpression(to);
        if (!rawToExpression) return;
        const toExpression = unwrapStaticExpression(rawToExpression);
        if (!ts.isCallExpression(toExpression)) return;
        if (canonicalCallName(toExpression.expression, bindings) !== "to") return;
        const rawParams = toExpression.arguments[1];
        if (!rawParams) return;
        const params = unwrapStaticExpression(rawParams);
        if (!ts.isObjectLiteralExpression(params)) return;
        const keys = staticObjectKeys(params);
        if (!keys) return;
        const routeExpression = toExpression.arguments[0];
        if (!routeExpression) return;
        const pathname = routeReferencePath(routeExpression, context, routePaths);
        if (!pathname) return;
        for (const parameter of routeParameterNames(pathname)) {
          if (keys.has(parameter)) continue;
          diagnostics.push(
            diagnostic(
              context,
              params,
              this,
              `Link destination is missing route parameter "${parameter}".`,
              `Pass '${parameter}' in the static to() parameter object.`,
            ),
          );
        }
      });
    }
    return diagnostics;
  },
};

export const THEMED_FLOATING_LAYER_SLOTS = {
  AlertDialogOverlay: "dialog-overlay",
  AlertDialogContent: "dialog-content",
  DialogOverlay: "dialog-overlay",
  DialogContent: "dialog-content",
  DropdownContent: "dropdown-content",
  HoverCardContent: "hover-card-content",
  MenuContent: "menu-content",
  MenubarContent: "menubar-content",
  MenubarSubContent: "menubar-content",
  PopoverContent: "popover-content",
  SelectContent: "select-content",
  TooltipContent: "tooltip-content",
} as const;

const noSlotStyleOverrideRule: AnalyzeRule = {
  id: "askr/no-slot-style-override",
  category: "correctness",
  severity: "error",
  description: "Themed floating layers must use their shipped slot styling.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
        if (hasJsxSpreadAttribute(node)) return;
        const component = canonicalJsxName(node.tagName, bindings);
        if (!component || !(component in THEMED_FLOATING_LAYER_SLOTS)) return;
        const attributes = jsxAttributes(node);
        const classAttribute = attributes.get("class") ?? attributes.get("className");
        if (!hasNonEmptyJsxAttribute(classAttribute)) return;
        const slot =
          THEMED_FLOATING_LAYER_SLOTS[component as keyof typeof THEMED_FLOATING_LAYER_SLOTS];
        diagnostics.push(
          diagnostic(
            context,
            classAttribute ?? node.tagName,
            this,
            `<${component}> received a class prop; this component is already fully styled via [data-slot="${slot}"] and isn't meant to be restyled per call site.`,
            "Customize the owning theme tokens, such as --ak-color-backdrop, --ak-radius-xl, or --ak-shadow-lg, instead of passing a class.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

export const BLOCK_LAYOUT_AUTHORITY_COMPONENTS = ["Block"] as const;
const BLOCK_LAYOUT_AUTHORITY_NAMES = new Set<string>(BLOCK_LAYOUT_AUTHORITY_COMPONENTS);
const BLOCK_FLEX_LAYOUT_PROPS = ["direction", "align", "justify", "gap", "wrap"] as const;

const blockLayoutAuthorityConflictRule: AnalyzeRule = {
  id: "askr/block-layout-authority-conflict",
  category: "correctness",
  severity: "warning",
  description: "Block should have one deliberate flex-layout authority.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const bindings = sourceBindings(sourceFile, context.checker);
      visit(sourceFile, (node) => {
        if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
        if (hasJsxSpreadAttribute(node)) return;
        const component = canonicalJsxName(node.tagName, bindings);
        if (!component || !BLOCK_LAYOUT_AUTHORITY_NAMES.has(component)) return;
        const attributes = jsxAttributes(node);
        const classAttribute = attributes.get("class") ?? attributes.get("className");
        if (!hasNonEmptyJsxAttribute(classAttribute)) return;
        const layoutProps = BLOCK_FLEX_LAYOUT_PROPS.filter((name) => attributes.has(name));
        if (layoutProps.length === 0) return;
        const classProp = attributes.has("class") ? "class" : "className";
        diagnostics.push(
          diagnostic(
            context,
            classAttribute ?? node.tagName,
            this,
            `<${component}> combines a CSS ${classProp} with layout props (${layoutProps.join(", ")}) on the same element; verify they agree, or drop one.`,
            "Pick one flex-layout authority: prefer the shared class when it is reused without props, or prefer Block props when the class is local and single-use.",
          ),
        );
      });
    }
    return diagnostics;
  },
};

function packageName(manifest: Record<string, unknown>): string {
  return typeof manifest.name === "string" ? manifest.name : "";
}

function isStyleOverrideName(node: ts.Node): boolean {
  const call = node.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== node) return false;
  const method = call.expression;
  return (
    ts.isPropertyAccessExpression(method) &&
    (method.name.text === "setProperty" || method.name.text === "removeProperty") &&
    ts.isPropertyAccessExpression(method.expression) &&
    method.expression.name.text === "style"
  );
}

const FRAGMENT_ATTRIBUTES = new Set([
  "action",
  "formAction",
  "href",
  "src",
  "xlink:href",
  "xlinkHref",
]);
const FRAGMENT_PROPERTIES = new Set(["hash", "href", "url", "xlink:href", "xlinkHref"]);
const NAVIGATION_PROPERTIES = new Set(["hash", "href", "params", "replace", "search"]);
const FRAGMENT_NAME_ENDINGS = new Set(
  "anchor fragment href id link selector target url".split(" "),
);
const COLOR_WORDS = new Set(
  "accent background bg border brand color colour fg fill foreground gradient hex paint palette shade shadow stroke swatch theme tint".split(
    " ",
  ),
);
const SELECTOR_METHODS = new Set(["closest", "matches", "querySelector", "querySelectorAll"]);

function memberName(node: ts.Node): string | null {
  if (ts.isIdentifier(node)) return node.text;
  return ts.isPropertyAccessExpression(node) ? node.name.text : null;
}

// Whether a variable or property that holds `text` is named for a URL fragment.
function namesFragment(node: ts.Node, text: string): boolean {
  // `location.hash` and `link.href` are platform properties, not just names.
  if (ts.isPropertyAccessExpression(node) && /^(?:hash|href)$/.test(node.name.text)) return true;
  const name = memberName(node);
  if (name === null) return false;
  const words = name.split(/_|(?<=[a-z0-9])(?=[A-Z])/).map((word) => word.toLowerCase());
  if (name.toLowerCase() === "hash") return true;
  if (words.some((word) => COLOR_WORDS.has(word))) return false;
  if (FRAGMENT_NAME_ENDINGS.has(words.at(-1)!)) return true;
  // Six or eight digits are a colour in anything else named for a hash.
  return text.length <= 5 && words.includes("hash");
}

function isLinkAttribute(attribute: ts.JsxAttributeLike): boolean {
  return /(?:^a|Link)$/.test(attribute.parent.parent.tagName.getText());
}

// Whether an object literal describes where to navigate.
function isNavigationTarget(object: ts.ObjectLiteralExpression): boolean {
  if (
    object.properties.some(
      (property) => property.name && NAVIGATION_PROPERTIES.has(property.name.getText()),
    )
  )
    return true;
  const parent = object.parent;
  if (ts.isCallExpression(parent)) return memberName(parent.expression) === "navigate";
  if (ts.isJsxSpreadAttribute(parent)) return isLinkAttribute(parent);
  return (
    ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent) && isLinkAttribute(parent.parent)
  );
}

function isFragmentArgument(
  call: ts.CallExpression | ts.NewExpression,
  value: ts.Node,
  text: string,
): boolean {
  const args: readonly ts.Expression[] = call.arguments ?? [];
  const index = args.indexOf(value as ts.Expression);
  const name = memberName(call.expression);
  if (ts.isNewExpression(call)) return index === 0 && name === "URL";
  const owner = ts.isPropertyAccessExpression(call.expression)
    ? call.expression.expression
    : undefined;
  if (name === "navigate" || name === "redirect") return index === 0;
  if (name === "pushState" || name === "replaceState") return index === 2;
  if (name === "setAttribute") {
    return index === 1 && FRAGMENT_ATTRIBUTES.has(literalString(args[0]!) ?? "");
  }
  if (index !== 0 || !owner) return false;
  if (SELECTOR_METHODS.has(name ?? "")) return true;
  if (name === "assign" || name === "replace") return memberName(owner) === "location";
  return (name === "startsWith" || name === "endsWith") && namesFragment(owner, text);
}

// "#add" and "#feed" are also hex colors. Where a string is used tells them apart.
function isUrlFragmentUse(node: ts.Node, text: string): boolean {
  let value = node;
  let parent = node.parent;
  while (
    ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    (ts.isConditionalExpression(parent) && parent.condition !== value) ||
    (ts.isBinaryExpression(parent) &&
      (parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken))
  ) {
    value = parent;
    parent = parent.parent;
  }
  if (ts.isJsxExpression(parent)) {
    value = parent;
    parent = parent.parent;
  }
  if (ts.isJsxAttribute(parent)) {
    const name = parent.name.getText();
    if (FRAGMENT_ATTRIBUTES.has(name)) return true;
    // `to` is also a gradient or animation end; only links make it a destination.
    return name === "to" && isLinkAttribute(parent);
  }
  if (ts.isPropertyAssignment(parent) && parent.initializer === value) {
    if (!ts.isIdentifier(parent.name) && !ts.isStringLiteral(parent.name)) return false;
    const property = parent.name.text;
    if (FRAGMENT_PROPERTIES.has(property)) return true;
    return (property === "to" || property === "via") && isNavigationTarget(parent.parent);
  }
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isPropertyDeclaration(parent)) &&
    parent.initializer === value
  )
    return namesFragment(parent.name, text);
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    if (operator === ts.SyntaxKind.EqualsToken) {
      return parent.right === value && namesFragment(parent.left, text);
    }
    if (
      operator === ts.SyntaxKind.EqualsEqualsToken ||
      operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      operator === ts.SyntaxKind.ExclamationEqualsToken ||
      operator === ts.SyntaxKind.ExclamationEqualsEqualsToken
    )
      return namesFragment(parent.left === value ? parent.right : parent.left, text);
    return false;
  }
  if (ts.isCaseClause(parent)) return namesFragment(parent.parent.parent.expression, text);
  return (
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    isFragmentArgument(parent, value, text)
  );
}

const hardcodedThemeTokenRule: AnalyzeRule = {
  id: "askr/no-hardcoded-theme-token",
  category: "correctness",
  severity: "warning",
  description: "Runtime UI literals should use semantic theme styling.",
  analyze(context) {
    const workspacePackage = packageName(context.workspace.manifest);
    const ownsThemeTokens = workspacePackage === "@askrjs/themes";
    const mayHardcodeColors = ["@askrjs/askr", "@askrjs/themes"].includes(workspacePackage);
    const diagnostics: AnalyzeDiagnostic[] = [];
    const color = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?)\([^)]*\))$/i;
    for (const sourceFile of context.sourceFiles) {
      const isTest = isTestSourcePath(workspaceRelativeFile(context, sourceFile.fileName));
      const checkColors = !mayHardcodeColors && !isTest;
      const checkTokens = !ownsThemeTokens && sourceFile.text.includes("--ak-");
      if (!checkColors && !checkTokens) continue;
      visit(sourceFile, (node) => {
        const text = runtimeLiteralText(node);
        if (text === null) return;
        if (checkTokens && /--ak-[a-z0-9_][\w-]*/i.test(text.replace(/`[^`]*`/g, ""))) {
          // Tests can vary a CSS custom property to verify that the UI responds to it.
          if (isTest && isStyleOverrideName(node)) return;
          diagnostics.push(
            diagnostic(
              context,
              node,
              this,
              "Runtime code names an Askr theme token directly; use a semantic class or data-* attribute instead.",
              "Move the token mapping to theme CSS and select it through a semantic class or data-* attribute.",
            ),
          );
        } else if (
          checkColors &&
          color.test(text.trim()) &&
          !(text.startsWith("#") && isUrlFragmentUse(node, text))
        ) {
          diagnostics.push(
            diagnostic(
              context,
              node,
              this,
              `Runtime UI literal '${text}' hardcodes a color instead of a theme token.`,
              "Use a semantic prop, theme variable, or design-system class.",
            ),
          );
        }
      });
    }
    return diagnostics;
  },
};

function readsFetchedValue(
  expression: ts.Expression,
  callback: ResourceLoader,
  checker: ts.TypeChecker,
  seen = new Set<ts.Node>(),
): boolean {
  const value = unwrapStaticExpression(expression);
  if (seen.has(value) || seen.size >= 8) return false;
  seen.add(value);
  if (ts.isAwaitExpression(value))
    return readsFetchedValue(value.expression, callback, checker, seen);
  if (ts.isCallExpression(value)) {
    if (containingFunction(value) === callback && cancellationRequestInput(value, checker))
      return true;
    const member = value.expression;
    return (
      ts.isPropertyAccessExpression(member) &&
      ["json", "text", "blob", "arrayBuffer", "formData", "then"].includes(member.name.text) &&
      readsFetchedValue(member.expression, callback, checker, seen)
    );
  }
  if (ts.isPropertyAccessExpression(value))
    return readsFetchedValue(value.expression, callback, checker, seen);
  const initial = cancellationConstInitializer(value, checker);
  return initial !== undefined && readsFetchedValue(initial, callback, checker, seen);
}

const noEffectDataLoadingRule: AnalyzeRule = {
  id: "askr/no-effect-data-loading",
  category: "correctness",
  severity: "warning",
  description: "Fetch-to-state data loading should use resource rather than task effects.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      if (!sourceFacts(sourceFile, context.checker).calls.some((fact) => fact.name === "task"))
        continue;
      const state = collectStateBindings(sourceFile, context.checker);
      for (const { node, name } of sourceFacts(sourceFile, context.checker).calls) {
        if (name !== "task") continue;
        const callback = node.arguments[0];
        if (!callback || (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))) {
          continue;
        }
        let writesState = false;
        const walk = (candidate: ts.Node): void => {
          if (writesState || ts.isFunctionLike(candidate)) return;
          if (
            ts.isCallExpression(candidate) &&
            ts.isIdentifier(candidate.expression) &&
            stateSetterSymbol(candidate.expression, state, context.checker) &&
            candidate.arguments[0] &&
            readsFetchedValue(candidate.arguments[0], callback, context.checker)
          ) {
            writesState = true;
          }
          ts.forEachChild(candidate, walk);
        };
        walk(callback.body);
        if (!writesState) continue;
        diagnostics.push(
          diagnostic(
            context,
            callback,
            this,
            "task() fetches data and writes it into same-component state.",
            "Use resource() so cancellation, dependencies, loading, and errors are lifecycle-owned.",
          ),
        );
      }
    }
    return diagnostics;
  },
};

const testingContractRule: AnalyzeRule = {
  id: "askr/testing-contract",
  category: "correctness",
  severity: "error",
  description: "Canonical test dispatches must be synchronously flushed before assertions.",
  analyze(context) {
    const diagnostics: AnalyzeDiagnostic[] = [];
    for (const sourceFile of context.sourceFiles) {
      const checker = context.checker;
      const module = /^@askrjs\/askr\/testing$/;
      if (!sourceFacts(sourceFile, checker).calls.some(({ name }) => name === "dispatch")) continue;
      visit(sourceFile, (node) => {
        if (!ts.isBlock(node)) return;
        let pending: ts.CallExpression | null = null;
        for (const statement of node.statements) {
          const inspect = (candidate: ts.Node): void => {
            if (ts.isFunctionLike(candidate) || ts.isBlock(candidate)) return;
            ts.forEachChild(candidate, inspect);
            if (!ts.isCallExpression(candidate)) return;
            const callee = candidate.expression;
            const imported = cancellationImportName(callee, checker, module);
            if (imported === "dispatch") pending = candidate;
            else if (
              imported === "flush" ||
              (ts.isPropertyAccessExpression(callee) && callee.name.text === "flush")
            )
              pending = null;
            else if (
              pending &&
              ts.isIdentifier(callee) &&
              ["expect", "assert"].includes(callee.text)
            ) {
              diagnostics.push(
                diagnostic(
                  context,
                  pending,
                  this,
                  "dispatch() reaches an assertion without a synchronous flush().",
                  "Call flush() or result.flush() before the next assertion.",
                ),
              );
              pending = null;
            }
          };
          inspect(statement);
        }
      });
    }
    return diagnostics;
  },
};

export const ANALYZE_RULES: readonly AnalyzeRule[] = [
  parseErrorRule,
  stableControlBoundaryRule,
  stableRenderRule,
  renderScopeRequiredRule,
  exhaustiveDependenciesRule,
  forRowClosureCaptureRule,
  stableModuleIdentityRule,
  queryKeyContractRule,
  stateAccessRule,
  stateRenderWriteRule,
  resourceCancellationRule,
  stableDependenciesRule,
  lifecycleContractRule,
  streamContractRule,
  dataContractRule,
  linkContractRule,
  invalidationContractRule,
  forContractRule,
  controlContractRule,
  stableKeyRule,
  preferForRule,
  asyncComponentRule,
  routeRegistryRule,
  routePathRule,
  routeScopeStructureRule,
  routeAccessPolicyRule,
  dataCancellationRule,
  routeLoaderCancellationRule,
  watchCancellationRule,
  mutationInvalidationRule,
  bootRegistryRule,
  islandContractRule,
  executionModelRule,
  actionContractRule,
  actionPromiseRule,
  renderAllocationRule,
  noSlotStyleOverrideRule,
  blockLayoutAuthorityConflictRule,
  hardcodedThemeTokenRule,
  noEffectDataLoadingRule,
  testingContractRule,
  ssrGlobalsRule,
  frameworkConfigRule,
  importSubpathRule,
];

export function configuredSeverity(
  rule: AnalyzeRule,
  configuration: WorkspaceAnalysisContext["configuration"],
): AnalyzeSeverity | "off" {
  return configuration.rules[rule.id] ?? rule.severity;
}
