import fs from "node:fs/promises";
import path from "node:path";
import { writeFileChanges, type FileChange } from "../file-changes";
import { discoverWorkspaceProject } from "./workspaces";
import type { WorkspaceProject } from "./workspaces";
import { createProjectContexts, projectConfiguration } from "./project-contexts";
import { ANALYZE_RULES, configuredSeverity } from "./rules";
import {
  ANALYZE_SCHEMA_VERSION,
  type AnalyzeDiagnostic,
  type AnalyzeFixResult,
  type AnalyzeReport,
  type AnalyzeSummary,
  type AnalyzeWorkspaceResult,
  type PublicDiagnostic,
} from "./types";

export interface RunAnalysisOptions {
  readonly cwd: string;
  readonly workspacePatterns?: readonly string[];
  readonly check?: boolean;
  readonly writer?: (changes: readonly FileChange[]) => Promise<void>;
}

interface AnalysisPass {
  readonly diagnostics: AnalyzeDiagnostic[];
  readonly workspaces: AnalyzeWorkspaceResult[];
}

function compareDiagnostics(left: AnalyzeDiagnostic, right: AnalyzeDiagnostic): number {
  return (
    left.workspace.localeCompare(right.workspace) ||
    left.file.localeCompare(right.file) ||
    left.line - right.line ||
    left.column - right.column ||
    left.ruleId.localeCompare(right.ruleId) ||
    left.message.localeCompare(right.message)
  );
}

function analyzePass(project: WorkspaceProject): AnalysisPass {
  const { root } = project;
  const diagnostics: AnalyzeDiagnostic[] = [];
  const workspaces: AnalyzeWorkspaceResult[] = [];
  for (const created of createProjectContexts(project, projectConfiguration(project))) {
    const { workspace, configuration } = created;
    workspaces.push({
      name: workspace.name,
      path: path.relative(root, workspace.directory).split(path.sep).join("/") || ".",
      tsconfig: created.tsconfig
        ? path.relative(root, created.tsconfig).split(path.sep).join("/")
        : null,
      files: created.context.sourceFiles.length,
    });
    for (const rule of ANALYZE_RULES) {
      const severity = configuredSeverity(rule, configuration);
      if (severity === "off") continue;
      diagnostics.push(...rule.analyze(created.context).map((entry) => ({ ...entry, severity })));
    }
  }
  diagnostics.sort(compareDiagnostics);
  return { diagnostics, workspaces };
}

function fixResult(root: string, diagnostic: AnalyzeDiagnostic, reason?: string): AnalyzeFixResult {
  if (!diagnostic.fix) throw new Error("Cannot record a missing analysis fix.");
  return {
    ruleId: diagnostic.ruleId,
    workspace: diagnostic.workspace,
    file: path.relative(root, diagnostic.fix.filePath).split(path.sep).join("/"),
    description: diagnostic.fix.description,
    ...(reason ? { reason } : {}),
  };
}

async function prepareFixes(
  root: string,
  diagnostics: readonly AnalyzeDiagnostic[],
): Promise<{
  changes: FileChange[];
  applied: AnalyzeFixResult[];
  skipped: AnalyzeFixResult[];
}> {
  const candidates = diagnostics.filter(
    (entry): entry is AnalyzeDiagnostic & { fix: NonNullable<AnalyzeDiagnostic["fix"]> } =>
      Boolean(entry.fix),
  );
  const byFile = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    const list = byFile.get(candidate.fix.filePath) ?? [];
    list.push(candidate);
    byFile.set(candidate.fix.filePath, list);
  }

  const changes: FileChange[] = [];
  const applied: AnalyzeFixResult[] = [];
  const skipped: AnalyzeFixResult[] = [];
  for (const [filePath, entries] of [...byFile].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const original = await fs.readFile(filePath, "utf8");
    const ordered = [...entries].sort(
      (left, right) =>
        right.fix.start - left.fix.start ||
        right.fix.end - left.fix.end ||
        left.ruleId.localeCompare(right.ruleId),
    );
    let content = original;
    let nextStart = original.length + 1;
    for (const entry of ordered) {
      const fix = entry.fix;
      const bom =
        original.startsWith("\uFEFF") && !fix.expectedContent.startsWith("\uFEFF") ? 1 : 0;
      if (original.slice(bom) !== fix.expectedContent) {
        throw new Error(`File changed during analysis: ${filePath}`);
      }
      const start = fix.start + bom;
      const end = fix.end + bom;
      if (fix.start < 0 || end < start || end > original.length || end > nextStart) {
        skipped.push(fixResult(root, entry, "conflicts with another safe fix"));
        continue;
      }
      content = `${content.slice(0, start)}${fix.replacement}${content.slice(end)}`;
      nextStart = start;
      applied.push(fixResult(root, entry));
    }
    if (content !== original) changes.push({ filePath, content, expectedContent: original });
  }
  return { changes, applied, skipped };
}

function publicDiagnostic(diagnostic: AnalyzeDiagnostic): PublicDiagnostic {
  const { fix, ...entry } = diagnostic;
  return {
    ...entry,
    ...(fix ? { fix: { description: fix.description, safe: true as const } } : {}),
  };
}

function summary(
  diagnostics: readonly AnalyzeDiagnostic[],
  applied: readonly AnalyzeFixResult[],
  skipped: readonly AnalyzeFixResult[],
): AnalyzeSummary {
  return {
    errors: diagnostics.filter((entry) => entry.severity === "error").length,
    warnings: diagnostics.filter((entry) => entry.severity === "warning").length,
    info: diagnostics.filter((entry) => entry.severity === "info").length,
    diagnostics: diagnostics.length,
    appliedFixes: applied.length,
    skippedFixes: skipped.length,
  };
}

export function analysisHasBlockingFindings(report: AnalyzeReport): boolean {
  return report.summary.errors > 0 || report.summary.warnings > 0;
}

export async function runAnalysis(options: RunAnalysisOptions): Promise<AnalyzeReport> {
  const project = discoverWorkspaceProject({
    cwd: options.cwd,
    workspacePatterns: options.workspacePatterns ?? [],
  });
  let pass = analyzePass(project);
  let applied: AnalyzeFixResult[] = [];
  let skipped: AnalyzeFixResult[] = [];

  if (options.check !== false) {
    skipped = pass.diagnostics
      .filter((entry) => entry.fix)
      .map((entry) => fixResult(project.root, entry, "check mode does not write files"));
  } else {
    const prepared = await prepareFixes(project.root, pass.diagnostics);
    skipped = prepared.skipped;
    if (prepared.changes.length > 0) {
      await (options.writer ?? writeFileChanges)(prepared.changes);
      applied = prepared.applied;
      pass = analyzePass(project);
    }
  }

  return {
    schemaVersion: ANALYZE_SCHEMA_VERSION,
    root: project.root,
    discoveredWorkspaces: project.workspaces.map((workspace) => workspace.name),
    selectedWorkspaces: project.selectedWorkspaces.map((workspace) => workspace.name),
    workspaces: pass.workspaces,
    appliedFixes: applied,
    skippedFixes: skipped,
    diagnostics: pass.diagnostics.map(publicDiagnostic),
    summary: summary(pass.diagnostics, applied, skipped),
  };
}
