import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type TS from "typescript";

/**
 * TypeScript cannot work out `With$Properties` where a property leads back to
 * the index signature that the helper is the type of: it takes the property to
 * fit, then reports that it does not (TS2411). Only the compiler knows where
 * that happens, so ask it, and write those signatures as the plain union.
 */
const UNION = "Union$Properties";
// The same only with `exactOptionalPropertyTypes`, for a signature that compiles
// without it, whose type then stays what it is.
const EXACT_UNION = "Exact$Union$Properties";
const DECLARATIONS = {
  [UNION]: "type Union$Properties<P, T> = T | P;",
  [EXACT_UNION]:
    "type Exact$Union$Properties<P, T> = { a: undefined } extends { a?: never } ? With$Properties<P, T> : T | P;",
};
const WITH = "With$Properties";
const signature = /^(?:Exact\$Union|With)\$Properties</;

type Files = Record<string, string>;

const ROOT = "/askr-generated/";
/** The default library files, which every check reads. */
const libraries = new Map<string, TS.SourceFile>();

/** The signatures, as written, whose properties the compiler says do not fit. */
function failing(ts: typeof TS, files: Files, exact: boolean): Set<string> {
  const options: TS.CompilerOptions = {
    strict: true,
    exactOptionalPropertyTypes: exact,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    lib: ["lib.es2022.d.ts"],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const sources = new Map(
    Object.entries(files)
      .filter(([name]) => name.endsWith(".ts"))
      .map(([name, content]) => [ROOT + name, content]),
  );
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (name) => sources.has(name) || fileExists(name);
  host.readFile = (name) => sources.get(name) ?? readFile(name);
  host.getCurrentDirectory = () => ROOT;
  host.getSourceFile = (name, language, ...rest) => {
    const content = sources.get(name);
    if (content !== undefined) return ts.createSourceFile(name, content, language, true);
    let library = libraries.get(name);
    if (!library && (library = getSourceFile(name, language, ...rest)))
      libraries.set(name, library);
    return library;
  };
  host.getDefaultLibLocation = () => dirname(ts.getDefaultLibFilePath(options));
  host.getDefaultLibFileName = () =>
    join(host.getDefaultLibLocation!(), ts.getDefaultLibFileName(options));
  const program = ts.createProgram({ rootNames: [...sources.keys()], options, host });

  const signatures = new Set<string>();
  for (const name of sources.keys()) {
    const source = program.getSourceFile(name)!;
    for (const { code, start } of program.getSemanticDiagnostics(source)) {
      if (code !== 2411 || start === undefined) continue;
      // The innermost object type around the property that does not fit.
      let found: TS.TypeLiteralNode | undefined;
      const visit = (node: TS.Node) => {
        if (start < node.getStart(source) || start >= node.end) return;
        if (ts.isTypeLiteralNode(node)) found = node;
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(source, visit);
      const type = found?.members.find(ts.isIndexSignatureDeclaration)?.type;
      if (type && signature.test(type.getText(source))) signatures.add(type.getText(source));
    }
  }
  return signatures;
}

/** The helper declarations of a file, each with its `export`. */
const declaration = /\n(export )?type ((?:With|Union|Exact\$Union)\$Properties)<P, T> =[^\n]*\n/g;

/** Writes the named signatures of every file with another helper. */
function replaceHelper(
  files: Files,
  signatures: Iterable<string>,
  helper: keyof typeof DECLARATIONS,
) {
  // An outer signature is matched before the ones written inside it change.
  const ordered = [...signatures].sort((a, b) => b.length - a.length);
  return Object.fromEntries(
    Object.entries(files).map(([name, content]) => {
      let text = content;
      for (const written of ordered)
        text = text.replaceAll(written, written.replace(signature, `${helper}<`));
      if (text === content) return [name, content];
      const declared = [...text.matchAll(declaration)];
      const prefix = declared[0]?.[1] ?? "";
      const lines = new Map(declared.map((match) => [match[2]!, match[0]]));
      lines.set(helper, `\n${prefix}${DECLARATIONS[helper]}\n`);
      const body = text.replace(declaration, "");
      // Unused helpers fail `noUnusedLocals`.
      const used = new Set([UNION, EXACT_UNION].filter((key) => body.includes(`${key}<`)));
      if (used.has(EXACT_UNION) || /(?<![$\w])With\$Properties</.test(body)) used.add(WITH);
      const kept = [...lines].filter(([key]) => used.has(key)).map(([, line]) => line);
      return [name, body + kept.join("")];
    }),
  );
}

/** Checks, each with and without `exactOptionalPropertyTypes`, before giving up. */
const ROUNDS = 3;

/**
 * Returns the files with a union wherever the conditional type does not compile.
 * Files that type-check come back as they were. The number of checks is bounded,
 * so that generation stays linear in the size of the document. Returns the
 * signatures that no union could repair, if there are any.
 */
export function repairIndexSignatures<T extends Files>(files: T): { files: T; broken: string[] } {
  if (!Object.values(files).some((content) => content.includes(`${WITH}<`)))
    return { files, broken: [] };
  // Loaded here because only a recursive document needs the compiler.
  const ts = createRequire(import.meta.url)("typescript") as typeof TS;
  const check = (checked: Files, exact: boolean) => {
    try {
      return failing(ts, checked, exact);
    } catch {
      // The compiler can fail on a type itself. That says nothing about the signatures.
      return new Set<string>();
    }
  };
  let result: Files = files;
  for (let round = 0; round < ROUNDS; round++) {
    let repaired = false;
    for (const exact of [false, true]) {
      const signatures = check(result, exact);
      if (!signatures.size) continue;
      result = replaceHelper(result, signatures, exact ? EXACT_UNION : UNION);
      repaired = true;
    }
    if (!repaired) return { files: result as T, broken: [] };
  }
  // Each repair uncovered another one. None of this compiled, so use unions throughout.
  const all = Object.values(result).flatMap((content) =>
    [...content.matchAll(/(?:Exact\$Union|With)\$Properties</g)].map((match) => match[0]),
  );
  result = replaceHelper(result, all, UNION);
  return { files: result as T, broken: [...check(result, false), ...check(result, true)] };
}
