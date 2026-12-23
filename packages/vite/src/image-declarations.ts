import { parseSync } from "oxc-parser";
import { imageDeclarationMask } from "./image-lexical";
import type { ImageOptions } from "./image-types";

export interface ImageDeclaration {
  /** The source that the built metadata replaces. */
  start: number;
  end: number;
  /** Where the call is, for diagnostics. */
  offset: number;
  source: string;
  options: ImageOptions;
  /** Whether a call that cannot be built fails the build, rather than warning. */
  required: boolean;
  /** The range is a whole `image(...)` call, not just its argument list. */
  whole: boolean;
}

export interface ImageDiagnostics {
  /** A client build, where a call that is not replaced fails on load. */
  browserBuild: boolean;
  /** `file:line:column` of an offset. */
  locate(offset: number): string;
  warn(message: string): void;
}

const IMAGE_CALL =
  /\bimage\s*\(\s*new\s+URL\s*\(\s*(["'])([^"']+)\1\s*,\s*import\.meta\.url\s*(?:,\s*)?\)/g;

function staticJson(source: string, id: string): string {
  let output = "";
  for (let index = 0; index < source.length;) {
    const character = source[index]!;
    if (/\s/.test(character) || "{}[]:".includes(character)) {
      output += character;
      index += 1;
      continue;
    }
    if (character === ",") {
      let next = index + 1;
      while (/\s/.test(source[next] ?? "")) next += 1;
      if (source[next] !== "}" && source[next] !== "]") output += character;
      index += 1;
      continue;
    }
    if (character === '"' || character === "'") {
      let end = index + 1;
      while (end < source.length && source[end] !== character) {
        if (source[end] === "\\") {
          throw new Error(
            `@askrjs/vite image() option strings in ${id} cannot contain escape sequences.`,
          );
        }
        end += 1;
      }
      if (end >= source.length) {
        throw new Error(`@askrjs/vite found an unterminated image option in ${id}.`);
      }
      output += JSON.stringify(source.slice(index + 1, end));
      index = end + 1;
      continue;
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(source.slice(index));
    if (number) {
      output += number[0];
      index += number[0].length;
      continue;
    }
    const identifier = /^[A-Za-z_]\w*/.exec(source.slice(index));
    if (identifier) {
      let next = index + identifier[0].length;
      while (/\s/.test(source[next] ?? "")) next += 1;
      if (source[next] === ":") output += JSON.stringify(identifier[0]);
      else if (["true", "false", "null"].includes(identifier[0])) output += identifier[0];
      else {
        throw new Error(
          `@askrjs/vite image() options in ${id} must not reference ${identifier[0]}; use a static object literal.`,
        );
      }
      index += identifier[0].length;
      continue;
    }
    throw new Error(
      `@askrjs/vite image() options in ${id} must be a static object literal so builds and direct SSG imports agree.`,
    );
  }
  return output;
}

function staticOptions(source: string, id: string): ImageOptions {
  const trimmed = source.trim();
  if (!trimmed) return {};
  let value: unknown;
  try {
    value = JSON.parse(staticJson(trimmed, id));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("@askrjs/vite")) throw error;
    throw new Error(`@askrjs/vite could not parse image() options in ${id}.`, { cause: error });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`@askrjs/vite image() options in ${id} must be an object literal.`);
  }
  return value as ImageOptions;
}

function findCallEnd(code: string, start: number): number {
  let depth = 1;
  let quote = "";
  let escaped = false;
  for (let index = start; index < code.length; index += 1) {
    const character = code[index]!;
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

const unprocessed = (detail: string, location: string) =>
  `@askrjs/vite did not process this call: ${detail.replace("@askrjs/vite ", "")} (${location})`;

/**
 * `own` is the package's import. `strict` is one the previous release failed the
 * build over and this one still does. `other` only warns.
 */
type Ownership = "own" | "strict" | "other";

/**
 * The previous release's textual matcher. `ownership` says whose `image` each
 * match calls, or `undefined` if it is not a call to process. Matches of another
 * function are taken exactly as that release took them. The package's own may
 * also have trailing commas.
 */
function textDeclarations(
  code: string,
  id: string,
  ownership: (offset: number) => Ownership | undefined,
  { locate, warn }: ImageDiagnostics,
): ImageDeclaration[] {
  const mask = imageDeclarationMask(code);
  if (!mask) return [];
  const output: ImageDeclaration[] = [];
  IMAGE_CALL.lastIndex = 0;
  for (let match = IMAGE_CALL.exec(code); match; match = IMAGE_CALL.exec(code)) {
    if (!mask[match.index]) continue;
    const kind = ownership(match.index);
    const own = kind === "own";
    const required = own || kind === "strict";
    if (!own && /,\s*\)$/.test(match[0])) continue;
    const afterUrl = IMAGE_CALL.lastIndex;
    try {
      const end = findCallEnd(code, afterUrl);
      if (end < 0) throw new Error(`@askrjs/vite found an unterminated image() call in ${id}.`);
      const remainder = code.slice(afterUrl, end).trim();
      if (remainder && !remainder.startsWith(",")) {
        throw new Error(`@askrjs/vite could not parse image() declaration in ${id}.`);
      }
      const rest = remainder.replace(/^,/, "");
      const options = staticOptions(own ? rest.replace(/,$/, "") : rest, id);
      if (kind) {
        output.push({
          start: match.index,
          end: end + 1,
          offset: match.index,
          source: match[2]!,
          options,
          required,
          whole: true,
        });
      }
      IMAGE_CALL.lastIndex = end + 1;
    } catch (error) {
      if (required) throw error;
      if (kind) warn(unprocessed((error as Error).message, locate(match.index)));
    }
  }
  return output;
}

const IMAGE_MODULE = "@askrjs/vite/image";
const PARSER_LANGUAGES = {
  js: "jsx",
  mjs: "jsx",
  cjs: "jsx",
  jsx: "jsx",
  ts: "ts",
  mts: "ts",
  cts: "ts",
  tsx: "tsx",
} as const;
const WRAPPERS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);
const FUNCTION_LIKE = new Set(["ArrowFunctionExpression", "ClassExpression", "FunctionExpression"]);

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: any;
}

/**
 * What a name refers to: the package's function or namespace, an import from
 * another module, something this file declares that is not the function, or a
 * value that might be it.
 */
type Binding = "image" | "namespace" | "imported" | "other" | "unknown";

function isNode(value: unknown): value is Node {
  return typeof (value as Node | null)?.type === "string";
}

function children(node: Node): Node[] {
  return Object.values(node).flatMap((value) =>
    (Array.isArray(value) ? value : [value]).filter(isNode),
  );
}

function unwrap(node: Node): Node {
  while (WRAPPERS.has(node.type)) node = node.expression;
  return node;
}

function patternNames(pattern: Node | null | undefined): string[] {
  if (!pattern) return [];
  if (pattern.type === "Identifier") return [pattern.name];
  if (pattern.type === "Property") return patternNames(pattern.value);
  return children(pattern)
    .filter((child) => child !== pattern.right && child !== pattern.typeAnnotation)
    .flatMap(patternNames);
}

/** The names a statement, or the head of a scope, declares. */
function declared(node: Node | null | undefined): Array<[string, Binding]> {
  if (!node) return [];
  switch (node.type) {
    case "ImportDeclaration":
      return node.specifiers.flatMap((specifier: Node): Array<[string, Binding]> => {
        const local: string = specifier.local.name;
        if (node.importKind === "type" || specifier.importKind === "type") {
          return [[local, "unknown"]];
        }
        if (node.source.value !== IMAGE_MODULE) return [[local, "imported"]];
        if (specifier.type === "ImportNamespaceSpecifier") return [[local, "namespace"]];
        const imported = specifier.imported?.name ?? specifier.imported?.value;
        return imported === "image" ? [[local, "image"]] : [];
      });
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration":
      return declared(node.declaration);
    case "VariableDeclaration":
      return node.declarations.flatMap((declarator: Node) => {
        const binding = FUNCTION_LIKE.has(declarator.init?.type) ? "other" : "unknown";
        return patternNames(declarator.id).map((name): [string, Binding] => [name, binding]);
      });
    case "FunctionDeclaration":
    case "ClassDeclaration":
      return node.id ? [[node.id.name, "other"]] : [];
    default:
      return [];
  }
}

/** The bindings `node` introduces for its own subtree. */
function scope(node: Node): Array<[string, Binding]> {
  switch (node.type) {
    case "Program":
    case "BlockStatement":
    case "StaticBlock":
    case "TSModuleBlock":
      return node.body.flatMap(declared);
    case "SwitchStatement":
      return node.cases.flatMap((entry: Node) => entry.consequent.flatMap(declared));
    case "ArrowFunctionExpression":
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ClassExpression":
      return [node.id, ...(node.params ?? [])].flatMap(patternNames).map((name) => [name, "other"]);
    case "CatchClause":
      return patternNames(node.param).map((name) => [name, "unknown"]);
    case "ForStatement":
      return declared(node.init);
    case "ForInStatement":
    case "ForOfStatement":
      return declared(node.left);
    default:
      return [];
  }
}

/** The `URL` construction in `node`, and its path when the build can follow it. */
function urlArgument(node: Node | undefined): { path?: string } | undefined {
  const url = node && unwrap(node);
  if (url?.type !== "NewExpression" || url.callee.name !== "URL") return undefined;
  const [path, base] = url.arguments.map(unwrap) as Array<Node | undefined>;
  if (base?.object?.meta?.name !== "import" || base.property.name !== "url") return {};
  if (typeof path?.value === "string") return { path: path.value };
  return path?.type === "TemplateLiteral" && path.expressions.length === 0
    ? { path: path.quasis[0].value.cooked }
    : {};
}

/**
 * Calls to `image` in a module that parses. Calls of the package's own import
 * are read from the syntax tree, so new syntax and errors apply to them alone.
 * For any other callee the tree only says which textual matches are calls of a
 * name this file does not declare itself. Returns `undefined` for code that does
 * not parse.
 */
function scriptDeclarations(
  code: string,
  id: string,
  lang: "jsx" | "ts" | "tsx",
  diagnostics: ImageDiagnostics,
): ImageDeclaration[] | undefined {
  const { browserBuild, locate, warn } = diagnostics;
  const parsed = parseSync(id.split("?", 1)[0]!, code, { lang, sourceType: "module" });
  if (parsed.errors.length > 0) return undefined;
  const program = parsed.program as unknown as Node;
  // Options are read from the source, with comments blanked out.
  let text = code;
  for (const { start, end } of parsed.comments) {
    text = `${text.slice(0, start)}${" ".repeat(end - start)}${text.slice(end)}`;
  }
  const declarations: ImageDeclaration[] = [];
  /** Calls of some other function, by where the callee name ends. */
  const others = new Map<number, Ownership>();

  const call = (node: Node, bindings: ReadonlyMap<string, Binding>) => {
    const callee = unwrap(node.callee);
    if (callee.type === "Identifier") {
      const binding = bindings.get(callee.name);
      if (binding === "other") return;
      if (binding !== "image") {
        return void others.set(callee.end, binding === "imported" ? "strict" : "other");
      }
    } else if (callee.type === "MemberExpression" && !callee.computed) {
      if (bindings.get(callee.object.name) !== "namespace" || callee.property.name !== "image") {
        return void others.set(callee.property.end, "other");
      }
    } else return;

    const [first, options, extra] = node.arguments as Node[];
    const url = urlArgument(first);
    if (url?.path !== undefined) {
      const invalid = (message: string): never => {
        throw new Error(`@askrjs/vite ${message} (${locate(node.start)})`);
      };
      if (extra) invalid("image() accepts at most two arguments.");
      let value: ImageOptions = {};
      if (options) {
        const literal = unwrap(options);
        try {
          value = staticOptions(text.slice(literal.start, literal.end), id);
        } catch (cause) {
          const detail = (cause as Error).message.replace("@askrjs/vite ", "");
          invalid(detail);
        }
      }
      declarations.push({
        start: first!.start,
        end: node.end - 1,
        offset: node.start,
        source: url.path,
        options: value,
        required: true,
        whole: false,
      });
      return;
    }
    // Metadata that another instance of the plugin has already built.
    const built = first?.properties?.some((property: Node) => property.key?.name === "__askrImage");
    if (!browserBuild || built) return;
    const message = `image() needs new URL("./file", import.meta.url) with a literal path. (${locate(node.start)})`;
    if (url) throw new Error(`@askrjs/vite ${message}`);
    warn(`@askrjs/vite did not process this call: ${message}`);
  };

  const visit = (node: Node, outer: ReadonlyMap<string, Binding>) => {
    const own = scope(node);
    const bindings = own.length > 0 ? new Map([...outer, ...own]) : outer;
    if (node.type === "CallExpression") call(node, bindings);
    for (const child of children(node)) visit(child, bindings);
  };
  visit(program, new Map());
  const matched = textDeclarations(
    code,
    id,
    (offset) => others.get(offset + "image".length),
    diagnostics,
  );
  return [...declarations, ...matched].sort((left, right) => left.start - right.start);
}

/** Whose `image` a match calls, in a file that is only read as text. */
function textOwnership(code: string): (offset: number) => Ownership {
  let named = false;
  const namespaces = new Set<string>();
  const clauses =
    /\bimport\s*(?:\{([^}]*)\}|\*\s*as\s+([\w$]+))\s*from\s*["']@askrjs\/vite\/image["']/g;
  for (const [, names, namespace] of code.matchAll(clauses)) {
    if (namespace) namespaces.add(namespace);
    else if (names!.split(",").some((name) => name.trim() === "image")) named = true;
  }
  return (offset) => {
    const before = code.slice(Math.max(0, offset - 200), offset);
    if (/\.\s*#?$/.test(before)) {
      const object = /(?<![.$\w])([$\w]+)\s*\??\.\s*$/.exec(before)?.[1];
      return object && namespaces.has(object) ? "own" : "other";
    }
    const prefix = /[$\p{ID_Continue}]*$/u.exec(before)![0];
    if (!prefix) return named ? "own" : "strict";
    // A longer name, such as `$image`, fails the build only if it is imported.
    const name = `${prefix}image`.replaceAll("$", "\\$");
    const imported = new RegExp(`\\bimport\\b[^;'"]*(?<![$\\w])${name}(?![$\\w])[^;'"]*\\bfrom\\b`);
    return imported.test(code) ? "strict" : "other";
  };
}

/** Warn about a file whose `image()` calls the textual scan could not see. */
function warnIfMissed(code: string, id: string, warn: ImageDiagnostics["warn"]): void {
  const clause =
    /\bimport\s*(\{[^}]*\bimage\b[^}]*\}|\*\s*as\s+[\w$]+)\s*from\s*["']@askrjs\/vite\/image["']/.exec(
      code,
    )?.[1];
  if (!clause) return;
  const name = /\bimage\s+as\s+(\w+)/.exec(clause)?.[1] ?? "image";
  if (!new RegExp(`\\b${name}\\s*\\(`).test(code)) return;
  warn(
    `@askrjs/vite found no image() declaration to build in ${id}, which imports and calls it. Move the declaration to a .js or .ts module.`,
  );
}

/** Find the `image()` declarations of a module that uses `@askrjs/vite/image`. */
export function imageDeclarations(
  code: string,
  id: string,
  diagnostics: ImageDiagnostics,
): ImageDeclaration[] {
  if (!code.includes(IMAGE_MODULE)) return [];
  const file = id.split("?", 1)[0]!;
  const lang =
    PARSER_LANGUAGES[file.slice(file.lastIndexOf(".") + 1) as keyof typeof PARSER_LANGUAGES];
  const parsed = lang && scriptDeclarations(code, id, lang, diagnostics);
  if (parsed) return parsed;
  // Code that does not parse may be another plugin's to finish, so scan its text.
  const found = textDeclarations(code, id, textOwnership(code), diagnostics);
  if (!lang && found.length === 0) warnIfMissed(code, id, diagnostics.warn);
  return found;
}
