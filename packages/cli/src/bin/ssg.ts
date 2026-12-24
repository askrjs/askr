#!/usr/bin/env node

import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "tsx/esm/api";
import { isDirectExecution } from "./is-direct-execution";
import { generateSitemap, removeGeneratedSitemap, type SitemapConfig } from "../ssg/sitemap";
import {
  copyTargetIntoStage,
  createSiblingStage,
  publishStagedDirectory,
  type DirectoryTargetSnapshot,
} from "../directory-swap";
import { inspectSsgDocuments } from "../ssg/documents";
import { assertReplaceableOutputDirectory } from "../ssg/output-ownership";
import {
  removeSsgOutputReport,
  writeSsgOutputReport,
  type SsgOutputReportConfig,
} from "../ssg/output-report";

type CliIo = Pick<Console, "error" | "log">;

interface ParsedSsgArgs {
  configPath: string;
  outputDir: string;
  workers: number | "auto";
  incremental: boolean;
  changedKeys: string[];
  changedRoutes: string[];
  forceFull: boolean;
  help: boolean;
  errors: string[];
}

interface LoadedConfig {
  registry?: unknown;
  seed?: unknown;
  dataOverrides?: unknown;
  concurrency?: number;
  document?: unknown;
  assets?: unknown[];
  siteUrl?: string;
  sitemap?: SitemapConfig | false;
  outputReport?: SsgOutputReportConfig | false;
}

interface RouteResult {
  path: string;
  filePath: string;
  status: string;
  error?: string;
}

interface GenerateResult {
  mode: string;
  successful: number;
  totalRoutes: number;
  failed: number;
  rebuilt: number;
  skipped: number;
  removed: number;
  cacheHits: number;
  routes: RouteResult[];
}

interface StaticGen {
  generate(options: ReturnType<typeof toGenerateOptions>): Promise<GenerateResult>;
}

interface SsgDeps {
  cwd?: () => string;
  now?: () => number;
  existsSync?: typeof existsSync;
  importConfig?: (filePath: string) => Promise<unknown>;
  createStaticGen?: (options: {
    registry?: unknown;
    outputDir: string;
    seed?: unknown;
    dataOverrides?: unknown;
    concurrency?: number;
    parallelism: number | "auto";
    document?: unknown;
    assets?: unknown[];
  }) => StaticGen;
}

const helpText = `
askr ssg - Static Site Generation for Askr

Usage:
  askr ssg --config <path> --output <dir> [--incremental]

Options:
  --config <path>         Path to SSG config file (TypeScript module)
  --output <dir>          Output directory for generated HTML
  --workers <n|auto>      Preferred render worker count for SSG throughput
  --incremental           Use incremental generation if a manifest exists
  --changed-key <key>     Mark an invalidation key as changed (repeatable)
  --changed-route <path>  Mark a concrete route path as changed (repeatable)
  --force-full            Force a full rebuild even with incremental flags
  --help                  Show this help message

Examples:
  askr ssg --config ./ssg.config.ts --output ./dist/static
  askr ssg --config ./ssg.config.ts --output ./dist/static --incremental
`;

const defaultDeps: Required<Pick<SsgDeps, "cwd" | "existsSync" | "now">> = {
  cwd: () => process.cwd(),
  now: () => Date.now(),
  existsSync,
};

async function importProjectConfig(filePath: string): Promise<{
  module: unknown;
  unregister: () => Promise<void>;
}> {
  const tsconfig = resolve(dirname(filePath), "tsconfig.json");
  const unregister = register(existsSync(tsconfig) ? { tsconfig } : undefined);

  try {
    return {
      module: await import(pathToFileURL(filePath).href),
      unregister,
    };
  } catch (error) {
    await unregister();
    throw error;
  }
}

async function loadCreateStaticGen(): Promise<NonNullable<SsgDeps["createStaticGen"]>> {
  const mod = (await import("@askrjs/askr/ssg")) as {
    createStaticGen?: SsgDeps["createStaticGen"];
  };
  if (typeof mod.createStaticGen !== "function") {
    throw new Error("Failed to load createStaticGen from @askrjs/askr/ssg");
  }
  return mod.createStaticGen;
}

export function parseCliArgs(args: string[]): ParsedSsgArgs {
  const parsed: ParsedSsgArgs = {
    configPath: "",
    outputDir: "",
    workers: 1,
    incremental: false,
    changedKeys: [],
    changedRoutes: [],
    forceFull: false,
    help: false,
    errors: [],
  };

  const valueFor = (index: number, option: string): string | undefined => {
    const value = args[index + 1];
    if (!value || value.startsWith("-")) {
      parsed.errors.push(`Missing value for ${option}`);
      return undefined;
    }
    return value;
  };

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--config") {
      const value = valueFor(i, "--config");
      if (value) {
        parsed.configPath = value;
        i += 1;
      }
    } else if (args[i] === "--output") {
      const value = valueFor(i, "--output");
      if (value) {
        parsed.outputDir = value;
        i += 1;
      }
    } else if (args[i] === "--workers") {
      const value = valueFor(i, "--workers");
      if (value) {
        if (value === "auto") parsed.workers = "auto";
        else {
          const workers = Number(value);
          if (!Number.isSafeInteger(workers) || workers < 1) {
            parsed.errors.push("--workers must be 'auto' or a positive integer");
          } else parsed.workers = workers;
        }
        i += 1;
      }
    } else if (args[i] === "--changed-key") {
      const value = valueFor(i, "--changed-key");
      if (value) {
        parsed.changedKeys.push(value);
        i += 1;
      }
    } else if (args[i] === "--changed-route") {
      const value = valueFor(i, "--changed-route");
      if (value) {
        parsed.changedRoutes.push(value);
        i += 1;
      }
    } else if (args[i] === "--incremental") {
      parsed.incremental = true;
    } else if (args[i] === "--force-full") {
      parsed.forceFull = true;
    } else if (args[i] === "--help" || args[i] === "-h") {
      parsed.help = true;
    } else parsed.errors.push(`Unknown option: ${args[i]}`);
  }

  return parsed;
}

function toGenerateOptions(args: ParsedSsgArgs) {
  return {
    mode: args.incremental ? "incremental" : "full",
    changedKeys: args.changedKeys,
    changedRoutes: args.changedRoutes,
    forceFull: args.forceFull,
  };
}

function printSummary(
  io: CliIo,
  outputDir: string,
  durationSeconds: string,
  result: GenerateResult,
  sitemapPath?: string,
  reportPath?: string,
): void {
  io.log("");
  io.log(`Generation complete in ${durationSeconds}s`);
  io.log(`   Mode:      ${result.mode}`);
  io.log(`   Generated: ${result.successful}/${result.totalRoutes} routes`);
  io.log(`   Failed:    ${result.failed} routes`);
  io.log(`   Rebuilt:   ${result.rebuilt} routes`);
  io.log(`   Skipped:   ${result.skipped} routes`);
  io.log(`   Removed:   ${result.removed} routes`);
  io.log(`   CacheHit:  ${result.cacheHits} routes`);
  io.log(`   Output:    ${outputDir}`);
  io.log(`   Metadata:  ${outputDir}/metadata.json`);
  if (sitemapPath) io.log(`   Sitemap:   ${sitemapPath}`);
  if (reportPath) io.log(`   Report:    ${reportPath}`);
  io.log("");
}

export async function runSsgCli(
  args: string[] = process.argv.slice(2),
  deps: SsgDeps = {},
  io: CliIo = console,
): Promise<number> {
  const parsed = parseCliArgs(args);
  if (parsed.help) {
    io.log(helpText);
    return 0;
  }

  if (parsed.errors.length > 0) {
    for (const error of parsed.errors) io.error(`Error: ${error}`);
    return 1;
  }

  if (!parsed.configPath) {
    io.error("Error: --config argument is required");
    return 1;
  }

  if (!parsed.configPath.endsWith(".ts")) {
    io.error("Error: --config must point to a TypeScript file (.ts)");
    return 1;
  }

  if (!parsed.outputDir) {
    io.error("Error: --output argument is required");
    return 1;
  }

  const resolvedDeps = { ...defaultDeps, ...deps };
  const resolvedConfigPath = resolve(resolvedDeps.cwd(), parsed.configPath);
  const resolvedOutputDir = resolve(resolvedDeps.cwd(), parsed.outputDir);
  const configWithinOutput = path.relative(resolvedOutputDir, resolvedConfigPath);
  if (
    resolvedOutputDir === path.resolve(resolvedDeps.cwd()) ||
    (!configWithinOutput.startsWith("..") && !path.isAbsolute(configWithinOutput))
  ) {
    io.error("Error: --output must not contain the project or SSG config file");
    return 1;
  }

  if (!resolvedDeps.existsSync(resolvedConfigPath)) {
    io.error(`Error: Config file not found: ${resolvedConfigPath}`);
    return 1;
  }

  try {
    await assertReplaceableOutputDirectory(
      resolvedOutputDir,
      parsed.incremental && !parsed.forceFull,
    );
  } catch (error) {
    io.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  let unregisterProjectLoader: (() => Promise<void>) | undefined;
  let cliStagingDir: string | undefined;
  let incrementalSnapshot: DirectoryTargetSnapshot | null | undefined;
  try {
    io.log(`Loading config: ${resolvedConfigPath}`);

    let imported: unknown;
    if (deps.importConfig) {
      imported = await deps.importConfig(resolvedConfigPath);
    } else {
      const loaded = await importProjectConfig(resolvedConfigPath);
      imported = loaded.module;
      unregisterProjectLoader = loaded.unregister;
    }
    const configModule = imported as {
      default?: LoadedConfig;
      staticConfig?: LoadedConfig;
      registry?: unknown;
      seed?: unknown;
      dataOverrides?: unknown;
      concurrency?: number;
      document?: unknown;
      assets?: unknown[];
      siteUrl?: string;
      sitemap?: SitemapConfig | false;
      outputReport?: SsgOutputReportConfig | false;
    };
    const candidate = configModule.default ?? configModule.staticConfig ?? configModule;

    if (candidate.registry === undefined) {
      io.error("Error: Config must provide a registry route source");
      return 1;
    }
    const config = candidate as LoadedConfig;

    if (config.sitemap !== false && !config.siteUrl) {
      io.error("Error: Config must provide siteUrl to generate sitemap.xml, or set sitemap: false");
      return 1;
    }

    io.log("Generating registered routes...");

    const createStaticGen =
      typeof resolvedDeps.createStaticGen === "function"
        ? resolvedDeps.createStaticGen
        : await loadCreateStaticGen();

    const routeSource = { registry: config.registry };

    cliStagingDir = await createSiblingStage(resolvedOutputDir, "askr-ssg");
    if (parsed.incremental && !parsed.forceFull) {
      incrementalSnapshot = await copyTargetIntoStage(resolvedOutputDir, cliStagingDir);
    }
    const generationOutputDir = cliStagingDir;

    const ssg = createStaticGen({
      ...routeSource,
      outputDir: generationOutputDir,
      seed: config.seed,
      dataOverrides: config.dataOverrides,
      concurrency: config.concurrency,
      parallelism: parsed.workers,
      document: config.document,
      assets: config.assets,
    });

    const startTime = resolvedDeps.now();
    const result = await ssg.generate(toGenerateOptions(parsed));
    const inspections =
      result.failed === 0
        ? await inspectSsgDocuments(generationOutputDir, result.routes)
        : new Map();
    const inspectedRoutes = result.routes.map((route) => ({
      ...route,
      ...(inspections.get(route.path)?.canonical
        ? { canonical: inspections.get(route.path)?.canonical }
        : {}),
    }));
    const sitemapPath =
      result.failed === 0 && config.sitemap !== false && config.siteUrl
        ? await generateSitemap(
            generationOutputDir,
            config.siteUrl,
            inspectedRoutes,
            config.sitemap,
          )
        : undefined;
    if (result.failed === 0 && config.sitemap === false) {
      await removeGeneratedSitemap(generationOutputDir, config.siteUrl);
    }
    const reportPath =
      result.failed === 0 && config.outputReport !== false
        ? await writeSsgOutputReport(
            generationOutputDir,
            result.routes,
            inspections,
            config.outputReport,
          )
        : undefined;
    if (result.failed === 0 && config.outputReport === false) {
      await removeSsgOutputReport(generationOutputDir);
    }
    if (result.failed === 0 && cliStagingDir) {
      const stageHasRepository = existsSync(path.join(cliStagingDir, ".git"));
      // Rendering takes time: something else may have filled the directory.
      await publishStagedDirectory(
        cliStagingDir,
        resolvedOutputDir,
        incrementalSnapshot,
        // The stage of an incremental build has a copy, unless it came later.
        (target) => assertReplaceableOutputDirectory(target, stageHasRepository),
      );
      cliStagingDir = undefined;
    }
    const duration = ((resolvedDeps.now() - startTime) / 1000).toFixed(2);

    printSummary(
      io,
      resolvedOutputDir,
      duration,
      result,
      sitemapPath
        ? path.join(resolvedOutputDir, path.relative(generationOutputDir, sitemapPath))
        : undefined,
      reportPath
        ? path.join(resolvedOutputDir, path.relative(generationOutputDir, reportPath))
        : undefined,
    );

    if (result.failed > 0) {
      io.log("Errors encountered:");
      for (const route of result.routes) {
        if (route.status === "error") {
          io.log(`   ${route.path}: ${route.error}`);
        }
      }
      io.log("");
      return 1;
    }

    return 0;
  } catch (error) {
    // The stage is about to be deleted: name the directory it stands in for.
    const report = (text: string) =>
      io.error(cliStagingDir ? text.replaceAll(cliStagingDir, resolvedOutputDir) : text);
    io.error("Generation failed:");
    report(error instanceof Error ? error.message : String(error));
    if (error instanceof Error && error.stack) report(error.stack);
    return 1;
  } finally {
    if (cliStagingDir) {
      await fs.rm(cliStagingDir, { recursive: true, force: true });
    }
    await unregisterProjectLoader?.();
  }
}

async function main(): Promise<void> {
  const code = await runSsgCli(process.argv.slice(2));
  process.exit(code);
}

if (isDirectExecution(import.meta.url)) {
  void main();
}
