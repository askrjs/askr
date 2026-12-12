import { existsSync } from "node:fs";
import path from "node:path";
import type { defineRule } from "vite-plus/lint/plugins";
import { readAnalyzeConfiguration } from "./project";
import { createProjectContexts, projectConfiguration } from "./project-contexts";
import type { AnalyzeDiagnostic, AnalyzeRule } from "./types";
import { discoverWorkspaceProject } from "./workspaces";

type LintContext = Parameters<NonNullable<Parameters<typeof defineRule>[0]["create"]>>[0];
type Program = LintContext["sourceCode"]["ast"];

function fileKey(fileName: string): string {
  const resolved = path.resolve(fileName);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function contains(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

type RuleFindings = Map<string, AnalyzeDiagnostic[]>;

class ProjectAnalysis {
  readonly #contexts;
  readonly #sources = new Map<string, string>();
  readonly #findings = new Map<string, RuleFindings>();

  constructor(contexts: ReturnType<typeof createProjectContexts>) {
    this.#contexts = contexts;
    for (const { context } of contexts) {
      for (const source of context.sourceFiles) {
        this.#sources.set(fileKey(source.fileName), source.text);
      }
    }
  }

  sourceText(file: string): string | undefined {
    return this.#sources.get(fileKey(file));
  }

  diagnostics(rule: AnalyzeRule, file: string): readonly AnalyzeDiagnostic[] {
    const key = fileKey(file);
    if (!this.#sources.has(key)) return [];
    let findings = this.#findings.get(rule.id);
    if (!findings) {
      findings = new Map();
      for (const { context, workspace } of this.#contexts) {
        for (const diagnostic of rule.analyze(context)) {
          const target = fileKey(path.resolve(workspace.directory, diagnostic.file));
          const entries = findings.get(target) ?? [];
          entries.push(diagnostic);
          findings.set(target, entries);
        }
      }
      this.#findings.set(rule.id, findings);
    }
    return findings.get(key) ?? [];
  }
}

class LintPass {
  readonly #project;
  readonly #configuration;
  readonly #onDisk: ProjectAnalysis;
  readonly visited = new Set<string>();

  constructor(file: string, settings: unknown) {
    this.#project = discoverWorkspaceProject({ cwd: path.dirname(file), workspacePatterns: [] });
    this.#configuration =
      settings === undefined
        ? projectConfiguration(this.#project)
        : readAnalyzeConfiguration({ askr: { analyze: settings } });
    this.#onDisk = new ProjectAnalysis(createProjectContexts(this.#project, this.#configuration));
  }

  covers(file: string): boolean {
    return contains(this.#project.root, file);
  }

  forSource(file: string, text: string): ProjectAnalysis {
    this.visited.add(fileKey(file));
    const original = this.#onDisk.sourceText(file);
    if (original === text || (original === undefined && existsSync(file))) return this.#onDisk;
    return new ProjectAnalysis(
      createProjectContexts(this.#project, this.#configuration, { fileName: file, text }),
    );
  }
}

interface FileVisit {
  readonly file: string;
  readonly text: string;
  readonly key: string;
  readonly analysis: ProjectAnalysis;
}

const visits = new WeakMap<Program, FileVisit>();
const passes = new Map<string, LintPass>();

export function lintDiagnostics(
  context: LintContext,
  program: Program,
  rule: AnalyzeRule,
): readonly AnalyzeDiagnostic[] {
  const file = path.resolve(context.physicalFilename);
  if (path.relative(context.cwd, file).split(path.sep).includes("node_modules")) return [];
  const { text } = context.sourceCode;
  const settings = context.settings.askr;
  const key = `${context.cwd}\0${JSON.stringify(settings)}`;
  let visit = visits.get(program);
  if (visit?.file !== file || visit.text !== text || visit.key !== key) {
    let pass = passes.get(key);
    // A second visit to a path belongs to a new lint pass. Unsaved buffers
    // are analyzed against their own overlay without replacing the disk pass.
    if (!pass || !pass.covers(file) || pass.visited.has(fileKey(file))) {
      pass = new LintPass(file, settings);
      passes.set(key, pass);
    }
    visit = { file, text, key, analysis: pass.forSource(file, text) };
    visits.set(program, visit);
  }
  return visit.analysis.diagnostics(rule, file);
}
