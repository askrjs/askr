import fs from "node:fs";
import path from "node:path";
import { load } from "js-yaml";
import { minimatch } from "minimatch";

export interface WorkspaceManifest {
  name: string;
  directory: string;
  manifestPath: string;
  relativeManifestPath: string;
  manifest: Record<string, unknown>;
  isRoot: boolean;
}

export interface WorkspaceProject {
  root: string;
  workspaces: WorkspaceManifest[];
  selectedWorkspaces: WorkspaceManifest[];
}

function fileStat(filePath: string): fs.Stats | undefined {
  try {
    return fs.statSync(filePath);
  } catch {
    return undefined;
  }
}

function isFile(filePath: string): boolean {
  return fileStat(filePath)?.isFile() ?? false;
}

function readManifest(manifestPath: string): Record<string, unknown> {
  let source: string;
  try {
    source = fs.readFileSync(manifestPath, "utf8");
  } catch {
    throw new Error(`Unable to read manifest: ${manifestPath}`);
  }

  try {
    const value = JSON.parse(source.replace(/^\uFEFF/, "")) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new Error(`Malformed package manifest: ${manifestPath}`);
  }
}

function packageWorkspacePatterns(manifest: Record<string, unknown>): string[] | null {
  if (!("workspaces" in manifest)) return null;
  const declaration = manifest.workspaces;
  const patterns = Array.isArray(declaration)
    ? declaration
    : declaration && typeof declaration === "object" && !Array.isArray(declaration)
      ? (declaration as Record<string, unknown>).packages
      : null;

  if (!Array.isArray(patterns) || patterns.some((pattern) => typeof pattern !== "string")) {
    throw new Error("Invalid package.json workspaces declaration; expected an array of paths.");
  }
  return patterns as string[];
}

function pnpmWorkspacePatterns(root: string): string[] | null {
  const workspacePath = path.join(root, "pnpm-workspace.yaml");
  if (!isFile(workspacePath)) return null;

  const source = fs.readFileSync(workspacePath, "utf8");
  let value: unknown;
  try {
    value = load(source);
  } catch {
    throw new Error(`Malformed pnpm workspace declaration: ${workspacePath}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid pnpm workspace declaration; expected a mapping with packages.");
  }
  const packages = (value as Record<string, unknown>).packages;
  if (!Array.isArray(packages) || packages.some((pattern) => typeof pattern !== "string")) {
    throw new Error("Invalid pnpm workspace declaration; expected packages to be an array.");
  }
  return packages as string[];
}

function findProjectRoot(start: string): string {
  const resolved = path.resolve(start);
  const startStat = fileStat(resolved);
  if (!startStat?.isDirectory()) throw new Error(`Working directory does not exist: ${resolved}`);

  let directory = resolved;
  let nearestManifestDirectory: string | null = null;

  while (true) {
    const manifestPath = path.join(directory, "package.json");
    const hasManifest = isFile(manifestPath);
    if (hasManifest) {
      const manifest = readManifest(manifestPath);
      nearestManifestDirectory ??= directory;
      if (packageWorkspacePatterns(manifest) !== null) return directory;
    }

    if (isFile(path.join(directory, "pnpm-workspace.yaml"))) {
      if (!hasManifest) throw new Error(`Workspace root is missing package.json: ${directory}`);
      pnpmWorkspacePatterns(directory);
      return directory;
    }

    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }

  if (nearestManifestDirectory) return nearestManifestDirectory;
  throw new Error(`No package.json found from ${resolved}.`);
}

function relativeManifestPath(root: string, manifestPath: string): string {
  return path.relative(root, manifestPath).split(path.sep).join("/") || "package.json";
}

function workspaceName(manifest: Record<string, unknown>, fallback: string): string {
  return typeof manifest.name === "string" && manifest.name.trim() ? manifest.name : fallback;
}

const WORKSPACE_GLOB_OPTIONS = {
  dot: true,
  nocase: process.platform === "win32",
  windowsPathsNoEscape: true,
} as const;

function normalizeWorkspacePattern(pattern: string): { negative: boolean; value: string } {
  const leadingBangs = pattern.match(/^!+/)?.[0].length ?? 0;
  const negative = leadingBangs % 2 === 1;
  let value = pattern.slice(leadingBangs);
  value = value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
  if (value.endsWith("/package.json")) value = value.slice(0, -"/package.json".length);
  if (value === ".." || value.startsWith("../")) {
    throw new Error(`Workspace patterns outside the project root are unsupported: ${pattern}`);
  }
  return { negative, value: value || "." };
}

function matchesWorkspace(relativeDirectory: string, patterns: string[]): boolean {
  let included = false;
  for (const pattern of patterns) {
    const normalized = normalizeWorkspacePattern(pattern);
    if (minimatch(relativeDirectory, normalized.value, WORKSPACE_GLOB_OPTIONS)) {
      included = !normalized.negative;
    }
  }
  return included;
}

function mayContainWorkspace(relativeDirectory: string, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    const normalized = normalizeWorkspacePattern(pattern);
    return (
      !normalized.negative &&
      minimatch(relativeDirectory, normalized.value, {
        ...WORKSPACE_GLOB_OPTIONS,
        partial: true,
      })
    );
  });
}

function mapDeclaredWorkspaces(root: string, patterns: string[]): Map<string, string> {
  const directories: string[] = [];
  if (matchesWorkspace(".", patterns)) directories.push(root);

  const visit = (directory: string, relativeDirectory: string): void => {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const childRelative = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (!mayContainWorkspace(childRelative, patterns)) continue;
      const child = path.join(directory, entry.name);
      const isSymbolicDirectory = entry.isSymbolicLink() && fileStat(child)?.isDirectory();
      if (!entry.isDirectory() && !isSymbolicDirectory) continue;
      if (matchesWorkspace(childRelative, patterns) && isFile(path.join(child, "package.json"))) {
        directories.push(child);
      }
      if (!entry.isSymbolicLink()) visit(child, childRelative);
    }
  };

  visit(root, "");
  const mapped = new Map<string, string>();
  for (const directory of directories.sort((left, right) => left.localeCompare(right))) {
    const manifest = readManifest(path.join(directory, "package.json"));
    const fallback = path.basename(directory);
    const name = workspaceName(manifest, fallback);
    if (mapped.has(name)) {
      throw new Error(`Multiple workspaces with the same name '${name}'.`);
    }
    mapped.set(name, directory);
  }
  return mapped;
}

function discoverWorkspaces(root: string): { workspaces: WorkspaceManifest[] } {
  const rootManifestPath = path.join(root, "package.json");
  const rootManifest = readManifest(rootManifestPath);
  const packagePatterns = packageWorkspacePatterns(rootManifest) ?? [];
  const pnpmPatterns = pnpmWorkspacePatterns(root) ?? [];
  const patterns = [...packagePatterns, ...pnpmPatterns];
  const mapped = patterns.length > 0 ? mapDeclaredWorkspaces(root, patterns) : new Map();

  const rootName = workspaceName(rootManifest, "(root)");
  if (mapped.has(rootName)) {
    throw new Error(`Duplicate workspace name '${rootName}' includes the workspace root.`);
  }

  const workspaces: WorkspaceManifest[] = [
    {
      name: rootName,
      directory: root,
      manifestPath: rootManifestPath,
      relativeManifestPath: "package.json",
      manifest: rootManifest,
      isRoot: true,
    },
  ];

  for (const [mappedName, directory] of mapped) {
    const manifestPath = path.join(directory, "package.json");
    const manifest = readManifest(manifestPath);
    workspaces.push({
      name: workspaceName(manifest, mappedName),
      directory,
      manifestPath,
      relativeManifestPath: relativeManifestPath(root, manifestPath),
      manifest,
      isRoot: false,
    });
  }

  workspaces.sort((left, right) => {
    if (left.isRoot !== right.isRoot) return left.isRoot ? -1 : 1;
    return (
      left.name.localeCompare(right.name) || left.manifestPath.localeCompare(right.manifestPath)
    );
  });
  return { workspaces };
}

function matchesAny(value: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => minimatch(value, pattern, { dot: true }));
}

export function discoverWorkspaceProject(options: {
  readonly cwd: string;
  readonly workspacePatterns: readonly string[];
}): WorkspaceProject {
  const root = findProjectRoot(options.cwd);
  const { workspaces } = discoverWorkspaces(root);
  const selectedWorkspaces =
    options.workspacePatterns.length === 0
      ? workspaces
      : workspaces.filter((workspace) => matchesAny(workspace.name, options.workspacePatterns));
  if (selectedWorkspaces.length === 0) {
    throw new Error("No discovered workspace matches the requested --workspace filters.");
  }
  return { root, workspaces, selectedWorkspaces };
}
