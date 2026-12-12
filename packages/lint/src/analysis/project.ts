import fs from "node:fs";
import path from "node:path";
import createIgnore from "ignore";
import { Minimatch } from "minimatch";
import ts from "typescript";
import type { AnalyzeConfiguration, WorkspaceAnalysisContext } from "./types";
import type { WorkspaceManifest } from "./workspaces";

export const DEFAULT_ANALYZE_EXCLUDES = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
  "**/.git/**",
  "**/.next/**",
  "**/.output/**",
  "**/.turbo/**",
  "**/generated/**",
  "**/*.d.ts",
] as const;

export const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/;

type IgnoreMatcher = ReturnType<typeof createIgnore>;

interface IgnoreScope {
  readonly directory: string;
  readonly matcher: IgnoreMatcher;
}

function asObject(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(message);
  }
  return value as Record<string, unknown>;
}

function containsGlobCharacters(value: unknown): boolean {
  return (
    typeof value === "string" &&
    ["*", "?", "[", "]", "{", "}"].some((character) => value.includes(character))
  );
}

export function readAnalyzeConfiguration(
  rootManifest: Record<string, unknown>,
): AnalyzeConfiguration {
  const askr = rootManifest.askr;
  if (askr === undefined) {
    return { exclude: [...DEFAULT_ANALYZE_EXCLUDES], rules: {}, protectedRegistries: [] };
  }
  const askrConfig = asObject(askr, "Invalid askr configuration in the workspace root.");
  const raw = askrConfig.analyze;
  if (raw === undefined) {
    return { exclude: [...DEFAULT_ANALYZE_EXCLUDES], rules: {}, protectedRegistries: [] };
  }
  const analyze = asObject(raw, "Invalid askr.analyze configuration; expected an object.");
  const exclude = analyze.exclude ?? [];
  const rules = analyze.rules ?? {};
  if (!Array.isArray(exclude) || exclude.some((entry) => typeof entry !== "string" || !entry)) {
    throw new Error("Invalid askr.analyze.exclude; expected an array of non-empty patterns.");
  }
  const ruleObject = asObject(
    rules,
    "Invalid askr.analyze.rules; expected rule-to-severity entries.",
  );
  const allowed = new Set(["off", "info", "warning", "error"]);
  if (
    Object.entries(ruleObject).some(
      ([id, severity]) => !id || typeof severity !== "string" || !allowed.has(severity),
    )
  ) {
    throw new Error("Invalid askr.analyze.rules; severities must be off, info, warning, or error.");
  }
  const protectedEntries =
    analyze.protectedRegistries === undefined ? [] : analyze.protectedRegistries;
  if (!Array.isArray(protectedEntries)) {
    throw new Error(
      "Invalid askr.analyze.protectedRegistries; expected an array of {file, export} identities.",
    );
  }
  const identities = new Set<string>();
  const protectedRegistries = protectedEntries.map((entry: unknown) => {
    const invalid = () =>
      new Error(
        "Invalid askr.analyze.protectedRegistries; use unique root-relative source files and named/default exports, without globs or paths outside the project.",
      );
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw invalid();
    const record = entry as Record<string, unknown>;
    if (
      Object.keys(record).some((key) => key !== "file" && key !== "export") ||
      typeof record.file !== "string" ||
      !record.file ||
      typeof record.export !== "string" ||
      !/^[A-Za-z_$][\w$]*$/.test(record.export) ||
      path.posix.isAbsolute(record.file) ||
      path.win32.isAbsolute(record.file) ||
      containsGlobCharacters(record.file)
    )
      throw invalid();
    const file = path.posix.normalize(record.file.replace(/\\/g, "/"));
    if (file === ".." || file.startsWith("../") || !SOURCE_EXTENSION.test(file)) throw invalid();
    const identity = `${file}\0${record.export}`;
    if (identities.has(identity)) throw invalid();
    identities.add(identity);
    return { file, export: record.export };
  });
  return {
    exclude: [...DEFAULT_ANALYZE_EXCLUDES, ...(exclude as string[])],
    rules: ruleObject as AnalyzeConfiguration["rules"],
    protectedRegistries,
  };
}

function normalizeRelative(root: string, filePath: string): string {
  return path.relative(root, filePath).split(path.sep).join("/");
}

function sourceExclusions(
  root: string,
  patterns: readonly string[],
): (filePath: string) => boolean {
  const matchers: Array<Minimatch | undefined> = [];
  return (filePath) => {
    const relative = normalizeRelative(root, filePath);
    return patterns.some((pattern, index) => {
      // Preserve short-circuiting: an unreached pattern must not be compiled.
      const matcher = (matchers[index] ??= new Minimatch(pattern, {
        dot: true,
        nocase: process.platform === "win32",
        windowsPathsNoEscape: true,
      }));
      return matcher.match(relative);
    });
  };
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function isIgnoredByScopes(
  filePath: string,
  directory: boolean,
  scopes: readonly IgnoreScope[],
): boolean {
  let ignored = false;
  for (const scope of scopes) {
    if (!isWithin(scope.directory, filePath)) continue;
    const relative = normalizeRelative(scope.directory, filePath);
    if (!relative) continue;
    const result = scope.matcher.test(directory ? `${relative}/` : relative);
    if (result.ignored) ignored = true;
    else if (result.unignored) ignored = false;
  }
  return ignored;
}

class GitIgnoreHierarchy {
  readonly #root: string;
  readonly #scopes = new Map<string, IgnoreScope | null>();

  constructor(root: string) {
    this.#root = path.resolve(root);
  }

  scope(directory: string): IgnoreScope | null {
    const resolved = path.resolve(directory);
    const existing = this.#scopes.get(resolved);
    if (existing !== undefined) return existing;
    let scope: IgnoreScope | null = null;
    try {
      const patterns = fs.readFileSync(path.join(resolved, ".gitignore"), "utf8");
      scope = {
        directory: resolved,
        matcher: createIgnore({ ignorecase: process.platform === "win32" }).add(patterns),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.#scopes.set(resolved, scope);
    return scope;
  }

  enter(directory: string): IgnoreScope[] | null {
    const resolved = path.resolve(directory);
    if (!isWithin(this.#root, resolved)) return [];
    const relative = path.relative(this.#root, resolved);
    const parts = relative ? relative.split(path.sep) : [];
    const scopes: IgnoreScope[] = [];
    let current = this.#root;
    const rootScope = this.scope(current);
    if (rootScope) scopes.push(rootScope);
    for (const part of parts) {
      const child = path.join(current, part);
      if (isIgnoredByScopes(child, true, scopes)) return null;
      current = child;
      const scope = this.scope(current);
      if (scope) scopes.push(scope);
    }
    return scopes;
  }

  ignores(filePath: string): boolean {
    const scopes = this.enter(path.dirname(filePath));
    return scopes === null || isIgnoredByScopes(filePath, false, scopes);
  }
}

function discoverSourceFiles(
  directory: string,
  projectRoot: string,
  isExcluded: (filePath: string) => boolean,
): { files: string[]; ignores: (filePath: string) => boolean } {
  const ignoreRoot = isWithin(projectRoot, directory) ? projectRoot : directory;
  const hierarchy = new GitIgnoreHierarchy(ignoreRoot);
  const files: string[] = [];
  const visit = (current: string, scopes: readonly IgnoreScope[]): void => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const child = path.join(current, entry.name);
      if (isExcluded(child) || isIgnoredByScopes(child, entry.isDirectory(), scopes)) {
        continue;
      }
      if (entry.isDirectory()) {
        const childScope = hierarchy.scope(child);
        visit(child, childScope ? [...scopes, childScope] : scopes);
      } else if (entry.isFile() && SOURCE_EXTENSION.test(entry.name)) {
        files.push(child);
      }
    }
  };
  const scopes = hierarchy.enter(directory);
  if (scopes) visit(directory, scopes);
  return { files, ignores: (filePath) => hierarchy.ignores(filePath) };
}

function formatConfigDiagnostic(diagnostic: ts.Diagnostic): string {
  return ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
}

function compilerInputs(
  projectRoot: string,
  workspace: WorkspaceManifest,
  configuration: AnalyzeConfiguration,
): {
  rootNames: string[];
  options: ts.CompilerOptions;
  tsconfig: string | null;
} {
  const tsconfig = path.join(workspace.directory, "tsconfig.json");
  const hasConfig = fs.statSync(tsconfig, { throwIfNoEntry: false })?.isFile() ?? false;
  let options: ts.CompilerOptions = {
    allowJs: true,
    checkJs: false,
    jsx: ts.JsxEmit.ReactJSX,
    jsxImportSource: "@askrjs/askr",
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    types: [],
  };
  let configuredFiles: string[] = [];

  if (hasConfig) {
    const loaded = ts.readConfigFile(tsconfig, ts.sys.readFile);
    if (loaded.error) throw new Error(`${tsconfig}: ${formatConfigDiagnostic(loaded.error)}`);
    const parsed = ts.parseJsonConfigFileContent(
      loaded.config,
      ts.sys,
      workspace.directory,
      {
        allowJs: true,
        noEmit: true,
        noLib: true,
        skipLibCheck: true,
        types: [],
      },
      tsconfig,
    );
    const error = parsed.errors.find(
      // A solution tsconfig can have no inputs of its own. The workspace
      // walk still supplies the files that are in scope for linting.
      (diagnostic) =>
        diagnostic.category === ts.DiagnosticCategory.Error && diagnostic.code !== 18003,
    );
    if (error) throw new Error(`${tsconfig}: ${formatConfigDiagnostic(error)}`);
    options = parsed.options;
    configuredFiles = parsed.fileNames;
  }

  const isExcluded = sourceExclusions(workspace.directory, configuration.exclude);
  const discovered = discoverSourceFiles(workspace.directory, projectRoot, isExcluded);
  const configuredIncluded = configuredFiles.filter(
    (filePath) => !isExcluded(filePath) && !discovered.ignores(filePath),
  );
  const rootNames = [...new Set([...configuredIncluded, ...discovered.files])].sort((left, right) =>
    left.localeCompare(right),
  );
  return { rootNames, options, tsconfig: hasConfig ? tsconfig : null };
}

export function createWorkspaceAnalysisContext(
  root: string,
  workspace: WorkspaceManifest,
  configuration: AnalyzeConfiguration,
  buffer?: { readonly fileName: string; readonly text: string },
): { context: WorkspaceAnalysisContext; tsconfig: string | null } {
  const inputs = compilerInputs(root, workspace, configuration);
  const realProjectRoot = ts.sys.realpath?.(root) ?? root;
  if (
    buffer &&
    !inputs.rootNames.includes(buffer.fileName) &&
    SOURCE_EXTENSION.test(buffer.fileName) &&
    isWithin(workspace.directory, buffer.fileName) &&
    !sourceExclusions(workspace.directory, configuration.exclude)(buffer.fileName) &&
    !new GitIgnoreHierarchy(root).ignores(buffer.fileName)
  ) {
    inputs.rootNames.push(buffer.fileName);
    inputs.rootNames.sort((left, right) => left.localeCompare(right));
  }
  const compilerHost = ts.createCompilerHost(inputs.options, true);
  if (buffer) {
    const sameFile = (fileName: string) => path.resolve(fileName) === buffer.fileName;
    const { fileExists, readFile, getSourceFile } = compilerHost;
    compilerHost.fileExists = (fileName) => sameFile(fileName) || fileExists(fileName);
    compilerHost.readFile = (fileName) => (sameFile(fileName) ? buffer.text : readFile(fileName));
    compilerHost.getSourceFile = (fileName, languageVersion, ...rest) =>
      sameFile(fileName)
        ? ts.createSourceFile(fileName, buffer.text, languageVersion, true)
        : getSourceFile(fileName, languageVersion, ...rest);
  }
  const moduleResolutionCache = ts.createModuleResolutionCache(
    workspace.directory,
    (fileName) => compilerHost.getCanonicalFileName(fileName),
    inputs.options,
  );
  compilerHost.resolveModuleNameLiterals = (
    moduleLiterals,
    containingFile,
    redirectedReference,
    options,
  ) =>
    moduleLiterals.map((moduleLiteral) => {
      const resolution = ts.resolveModuleName(
        moduleLiteral.text,
        containingFile,
        options,
        compilerHost,
        moduleResolutionCache,
        redirectedReference,
      );
      const resolved = resolution.resolvedModule;
      if (!resolved) return resolution;
      const realPath = ts.sys.realpath?.(resolved.resolvedFileName) ?? resolved.resolvedFileName;
      const relativeToProject = path.relative(realProjectRoot, realPath);
      const isProjectFile =
        relativeToProject !== ".." &&
        !relativeToProject.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativeToProject) &&
        !relativeToProject.split(path.sep).includes("node_modules");
      return isProjectFile ? resolution : { ...resolution, resolvedModule: undefined };
    });
  const program = ts.createProgram({
    rootNames: inputs.rootNames,
    options: inputs.options,
    host: compilerHost,
  });
  const sourceFileSet = new Set(inputs.rootNames.map((filePath) => path.resolve(filePath)));
  const sourceFiles = program
    .getSourceFiles()
    .filter((sourceFile) => sourceFileSet.has(path.resolve(sourceFile.fileName)))
    .sort((left, right) => left.fileName.localeCompare(right.fileName));
  return {
    context: {
      root,
      workspace,
      program,
      checker: program.getTypeChecker(),
      sourceFiles,
      configuration,
    },
    tsconfig: inputs.tsconfig,
  };
}

export function workspaceRelativeFile(
  context: Pick<WorkspaceAnalysisContext, "workspace">,
  filePath: string,
): string {
  return normalizeRelative(context.workspace.directory, filePath) || path.basename(filePath);
}
