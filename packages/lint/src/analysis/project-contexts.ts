import fs from "node:fs";
import path from "node:path";
import { createWorkspaceAnalysisContext, readAnalyzeConfiguration } from "./project";
import { validateProtectedRegistries } from "./rules";
import type { AnalyzeConfiguration } from "./types";
import type { WorkspaceProject } from "./workspaces";

export interface SourceOverlay {
  readonly fileName: string;
  readonly text: string;
}

export function projectConfiguration(project: WorkspaceProject): AnalyzeConfiguration {
  const root = project.workspaces.find((workspace) => workspace.isRoot);
  if (!root) throw new Error("Discovered project is missing its root workspace.");
  return readAnalyzeConfiguration(root.manifest);
}

export function createProjectContexts(
  project: WorkspaceProject,
  baseConfiguration: AnalyzeConfiguration,
  overlay?: SourceOverlay,
) {
  const realRoot = fs.realpathSync.native(project.root);
  const protectedOwners = baseConfiguration.protectedRegistries.map((identity) => {
    const file = path.resolve(project.root, identity.file);
    const owner = [...project.workspaces]
      .sort((left, right) => right.directory.length - left.directory.length)
      .find((candidate) => {
        const relative = path.relative(candidate.directory, file);
        return (
          relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
        );
      });
    return { identity, owner };
  });
  return project.selectedWorkspaces.map((workspace) => {
    const nestedWorkspaceExclusions = project.workspaces.flatMap((candidate) => {
      if (candidate.directory === workspace.directory) return [];
      const relative = path
        .relative(workspace.directory, candidate.directory)
        .split(path.sep)
        .join("/");
      return relative && !relative.startsWith("../") ? [`${relative}/**`] : [];
    });
    const configuration = {
      ...baseConfiguration,
      exclude: [...baseConfiguration.exclude, ...nestedWorkspaceExclusions],
      protectedRegistries: protectedOwners
        .filter((entry) => entry.owner?.directory === workspace.directory)
        .map((entry) => entry.identity),
    };
    for (const identity of configuration.protectedRegistries) {
      const file = path.resolve(project.root, identity.file);
      const relative = fs.existsSync(file)
        ? path.relative(realRoot, fs.realpathSync.native(file))
        : null;
      if (
        relative === null ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      ) {
        throw new Error(
          `Invalid askr.analyze.protectedRegistries: ${identity.file}#${identity.export} must name an existing source file inside the project.`,
        );
      }
    }
    const created = createWorkspaceAnalysisContext(project.root, workspace, configuration, overlay);
    if (configuration.protectedRegistries.length) validateProtectedRegistries(created.context);
    return { workspace, configuration, ...created };
  });
}
