import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type TS from "typescript";

/**
 * TypeScript cannot work out `With$Properties` where a property leads back to
 * the index signature that the helper is the type of: it takes the property to
 * fit, then reports that it does not (TS2411). Only the compiler knows where
 * that happens, so ask it, and write those signatures as the plain union.
 */
export const UNION_HELPER = "type Union$Properties<P, T> = T | P;";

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
      if (type?.getText(source).startsWith("With$Properties<"))
        signatures.add(type.getText(source));
    }
  }
  return signatures;
}

const HELPER_DECLARATION = /\n(export )?type With\$Properties<P, T> =[^\n]*\n/;

/** Writes the named signatures of every file as a union. */
function asUnions(files: Files, signatures: Iterable<string>): Files {
  // An outer signature is matched before the ones written inside it change.
  const ordered = [...signatures].sort((a, b) => b.length - a.length);
  return Object.fromEntries(
    Object.entries(files).map(([name, content]) => {
      let text = content;
      for (const signature of ordered)
        text = text.replaceAll(signature, signature.replace("With$", "Union$"));
      if (text === content) return [name, content];
      const declaration = HELPER_DECLARATION.exec(text);
      if (!declaration) return [name, content];
      const union = `\n${declaration[1] ?? ""}${UNION_HELPER}\n`;
      // Unused helpers fail `noUnusedLocals`.
      const used = text.replace(HELPER_DECLARATION, "").includes("With$Properties<");
      return [name, text.replace(HELPER_DECLARATION, (all) => (used ? all + union : union))];
    }),
  );
}

/** Checks, each with and without `exactOptionalPropertyTypes`, before giving up. */
const ROUNDS = 3;

/**
 * Returns the files with a union wherever the conditional type does not compile.
 * Files that type-check come back as they were. The number of checks is bounded,
 * so that generation stays linear in the size of the document.
 */
export function repairIndexSignatures<T extends Files>(files: T): T {
  if (!Object.values(files).some((content) => content.includes("With$Properties<"))) return files;
  // Loaded here because only a recursive document needs the compiler.
  const ts = createRequire(import.meta.url)("typescript") as typeof TS;
  let result: Files = files;
  for (let round = 0; round < ROUNDS; round++) {
    let repaired = false;
    for (const exact of [false, true]) {
      const signatures = failing(ts, result, exact);
      if (!signatures.size) continue;
      result = asUnions(result, signatures);
      repaired = true;
    }
    if (!repaired) return result as T;
  }
  // Each repair uncovered another one. None of this compiled, so use unions throughout.
  const all = Object.values(result).flatMap((content) =>
    [...content.matchAll(/With\$Properties</g)].map((match) => match[0]),
  );
  return asUnions(result, all) as T;
}
