import ts from "typescript";

/**
 * How execution can leave a statement on the paths that never ran the hook:
 * "normal", "return", "throw", "break", "break:label" or "continue...".
 */
type Exits = Set<string>;

interface ExitMarkers {
  /** Where `return` and labelled `break` statements start. */
  readonly jumps: readonly number[];
}

const MARKER_CACHE = new WeakMap<ts.Node, ExitMarkers>();

/**
 * For one statement list, the exits of its first `n` statements, at index `n`.
 * No statement before the one holding a call depends on which call it is, so
 * every hook in a function shares these.
 */
type Prefixes = { readonly exits: Exits; readonly live: boolean }[];

const PREFIX_CACHE = new WeakMap<ts.TypeChecker, WeakMap<ts.NodeArray<ts.Statement>, Prefixes>>();

function exitMarkers(body: ts.Block): ExitMarkers {
  const cached = MARKER_CACHE.get(body);
  if (cached) return cached;
  const jumps: number[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) || (ts.isBreakStatement(node) && node.label)) {
      jumps.push(node.getStart());
    }
    ts.forEachChild(node, walk);
  };
  walk(body);
  const markers = { jumps };
  MARKER_CACHE.set(body, markers);
  return markers;
}

function insideTry(node: ts.Node, boundary: ts.Node): boolean {
  for (let current = node.parent; current && current !== boundary; current = current.parent) {
    if (ts.isTryStatement(current)) return true;
  }
  return false;
}

/** Whether evaluating `node`, or the part of it before `before`, can throw. */
function mayThrow(node: ts.Node | undefined, before = Number.POSITIVE_INFINITY): boolean {
  if (!node || ts.isFunctionLike(node) || node.pos >= before) return false;
  if (
    node.end <= before &&
    (ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isSpreadElement(node) ||
      (ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.InKeyword ||
          node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword ||
          (node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            (ts.isObjectLiteralExpression(node.left) ||
              ts.isArrayLiteralExpression(node.left))))) ||
      // Destructuring happens once the whole declaration has been evaluated.
      (ts.isVariableDeclaration(node) && !ts.isIdentifier(node.name)) ||
      ts.isTaggedTemplateExpression(node))
  ) {
    return true;
  }
  return Boolean(ts.forEachChild(node, (child) => mayThrow(child, before) || undefined));
}

function returnsNever(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!ts.isCallExpression(expression)) return false;
  const signature = checker.getResolvedSignature(expression);
  return Boolean(
    signature && checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.Never,
  );
}

function constantCondition(expression: ts.Expression | undefined): boolean | undefined {
  if (!expression || expression.kind === ts.SyntaxKind.TrueKeyword) return true;
  return expression.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;
}

/**
 * Whether the component can finish a render without reaching `call`, although
 * another render reaches it. A render that ends in an uncaught throw is
 * discarded, so only returns and falling off the end can change hook order.
 * Conditions around the call itself are the caller's concern.
 */
export function exitCanSkip(
  call: ts.CallExpression,
  owner: ts.SignatureDeclaration,
  checker: ts.TypeChecker,
): boolean {
  const body = "body" in owner ? (owner.body as ts.Node | undefined) : undefined;
  if (!body || !ts.isBlock(body)) return false;
  const start = call.getStart();
  if (!exitMarkers(body).jumps.some((jump) => jump < start) && !insideTry(call, body)) {
    return false;
  }

  let reached = false;
  const holdsCall = (node: ts.Node | undefined): boolean =>
    Boolean(node && node.pos <= start && call.end <= node.end);
  /**
   * A statement part that evaluates the call. It can only be left without
   * running the hook by a throw, before the call or in its arguments.
   */
  const evaluated = (part: ts.Node): Exits => {
    reached = true;
    const throws = mayThrow(part, start) || call.arguments.some((argument) => mayThrow(argument));
    return new Set(throws ? ["throw"] : []);
  };

  let cache = PREFIX_CACHE.get(checker);
  if (!cache) PREFIX_CACHE.set(checker, (cache = new WeakMap()));
  const prefix = (statements: ts.NodeArray<ts.Statement>, length: number): Prefixes[number] => {
    let prefixes = cache.get(statements);
    if (!prefixes) cache.set(statements, (prefixes = [{ exits: new Set(), live: true }]));
    while (prefixes.length <= length) {
      const last = prefixes[prefixes.length - 1];
      if (!last.live) {
        prefixes.push(last);
        continue;
      }
      const next = run(statements[prefixes.length - 1]);
      const live = next.delete("normal");
      prefixes.push({ exits: next.size ? new Set([...last.exits, ...next]) : last.exits, live });
    }
    return prefixes[length];
  };

  const sequence = (statements: ts.NodeArray<ts.Statement>): Exits => {
    const holder = statements.findIndex(holdsCall);
    const before = prefix(statements, holder < 0 ? statements.length : holder);
    const exits: Exits = new Set(before.exits);
    if (!before.live) return exits;
    if (holder < 0) return exits.add("normal");
    for (let index = holder; index < statements.length; index += 1) {
      const next = run(statements[index]);
      const continues = next.delete("normal");
      for (const exit of next) exits.add(exit);
      if (!continues) return exits;
    }
    return exits.add("normal");
  };

  const loop = (statement: ts.IterationStatement, labels: readonly string[]): Exits => {
    let header: readonly (ts.Node | undefined)[];
    let endless = false;
    if (ts.isForStatement(statement)) {
      header = [statement.initializer, statement.condition, statement.incrementor];
      endless = constantCondition(statement.condition) === true;
    } else if (ts.isWhileStatement(statement) || ts.isDoStatement(statement)) {
      header = [statement.expression];
      endless = constantCondition(statement.expression) === true;
    } else {
      header = [(statement as ts.ForOfStatement).expression];
    }
    const first = header.find(holdsCall);
    if (first) return evaluated(first);
    const exits = run(statement.statement);
    let finishes = exits.delete("normal");
    const broke = [exits.delete("break"), ...labels.map((label) => exits.delete(`break:${label}`))];
    const continued = [
      exits.delete("continue"),
      ...labels.map((label) => exits.delete(`continue:${label}`)),
    ];
    finishes ||= continued.includes(true);
    // Only do...while must complete an iteration before it can finish.
    if (!ts.isDoStatement(statement)) finishes = true;
    if (broke.includes(true) || (finishes && !endless)) exits.add("normal");
    // for...of throws on a value that is not iterable.
    if (ts.isForOfStatement(statement) || header.some((part) => mayThrow(part))) {
      exits.add("throw");
    }
    return exits;
  };

  const run = (statement: ts.Statement, labels: readonly string[] = []): Exits => {
    if (ts.isBlock(statement)) return sequence(statement.statements);
    if (ts.isLabeledStatement(statement)) {
      const label = statement.label.text;
      const exits = run(statement.statement, [...labels, label]);
      if (exits.delete(`break:${label}`)) exits.add("normal");
      return exits;
    }
    if (ts.isIfStatement(statement)) {
      if (holdsCall(statement.expression)) return evaluated(statement.expression);
      const condition = constantCondition(statement.expression);
      const exits: Exits = new Set(mayThrow(statement.expression) ? ["throw"] : []);
      if (condition !== false) {
        for (const exit of run(statement.thenStatement)) exits.add(exit);
      }
      if (condition !== true) {
        if (statement.elseStatement) {
          for (const exit of run(statement.elseStatement)) exits.add(exit);
        } else exits.add("normal");
      }
      return exits;
    }
    if (ts.isIterationStatement(statement, false)) return loop(statement, labels);
    if (ts.isSwitchStatement(statement)) {
      if (holdsCall(statement.expression)) return evaluated(statement.expression);
      const { clauses } = statement.caseBlock;
      const exits: Exits = new Set(mayThrow(statement.expression) ? ["throw"] : []);
      let finishes = !clauses.some(ts.isDefaultClause);
      for (const clause of clauses) {
        const next = sequence(clause.statements);
        // Falling through reaches the next clause; only the last one leaves.
        if (next.delete("normal") && clause === clauses.at(-1)) finishes = true;
        for (const exit of next) exits.add(exit);
      }
      if (exits.delete("break") || finishes) exits.add("normal");
      return exits;
    }
    if (ts.isTryStatement(statement)) {
      const exits = sequence(statement.tryBlock.statements);
      if (statement.catchClause && exits.delete("throw")) {
        for (const exit of sequence(statement.catchClause.block.statements)) exits.add(exit);
      }
      if (!statement.finallyBlock) return exits;
      const last = sequence(statement.finallyBlock.statements);
      if (exits.size === 0) return exits;
      // A finally block that leaves on its own replaces the pending exit.
      const completes = last.delete("normal");
      return new Set([...(completes ? exits : []), ...last]);
    }
    if (ts.isBreakStatement(statement) || ts.isContinueStatement(statement)) {
      const kind = ts.isBreakStatement(statement) ? "break" : "continue";
      return new Set([statement.label ? `${kind}:${statement.label.text}` : kind]);
    }
    if (holdsCall(statement)) return evaluated(statement);
    const expression =
      ts.isReturnStatement(statement) || ts.isExpressionStatement(statement)
        ? statement.expression
        : undefined;
    if (ts.isThrowStatement(statement) || (expression && returnsNever(expression, checker))) {
      return new Set(["throw"]);
    }
    // Declaring a function or class runs none of its body.
    const exits: Exits = new Set([ts.isReturnStatement(statement) ? "return" : "normal"]);
    if (!ts.isFunctionDeclaration(statement) && mayThrow(statement)) exits.add("throw");
    return exits;
  };

  const exits = sequence(body.statements);
  return reached && (exits.has("return") || exits.has("normal"));
}
