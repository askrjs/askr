#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import { runAndExit } from "./exit";
import { isDirectExecution } from "./is-direct-execution";
import { getCliVersion } from "./package-version";
import { keepLineEndings, writeFileChanges } from "../file-changes";
import { planProviderAuth } from "../generate/auth";
import {
  actionImports,
  AUTHORIZATION_PATH,
  planAuthorizations,
  planServerRegistry,
  SERVER_REGISTRY_PATH,
} from "../action-registries";

type CliIo = Pick<Console, "error" | "log">;
type WriteChanges = typeof writeFileChanges;

const BRANCH_CONFIG = {
  app: {
    badge: "app route",
    pagesDir: ["src", "pages", "app"],
    routesFile: ["src", "pages", "app", "_routes.tsx"],
  },
  public: {
    badge: "public route",
    pagesDir: ["src", "pages", "public"],
    routesFile: ["src", "pages", "public", "_routes.tsx"],
  },
} as const;

type BranchName = keyof typeof BRANCH_CONFIG;

interface ParsedArgs {
  branch: string;
  cwd: string;
  force: boolean;
  help: boolean;
  routePath: string;
  title: string;
  errors: string[];
  command: string;
  name: string;
  positionals: string[];
  origins: string[];
}

function helpText(): string {
  return [
    "askr add - Generate code into an existing Askr project",
    "",
    "Usage:",
    "  askr add page <name> [--branch app|public] [--cwd <dir>] [--title <title>] [--route <path>] [--force]",
    "  askr add action <name> --route <path> [--cwd <dir>] [--force]",
    "  askr add database postgres|sqlite [--cwd <dir>] [--force]",
    "  askr add auth auth0|microsoft|google|apple --origin <https://app.example> [--origin <https://preview.example>] [--cwd <dir>]",
    "",
    "Commands:",
    "  page      Scaffold a route page and register it in a route-first SPA branch",
    "  action    Scaffold a browser descriptor, server handler, registration, authorization, and test",
    "  database  Scaffold a dialect-specific Askr ORM database definition",
    "  auth      Register a server-owned provider session and typed client binding",
    "",
    "Options:",
    "  --branch <name>  Route branch to target (default: app)",
    "  --cwd <dir>      Project directory (default: current directory)",
    "  --title <text>   Override the generated page title",
    "  --route <path>   Override the generated route path",
    "  --origin <url>   Exact HTTPS application origin for provider-console instructions; repeat for environments",
    "  --force          Overwrite existing generated files; a registered page keeps its route",
    "  --help           Show this help message",
    "",
    "Examples:",
    "  askr add page audit-log",
    "  askr add page ops/audit-log --branch public",
    '  askr add page approvals --title "Human approvals" --route /app/approvals',
    "  askr add action approve-request --route /requests/{id}",
    "  askr add database sqlite",
    "",
    "Notes:",
    "  Page generation supports route-first SPA projects created from `askr create spa`.",
    "  Action generation supports projects created from `askr create full-stack`.",
  ].join("\n");
}

function parseArgs(args: string[]): ParsedArgs {
  const positional: string[] = [];
  const parsed = {
    branch: "app",
    cwd: process.cwd(),
    force: false,
    help: false,
    routePath: "",
    title: "",
    errors: [] as string[],
    origins: [] as string[],
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--force") {
      parsed.force = true;
    } else if (arg === "--origin") {
      if (index + 1 >= args.length || args[index + 1].startsWith("-")) {
        parsed.errors.push("Missing value for --origin");
      } else {
        parsed.origins.push(args[index + 1]);
        index += 1;
      }
    } else if (arg === "--branch") {
      if (index + 1 >= args.length || args[index + 1].startsWith("-")) {
        parsed.errors.push("Missing value for --branch");
      } else {
        parsed.branch = args[index + 1];
        index += 1;
      }
    } else if (arg === "--cwd") {
      if (index + 1 >= args.length || args[index + 1].startsWith("-")) {
        parsed.errors.push("Missing value for --cwd");
      } else {
        parsed.cwd = args[index + 1];
        index += 1;
      }
    } else if (arg === "--title") {
      if (index + 1 >= args.length || args[index + 1].startsWith("-")) {
        parsed.errors.push("Missing value for --title");
      } else {
        parsed.title = args[index + 1].trim();
        index += 1;
      }
    } else if (arg === "--route") {
      if (index + 1 >= args.length || args[index + 1].startsWith("-")) {
        parsed.errors.push("Missing value for --route");
      } else {
        parsed.routePath = args[index + 1].trim();
        index += 1;
      }
    } else if (arg.startsWith("-")) {
      parsed.errors.push(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  return {
    ...parsed,
    command: positional[0] || "",
    name: positional[1] || "",
    positionals: positional,
  };
}

async function pathExists(filePath: string): Promise<boolean> {
  return Boolean(await fs.stat(filePath).catch(() => null));
}

async function assertProjectFilePaths(
  projectRoot: string,
  filePaths: readonly string[],
): Promise<void> {
  const root = path.resolve(projectRoot);
  for (const filePath of filePaths) {
    const resolved = path.resolve(filePath);
    const relative = path.relative(root, resolved);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`Generated output must remain inside the project: ${filePath}`);
    }
    const parts = relative.split(path.sep).filter(Boolean);
    let current = root;
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      let stat;
      try {
        stat = await fs.lstat(current);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") break;
        throw error;
      }
      if (stat.isSymbolicLink())
        throw new Error(`Refusing symbolic link in generated output path: ${current}`);
      if (index < parts.length - 1 && !stat.isDirectory())
        throw new Error(`Generated output parent is not a directory: ${current}`);
      if (index === parts.length - 1 && !stat.isFile())
        throw new Error(`Generated output is not a regular file: ${current}`);
    }
  }
}

/** Writes each file with the line endings of the one it replaces. */
function keepingLineEndings(writeChanges: WriteChanges): WriteChanges {
  return async (changes, options) =>
    writeChanges(
      await Promise.all(
        changes.map(async (change) => ({
          ...change,
          content: keepLineEndings(
            change.content,
            await fs.readFile(change.filePath, "utf8").catch((error) => {
              if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
              throw error;
            }),
          ),
        })),
      ),
      options,
    );
}

function slugifySegment(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizePageSegments(input: string): string[] {
  const segments = input
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .map((segment) => slugifySegment(segment.trim()))
    .filter(Boolean);

  if (segments.length === 0 || segments.some((segment) => segment.startsWith("_"))) {
    return [];
  }

  return segments;
}

function toWords(segments: string[]): string[] {
  return segments.flatMap((segment) => segment.split("-").filter(Boolean));
}

function toTitleCase(words: string[]): string {
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function buildComponentName(segments: string[]): string {
  const name = `${toWords(segments)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("")}Page`;
  return /^[A-Za-z_$]/.test(name) ? name : `Page${name}`;
}

function escapeJsxText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("{", "&#123;")
    .replaceAll("}", "&#125;");
}

const RESERVED_IDENTIFIERS = new Set([
  "abstract",
  "any",
  "as",
  "asserts",
  "async",
  "await",
  "boolean",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "constructor",
  "continue",
  "debugger",
  "declare",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "get",
  "global",
  "if",
  "implements",
  "import",
  "in",
  "infer",
  "instanceof",
  "interface",
  "is",
  "keyof",
  "let",
  "module",
  "namespace",
  "never",
  "new",
  "null",
  "number",
  "object",
  "of",
  "package",
  "private",
  "protected",
  "public",
  "readonly",
  "require",
  "return",
  "set",
  "static",
  "string",
  "super",
  "switch",
  "symbol",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "unique",
  "unknown",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

function buildIdentifier(segments: string[]): string {
  const [first = "action", ...rest] = toWords(segments);
  const identifier = [
    first.toLowerCase(),
    ...rest.map((word) => word.charAt(0).toUpperCase() + word.slice(1)),
  ]
    .join("")
    .replace(/^[^a-z_$]/i, "action");
  return RESERVED_IDENTIFIERS.has(identifier) ? `_${identifier}` : identifier;
}

function renderActionDescriptor(options: {
  descriptorName: string;
  routePath: string;
  slug: string;
}): string {
  return [
    "import { defineAction } from '@askrjs/askr/actions';",
    "import { schema } from '@askrjs/schema';",
    "",
    `export const ${options.descriptorName}Route = ${JSON.stringify(options.routePath)};`,
    "",
    `export const ${options.descriptorName} = defineAction({`,
    `  id: '${options.slug}',`,
    "  input: schema.object({ value: schema.string({ minLength: 1 }) }),",
    "  invalidates: [],",
    "});",
    "",
  ].join("\n");
}

function renderActionHandler(options: {
  descriptorName: string;
  handlerName: string;
  slug: string;
}): string {
  return [
    "import type { InferSchema } from '@askrjs/schema';",
    `import { ${options.descriptorName} } from '../../actions/${options.slug}.js';`,
    "import type { AppDependencies } from '../dependencies.js';",
    "",
    `type Input = InferSchema<typeof ${options.descriptorName}.input>;`,
    "",
    `export async function ${options.handlerName}(`,
    "  _context: unknown,",
    "  input: Input,",
    "  deps: Pick<AppDependencies, 'actions'>,",
    ") {",
    "  await deps.actions.record({ action: " +
      JSON.stringify(options.slug) +
      ", value: input.value });",
    "  return { result: { accepted: true } };",
    "}",
    "",
  ].join("\n");
}

function renderActionTest(options: { descriptorName: string; slug: string }): string {
  return [
    "import { describe, expect, it } from 'vite-plus/test';",
    `import { ${options.descriptorName} } from '../../src/actions/${options.slug}.js';`,
    "",
    `describe('${options.slug} action', () => {`,
    "  it('should expose a browser-safe executable input contract', () => {",
    `    expect(${options.descriptorName}.id).toBe('${options.slug}');`,
    `    expect(${options.descriptorName}.input.safeParse({ value: 'example' }).success).toBe(true);`,
    `    expect(${options.descriptorName}.input.safeParse({ value: '' }).success).toBe(false);`,
    "  });",
    "});",
    "",
  ].join("\n");
}

function buildRoutePath(branch: BranchName, segments: string[], overridePath = ""): string {
  if (!overridePath) {
    const suffix = segments.join("/");
    return branch === "app" ? `/app/${suffix}` : `/${suffix}`;
  }

  const normalized = overridePath.startsWith("/") ? overridePath : `/${overridePath}`;
  if (branch === "app") {
    return normalized === "/app" || normalized.startsWith("/app/")
      ? normalized
      : `/app${normalized}`;
  }

  if (normalized === "/app" || normalized.startsWith("/app/")) {
    throw new Error("Public branch routes cannot live under /app.");
  }

  return normalized;
}

function toImportSpecifier(fromFile: string, toFile: string): string {
  const relativePath = path.relative(path.dirname(fromFile), toFile).replace(/\\/g, "/");
  const withoutExtension = relativePath.replace(/\.tsx$/i, "");
  return withoutExtension.startsWith(".") ? withoutExtension : `./${withoutExtension}`;
}

/** `ops-log` and `ops/log` share a name, and so may a page the file already imports. */
function unusedName(name: string, content: string): string {
  let candidate = name;
  for (let suffix = 2; new RegExp(`\\b${candidate}\\b`).test(content); suffix += 1) {
    candidate = `${name}${suffix}`;
  }
  return candidate;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The source with its comments blanked, so that what they hold does not count. */
function withoutComments(source: string): string {
  return source.replace(
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/.*/g,
    (_match, string: string | undefined) => string ?? "",
  );
}

/**
 * The name under which the route file already imports this page, and whether it
 * routes this path to it. `undefined` if the page needs importing, or is routed
 * elsewhere.
 */
function registeredPage(
  routeFileContent: string,
  options: { importSpecifier: string; routePath: string },
): { name: string; routed: boolean } | undefined {
  const code = withoutComments(routeFileContent);
  const name = new RegExp(
    `^import\\s+([\\w$]+)\\s+from\\s+(['"])${escapeRegExp(options.importSpecifier)}\\2`,
    "m",
  ).exec(code)?.[1];
  if (!name) return undefined;
  const path = `(['"\`])${escapeRegExp(options.routePath)}\\1`;
  const component = `${escapeRegExp(name)}(?![\\w$])`;
  if (new RegExp(`\\broute\\(\\s*${path}\\s*,\\s*${component}`).test(code))
    return { name, routed: true };
  const elsewhere =
    new RegExp(`\\broute\\([^,()]*,\\s*${component}`).test(code) ||
    new RegExp(`\\broute\\(\\s*${path}`).test(code);
  return elsewhere ? undefined : { name, routed: false };
}

function createUpdatedRouteFile(
  routeFileContent: string,
  options: { componentName: string; importSpecifier: string; routePath: string; imported: boolean },
): string {
  const normalized = routeFileContent.replace(/\r\n/g, "\n");
  const code = withoutComments(normalized);
  const importLine = `import ${options.componentName} from '${options.importSpecifier}';`;
  if (
    (!options.imported &&
      (code.includes(`from '${options.importSpecifier}';`) ||
        code.includes(`from "${options.importSpecifier}";`))) ||
    code.includes(`route('${options.routePath}',`) ||
    code.includes(`route("${options.routePath}",`)
  ) {
    throw new Error(`Route '${options.routePath}' is already registered.`);
  }

  const importMarker = "// askr:imports";
  const routeMarker = "  // askr:routes";
  if (normalized.split(importMarker).length !== 2 || normalized.split(routeMarker).length !== 2) {
    throw new Error(
      "Unsupported route file: expected exactly one // askr:imports and // askr:routes marker.",
    );
  }
  return `${normalized
    .replace(importMarker, options.imported ? importMarker : `${importMarker}\n${importLine}`)
    .replace(
      routeMarker,
      `${routeMarker}\n  route(${JSON.stringify(options.routePath)}, ${options.componentName});`,
    )
    .replace(/\n+$/, "")}\n`;
}

function renderPageFile(options: {
  badge: string;
  componentName: string;
  routePath: string;
  title: string;
}): string {
  return [
    "import {",
    "  Badge,",
    "  Card,",
    "  CardContent,",
    "  CardDescription,",
    "  CardHeader,",
    "  CardTitle,",
    "} from '@askrjs/themes/components';",
    "import { Stack } from '@askrjs/themes/components';",
    "",
    `export default function ${options.componentName}() {`,
    "  return (",
    '    <Stack gap="lg">',
    '      <section class="page-heading">',
    '        <Stack gap="sm">',
    `          <Badge>${options.badge}</Badge>`,
    `          <h1>${escapeJsxText(options.title)}</h1>`,
    '          <p class="lead">',
    `            Route-first scaffold for ${escapeJsxText(options.routePath)}. Keep adapters, queries, and mutations outside the page as this surface grows.`,
    "          </p>",
    "        </Stack>",
    "      </section>",
    "",
    "      <Card>",
    "        <CardHeader>",
    "          <CardTitle>Next step</CardTitle>",
    "          <CardDescription>",
    "            Move view logic into feature folders and keep loading, empty, error, and success states explicit.",
    "          </CardDescription>",
    "        </CardHeader>",
    "        <CardContent>",
    '          <Stack gap="md">',
    "            <p>Start with a focused feature boundary instead of inline data fetching.</p>",
    "            <p>Prefer resource(), derive(), and For once the page takes on real state.</p>",
    "          </Stack>",
    "        </CardContent>",
    "      </Card>",
    "    </Stack>",
    "  );",
    "}",
    "",
  ].join("\n");
}

async function addPage(parsed: ParsedArgs, io: CliIo, writeChanges: WriteChanges): Promise<number> {
  if (!parsed.name) {
    io.error("Page name is required.");
    return 1;
  }

  const branch = parsed.branch.toLowerCase() as BranchName;
  const branchConfig = BRANCH_CONFIG[branch];
  if (!branchConfig) {
    io.error(`Unsupported branch '${parsed.branch}'. Use app or public.`);
    return 1;
  }

  const segments = normalizePageSegments(parsed.name);
  if (segments.length === 0) {
    io.error("Page name must contain at least one non-empty path segment.");
    return 1;
  }

  const projectRoot = path.resolve(parsed.cwd);
  const routesFile = path.join(projectRoot, ...branchConfig.routesFile);
  if (!(await pathExists(routesFile))) {
    io.error(`Unsupported project layout. Expected route file: ${routesFile}`);
    io.error(
      "askr add page currently supports route-first SPA projects created by `askr create spa`.",
    );
    return 1;
  }

  const pageFile = path.join(projectRoot, ...branchConfig.pagesDir, ...segments).concat(".tsx");
  try {
    await assertProjectFilePaths(projectRoot, [routesFile, pageFile]);
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if ((await pathExists(pageFile)) && !parsed.force) {
    io.error(`Page file already exists: ${pageFile}`);
    io.error("Pass --force to overwrite the existing file.");
    return 1;
  }

  const title = parsed.title || toTitleCase(toWords(segments));
  let componentName = buildComponentName(segments);
  let routePath = "";
  try {
    routePath = buildRoutePath(branch, segments, parsed.routePath);
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const importSpecifier = toImportSpecifier(routesFile, pageFile);
  let routeFileContent = "";
  let updatedRoutes = "";
  try {
    routeFileContent = await fs.readFile(routesFile, "utf8");
    // `--force` replaces a registered page, whose registration then stays.
    const registered = parsed.force
      ? registeredPage(routeFileContent, { importSpecifier, routePath })
      : undefined;
    componentName = registered?.name ?? unusedName(componentName, routeFileContent);
    if (!registered?.routed)
      updatedRoutes = createUpdatedRouteFile(routeFileContent, {
        componentName,
        importSpecifier,
        routePath,
        imported: registered !== undefined,
      });
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  try {
    await writeChanges([
      {
        filePath: pageFile,
        content: renderPageFile({
          badge: branchConfig.badge,
          componentName,
          routePath,
          title,
        }),
      },
      ...(updatedRoutes
        ? [{ filePath: routesFile, content: updatedRoutes, expectedContent: routeFileContent }]
        : []),
    ]);
  } catch (error) {
    io.error("Failed to write generated page artifacts.");
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  io.log(`Added ${branch} page '${title}'.`);
  io.log(`  File: ${path.relative(projectRoot, pageFile).replace(/\\/g, "/")}`);
  io.log(`  Route: ${routePath}`);
  io.log(`  Router: ${path.relative(projectRoot, routesFile).replace(/\\/g, "/")}`);
  return 0;
}

/** Imports of action modules that no longer exist, which the CLI leaves in place. */
async function missingActionImports(
  projectRoot: string,
  files: readonly (readonly [string, string])[],
): Promise<string[]> {
  const missing: string[] = [];
  for (const [filePath, content] of files) {
    for (const module of actionImports(filePath, content)) {
      const candidates = [`${module}.ts`, `${module}.tsx`, module];
      const found = await Promise.all(
        candidates.map((candidate) => pathExists(path.join(projectRoot, candidate))),
      );
      if (!found.includes(true))
        missing.push(`${filePath} still imports ${module}.ts, which does not exist.`);
    }
  }
  return missing;
}

async function addAction(
  parsed: ParsedArgs,
  io: CliIo,
  writeChanges: WriteChanges,
): Promise<number> {
  if (!parsed.name) {
    io.error("Action name is required.");
    return 1;
  }
  if (!parsed.routePath || !parsed.routePath.startsWith("/")) {
    io.error("Action generation requires an absolute --route path.");
    return 1;
  }

  const segments = normalizePageSegments(parsed.name);
  if (segments.length === 0) {
    io.error("Action name must contain at least one non-empty path segment.");
    return 1;
  }

  const projectRoot = path.resolve(parsed.cwd);
  const slug = segments.join("-");
  const handlerName = buildIdentifier(segments);
  const descriptorName = `${handlerName}Action`;
  const descriptorFile = path.join(projectRoot, "src", "actions", `${slug}.ts`);
  const handlerFile = path.join(projectRoot, "src", "server", "actions", `${slug}.ts`);
  const registryFile = path.join(projectRoot, SERVER_REGISTRY_PATH);
  const authorizationFile = path.join(projectRoot, AUTHORIZATION_PATH);
  const testFile = path.join(projectRoot, "tests", "actions", `${slug}.test.ts`);

  try {
    await assertProjectFilePaths(projectRoot, [
      descriptorFile,
      handlerFile,
      registryFile,
      authorizationFile,
      testFile,
    ]);
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (!(await pathExists(registryFile)) || !(await pathExists(authorizationFile))) {
    io.error("Unsupported project layout. Expected an `askr create full-stack` project.");
    return 1;
  }
  const existing = await Promise.all([descriptorFile, handlerFile, testFile].map(pathExists));
  if (!parsed.force && existing.includes(true)) {
    io.error(`Action '${slug}' already exists. Pass --force to replace its generated files.`);
    return 1;
  }

  let warnings: string[] = [];
  try {
    const [registryContent, authorizationContent] = await Promise.all([
      fs.readFile(registryFile, "utf8"),
      fs.readFile(authorizationFile, "utf8"),
    ]);
    const edit = { slug, descriptorName, handlerName, routePath: parsed.routePath };
    const registry = planServerRegistry(registryContent, edit);
    const authorizations = planAuthorizations(authorizationContent, edit);
    if (!registry.ok || !authorizations.ok) {
      for (const [file, plan] of [
        [SERVER_REGISTRY_PATH, registry],
        [AUTHORIZATION_PATH, authorizations],
      ] as const) {
        if (plan.ok) continue;
        io.error(`Cannot safely update ${file}: ${plan.reason}.`);
        io.error(`Edit ${file} by hand:`);
        for (const line of plan.steps) io.error(`  ${line}`);
      }
      io.error("Nothing was written. Make those edits, then run the same command again.");
      return 1;
    }
    await writeChanges([
      {
        filePath: descriptorFile,
        content: renderActionDescriptor({ descriptorName, routePath: parsed.routePath, slug }),
      },
      {
        filePath: handlerFile,
        content: renderActionHandler({ descriptorName, handlerName, slug }),
      },
      { filePath: testFile, content: renderActionTest({ descriptorName, slug }) },
      { filePath: registryFile, content: registry.content, expectedContent: registryContent },
      {
        filePath: authorizationFile,
        content: authorizations.content,
        expectedContent: authorizationContent,
      },
    ]);
    warnings = await missingActionImports(projectRoot, [
      [SERVER_REGISTRY_PATH, registry.content],
      [AUTHORIZATION_PATH, authorizations.content],
    ]);
  } catch (error) {
    io.error("Failed to write generated action artifacts.");
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  io.log(`Added action '${slug}' for ${parsed.routePath}.`);
  io.log(`  Descriptor: ${path.relative(projectRoot, descriptorFile).replace(/\\/g, "/")}`);
  io.log(`  Handler: ${path.relative(projectRoot, handlerFile).replace(/\\/g, "/")}`);
  io.log(`  Test: ${path.relative(projectRoot, testFile).replace(/\\/g, "/")}`);
  for (const warning of warnings) io.log(`  Warning: ${warning}`);
  return 0;
}

async function addDatabase(
  parsed: ParsedArgs,
  io: CliIo,
  writeChanges: WriteChanges,
): Promise<number> {
  if (parsed.name !== "postgres" && parsed.name !== "sqlite") {
    io.error("Database dialect must be `postgres` or `sqlite`.");
    return 1;
  }
  const projectRoot = path.resolve(parsed.cwd);
  const manifestFile = path.join(projectRoot, "package.json");
  const definitionFile = path.join(projectRoot, "src", "database", "index.ts");
  const generatedFile = path.join(projectRoot, "src", "database", "generated.ts");
  const migrationKeep = path.join(projectRoot, "src", "database", "migrations", ".gitkeep");
  const environmentFile = path.join(projectRoot, ".env.example");
  try {
    await assertProjectFilePaths(projectRoot, [
      manifestFile,
      definitionFile,
      generatedFile,
      migrationKeep,
      environmentFile,
    ]);
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (!(await pathExists(manifestFile))) {
    io.error("Database generation requires a project package.json.");
    return 1;
  }
  if (!parsed.force && ((await pathExists(definitionFile)) || (await pathExists(generatedFile)))) {
    io.error("Database files already exist. Pass --force to replace generated scaffolding.");
    return 1;
  }
  try {
    const manifestContent = await fs.readFile(manifestFile, "utf8");
    // Some editors save a byte-order mark. It is not JSON, but the file keeps it.
    const bom = manifestContent.startsWith("\uFEFF") ? "\uFEFF" : "";
    const manifest = JSON.parse(manifestContent.slice(bom.length)) as {
      dependencies?: Record<string, string>;
    };
    manifest.dependencies = {
      "@askrjs/orm": `>=0.5.0 <0.6.0 || ^${getCliVersion()}`,
      ...(parsed.name === "postgres" ? { pg: "^8.23.1", "pg-query-stream": "^4.17.1" } : {}),
      ...manifest.dependencies,
    };
    manifest.dependencies = Object.fromEntries(
      Object.entries(manifest.dependencies).sort(([left], [right]) => left.localeCompare(right)),
    );
    const currentEnvironment = await fs.readFile(environmentFile, "utf8").catch((error) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    });
    const environmentLines =
      parsed.name === "postgres"
        ? [
            "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app",
            "DATABASE_SHADOW_URL=postgres://postgres:postgres@localhost:5432/app_shadow",
          ]
        : ["DATABASE_PATH=./data/app.sqlite"];
    const existingEnvironmentKeys = new Set(
      (currentEnvironment ?? "")
        .split(/\r?\n/)
        .flatMap((line) => /^\uFEFF?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1] ?? []),
    );
    const additions = environmentLines.filter(
      (line) => !existingEnvironmentKeys.has(line.slice(0, line.indexOf("="))),
    );
    const environment = `${currentEnvironment ?? ""}${currentEnvironment && !currentEnvironment.endsWith("\n") ? "\n" : ""}${additions.join("\n")}${additions.length ? "\n" : ""}`;
    const driverImport = parsed.name;
    const definition = [
      "import { defineDatabase } from '@askrjs/orm';",
      `import { ${driverImport} } from '@askrjs/orm/${driverImport}';`,
      "import { generated } from './generated.js';",
      "",
      "export const database = defineDatabase({",
      `  driver: ${driverImport}(),`,
      "  tables: {},",
      "  queries: {},",
      "  generated,",
      "});",
      "",
    ].join("\n");
    const generated = [
      "import type { GeneratedDatabaseArtifact } from '@askrjs/orm';",
      "",
      "// Generated by `askr database generate`; commit this file.",
      "export const generated = {",
      "  manifest: { migrations: [] },",
      "  queries: {},",
      "} as const satisfies GeneratedDatabaseArtifact;",
      "",
    ].join("\n");
    await writeChanges([
      { filePath: definitionFile, content: definition },
      { filePath: generatedFile, content: generated },
      { filePath: migrationKeep, content: "" },
      {
        filePath: environmentFile,
        content: environment,
        expectedContent: currentEnvironment,
      },
      {
        filePath: manifestFile,
        content: `${bom}${JSON.stringify(manifest, null, /^([ \t]+)"/m.exec(manifestContent)?.[1] ?? 2)}\n`,
        expectedContent: manifestContent,
      },
    ]);
  } catch (error) {
    io.error("Failed to write generated database artifacts.");
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  io.log(`Added ${parsed.name} database support.`);
  io.log("  Definition: src/database/index.ts");
  io.log("  Migrations: src/database/migrations");
  return 0;
}

export async function runAddCli(
  args: string[] = process.argv.slice(2),
  io: CliIo = console,
  writeChanges: WriteChanges = writeFileChanges,
): Promise<number> {
  const parsed = parseArgs(args);
  const write = keepingLineEndings(writeChanges);

  if (parsed.errors.length > 0) {
    for (const message of parsed.errors) {
      io.error(message);
    }
    return 1;
  }

  if (!parsed.command || parsed.help) {
    io.log(helpText());
    return 0;
  }

  if (parsed.positionals.length !== 2 || !parsed.name) {
    io.error("A command and exactly one generator name are required.");
    return 1;
  }

  if (parsed.command === "page") {
    return addPage(parsed, io, write);
  }

  if (parsed.command === "action") {
    return addAction(parsed, io, write);
  }

  if (parsed.command === "database") {
    return addDatabase(parsed, io, write);
  }

  if (parsed.command === "auth") {
    try {
      if (parsed.force)
        throw new Error(
          "Auth generation does not overwrite custom wiring with --force; review it manually.",
        );
      const plan = await planProviderAuth(path.resolve(parsed.cwd), parsed.name, parsed.origins);
      await write(plan.changes);
      for (const message of plan.messages) io.log(message);
      return 0;
    } catch (error) {
      io.error("Failed to generate provider auth.");
      io.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  io.error(`Unknown add command: ${parsed.command}`);
  io.error("Run `askr add --help` to see available commands.");
  return 1;
}

if (isDirectExecution(import.meta.url)) {
  void runAndExit(() => runAddCli(process.argv.slice(2)));
}
