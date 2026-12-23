export const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

export type DependencySection = (typeof DEPENDENCY_SECTIONS)[number];

export type UpdateStatus = "current" | "safe" | "breaking" | "local" | "manual" | "error";

export interface UpdatePolicy {
  ignore: string[];
  tags: Record<string, string>;
}

export interface WorkspaceManifest {
  name: string;
  directory: string;
  manifestPath: string;
  relativeManifestPath: string;
  manifest: Record<string, unknown>;
  isRoot: boolean;
}

export interface DependencyOccurrence {
  package: string;
  workspace: string;
  manifestPath: string;
  relativeManifestPath: string;
  section: DependencySection;
  currentSpecification: string;
  kind: "fetch" | "local" | "manual" | "current";
  registryManaged: boolean;
  reason: string;
}

export interface DiscoveredProject {
  root: string;
  workspaces: WorkspaceManifest[];
  selectedWorkspaces: WorkspaceManifest[];
  policy: UpdatePolicy;
  occurrences: DependencyOccurrence[];
  contextOccurrences: DependencyOccurrence[];
  localVersions: Map<string, string>;
  localPackages: Map<string, LocalPackage>;
}

export interface DiscoveredWorkspaceProject {
  root: string;
  workspaces: WorkspaceManifest[];
  selectedWorkspaces: WorkspaceManifest[];
  policy: UpdatePolicy;
}

/** The parts of a workspace manifest that constrain the workspaces using it. */
export interface LocalPackage extends Record<string, unknown> {
  peerDependencies?: Record<string, unknown>;
  peerDependenciesMeta?: Record<string, unknown>;
}

export interface Packument {
  "dist-tags"?: Record<string, unknown>;
  versions?: Record<string, unknown>;
}

export interface PlannedOccurrence {
  workspace: string;
  manifestPath: string;
  relativeManifestPath: string;
  section: DependencySection;
  currentSpecification: string;
  proposedSpecification: string | null;
  status: UpdateStatus;
  reason: string;
  allowedVersion: string | null;
  selectedVersion: string | null;
  /** Newer breaking release that `update` leaves for `upgrade`, beside a safe change. */
  breakingTarget?: string | null;
  /** The peer search ran out of budget, so a newer compatible set may exist. */
  searchIncomplete?: boolean;
  /** A newer deprecated or prerelease version that was passed over. */
  skipped?: string;
  /** What npm installs for a range written by `--force`, when not the target. */
  npmInstalls?: string;
}

export interface PackageDecision {
  package: string;
  selectedTag: string;
  targetVersion: string | null;
  status: UpdateStatus;
  reason: string;
  occurrences: PlannedOccurrence[];
}

export interface UpdateSummary extends Record<UpdateStatus, number> {
  packages: number;
  occurrences: number;
  changedOccurrences: number;
}

export interface UpdatePlan {
  decisions: PackageDecision[];
  summary: UpdateSummary;
  hasErrors: boolean;
}

export interface ManifestValueEdit {
  manifestPath: string;
  section: DependencySection;
  package: string;
  currentSpecification: string;
  proposedSpecification: string;
}
