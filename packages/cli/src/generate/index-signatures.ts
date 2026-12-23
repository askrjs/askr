import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type TS from "typescript";

/**
 * TypeScript cannot work out `With$Properties` where a property leads back to
 * the index signature that the helper is the type of: it takes the property to
 * fit, then reports that it does not (TS2411). Only the compiler knows where
 * that happens, so ask it, and write those signatures as the plain union.
 *
 * It is asked without `exactOptionalPropertyTypes`: a repair for that option
 * would change types that compile without it.
 */
const WITH = "With$Properties<";
const UNION = "Union$Properties<";
const UNION_DECLARATION = "type Union$Properties<P, T> = T | P;";

type Files = Record<string, string>;

const ROOT = "/askr-generated/";
/** The default library files, which every check reads. */
const libraries = new Map<string, TS.SourceFile>();

interface Failures {
  /** Signatures, as written, that can become a union. */
  readonly signatures: ReadonlySet<string>;
  /** Unions, as written, that a property still does not fit. */
  readonly unions: ReadonlySet<string>;
  /** The types that have a property which still does not fit. */
  readonly types: ReadonlySet<string>;
}

/** The index signatures whose properties the compiler says do not fit. */
function failing(ts: typeof TS, files: Files): Failures {
  const options: TS.CompilerOptions = {
    strict: true,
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
  const unions = new Set<string>();
  const types = new Set<string>();
  for (const name of sources.keys()) {
    const source = program.getSourceFile(name)!;
    for (const { code, start } of program.getSemanticDiagnostics(source)) {
      if (code !== 2411 || start === undefined) continue;
      // The innermost object type around the property, and the type that declares it.
      let literal: TS.TypeLiteralNode | undefined;
      let alias = name.slice(ROOT.length);
      const visit = (node: TS.Node) => {
        if (start < node.getStart(source) || start >= node.end) return;
        if (ts.isTypeAliasDeclaration(node)) alias = node.name.text;
        if (ts.isTypeLiteralNode(node)) literal = node;
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(source, visit);
      types.add(alias);
      const type = literal?.members.find(ts.isIndexSignatureDeclaration)?.type;
      const written = type?.getText(source);
      if (written?.startsWith(WITH)) signatures.add(written);
      else if (written?.startsWith(UNION)) unions.add(written);
    }
  }
  return { signatures, unions, types };
}

const WITH_DECLARATION = /\n(export )?type With\$Properties<P, T> =[^\n]*\n/;

/** Writes the named signatures of every file as a union. */
function asUnions(files: Files, signatures: ReadonlySet<string>): Files {
  // An outer signature is matched before the ones written inside it change.
  const ordered = [...signatures].sort((a, b) => b.length - a.length);
  return Object.fromEntries(
    Object.entries(files).map(([name, content]) => {
      let text = content;
      // Functions, because a name or a literal may hold `$&` and the like.
      for (const written of ordered)
        text = text.replaceAll(written, () => UNION + written.slice(WITH.length));
      const declared = WITH_DECLARATION.exec(text);
      if (text === content || !declared) return [name, text];
      const union = text.includes(UNION_DECLARATION)
        ? ""
        : `\n${declared[1] ?? ""}${UNION_DECLARATION}\n`;
      // Unused helpers fail `noUnusedLocals`.
      const used = text.replace(WITH_DECLARATION, () => "").includes(WITH);
      return [name, text.replace(WITH_DECLARATION, (all) => (used ? all : "") + union)];
    }),
  );
}

const SHARED = /Shared\$[\w$]+/g;

/** The names of `types`, with the ones that use it in place of a `Shared$` type. */
function documentedNames(files: Files, types: ReadonlySet<string>): string[] {
  const users = new Map<string, Set<string>>();
  for (const content of Object.values(files))
    for (const [text, name] of content.matchAll(
      /^(?:export )?type ([\w$]+)[^\0]*?(?=^(?:export )?(?:type|const|function) |$(?![^\0]))/gm,
    ))
      for (const [shared] of text.matchAll(SHARED))
        if (shared !== name) users.set(shared, (users.get(shared) ?? new Set()).add(name!));
  const names = new Set(types);
  // This also visits the names that it adds.
  for (const type of names) for (const user of users.get(type) ?? []) names.add(user);
  return [...names].filter((name) => !users.get(name)?.size).sort();
}

/**
 * Each round after the first repairs what an earlier repair uncovered. Random
 * documents need a few; the limit keeps generation linear in their size.
 */
const ROUNDS = 16;

/**
 * Returns the files with a union wherever the conditional type does not compile.
 * Files that type-check come back as they were, as do files that the compiler
 * itself fails on. `unresolved` names the types that no union could repair:
 * their signatures are left as they were, so nothing is worse than without this.
 */
export function repairIndexSignatures<T extends Files>(
  files: T,
): { files: T; unresolved: string[] } {
  const untouched = { files, unresolved: [] as string[] };
  if (!Object.values(files).some((content) => content.includes(WITH))) return untouched;
  // Loaded here because only a recursive document needs the compiler.
  const ts = createRequire(import.meta.url)("typescript") as typeof TS;
  // The signatures to write as unions, as `files` has them.
  const repaired = new Set<string>();
  const asWritten = (signature: string) => signature.replaceAll(UNION, () => WITH);
  try {
    let result: Files = files;
    let failures = failing(ts, result);
    const before = failures.types;
    for (let round = 0; round < ROUNDS && failures.signatures.size; round++) {
      for (const signature of failures.signatures) repaired.add(asWritten(signature));
      result = asUnions(files, repaired);
      failures = failing(ts, result);
    }
    // A union that still does not fit was no repair, so take it back.
    for (let round = 0; round < ROUNDS; round++) {
      const useless = [...failures.unions].map(asWritten).filter((one) => repaired.delete(one));
      if (!useless.length) break;
      result = asUnions(files, repaired);
      failures = failing(ts, result);
    }
    // Taking one back must not break a type that compiled.
    if ([...failures.types].some((type) => !before.has(type)))
      return { files, unresolved: documentedNames(files, before) };
    return { files: result as T, unresolved: documentedNames(result, failures.types) };
  } catch {
    // The compiler can fail on a type itself, so no repair could be verified.
    return untouched;
  }
}
