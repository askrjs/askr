import semver from "semver";
import { analyzeRange, isBreakingChange, rewriteRange } from "./range";
import { solve, type SolverConstraint, type SolverVariable } from "./solver";
import { parseDependencySpecification } from "./specification";
import {
  DEPENDENCY_SECTIONS,
  type DependencyOccurrence,
  type LocalPackage,
  type PackageDecision,
  type Packument,
  type PlannedOccurrence,
  type UpdatePlan,
  type UpdateStatus,
  type UpdateSummary,
} from "./types";

export type PlannerMode = "update" | "upgrade" | "force";

interface PlannerOptions {
  occurrences: DependencyOccurrence[];
  contextOccurrences?: DependencyOccurrence[];
  packuments: Map<string, Packument>;
  failures?: Map<string, string>;
  tags?: Record<string, string>;
  cliTag?: string;
  mode?: PlannerMode;
  localVersions?: ReadonlyMap<string, string>;
  localPackages?: ReadonlyMap<string, LocalPackage>;
  /** Work the peer search may spend on one group of related dependencies. */
  searchBudget?: number;
}

/** Finishes ordinary sets with room to spare, and a few seconds when it runs out. */
const SEARCH_BUDGET = 10_000_000;

interface VersionMetadata extends Record<string, unknown> {
  deprecated?: unknown;
  dependencies?: Record<string, unknown>;
  peerDependencies?: Record<string, unknown>;
  peerDependenciesMeta?: Record<string, unknown>;
}

const STATUS_PRIORITY: Record<UpdateStatus, number> = {
  current: 0,
  local: 1,
  safe: 2,
  breaking: 3,
  manual: 4,
  error: 5,
};

const publishedVersions = (packument: Packument): string[] =>
  Object.keys(packument.versions ?? {})
    .filter((version) => semver.valid(version) !== null)
    .sort(semver.compare);

function selectedTarget(packument: Packument, tag: string): string | null {
  const value = packument["dist-tags"]?.[tag];
  return typeof value === "string" && semver.valid(value) ? value : null;
}

function resolveSpecificationVersion(specification: string, packument: Packument): string | null {
  const parsed = parseDependencySpecification(specification);
  if (parsed.type === "tag") {
    const value = packument["dist-tags"]?.[parsed.rawSpec];
    return typeof value === "string" && semver.valid(value) ? value : null;
  }
  if (parsed.type === "version") return semver.valid(parsed.rawSpec);
  if (parsed.type === "range")
    return semver.maxSatisfying(publishedVersions(packument), parsed.rawSpec);
  return null;
}

function metadata(packument: Packument, version: string): VersionMetadata | null {
  const value = packument.versions?.[version];
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as VersionMetadata)
    : null;
}

/**
 * Prereleases are reached through dist-tags, and deprecated releases are not
 * picked on the user's behalf. The tag target and the declared version are
 * always eligible.
 */
function eligible(
  packument: Packument,
  version: string,
  target: string,
  declared: string,
): boolean {
  if (version === target || version === declared) return true;
  if (metadata(packument, version)?.deprecated) return false;
  const parsed = new semver.SemVer(version);
  if (parsed.prerelease.length === 0) return true;
  return [target, declared].some((named) => {
    const other = new semver.SemVer(named);
    return other.prerelease.length > 0 && parsed.compareMain(other) === 0;
  });
}

function baseOccurrence(
  occurrence: DependencyOccurrence,
): Omit<PlannedOccurrence, "status" | "reason"> {
  return {
    workspace: occurrence.workspace,
    manifestPath: occurrence.manifestPath,
    relativeManifestPath: occurrence.relativeManifestPath,
    section: occurrence.section,
    currentSpecification: occurrence.currentSpecification,
    proposedSpecification: null,
    allowedVersion: null,
    selectedVersion: null,
  };
}

function planOne(
  occurrence: DependencyOccurrence,
  packument: Packument | undefined,
  failure: string | undefined,
  tag: string,
  mode: PlannerMode,
  chosen?: string,
  blocker?: string,
  unproven?: boolean,
): { occurrence: PlannedOccurrence; targetVersion: string | null } {
  const base = baseOccurrence(occurrence);
  if (occurrence.kind === "local")
    return {
      targetVersion: null,
      occurrence: { ...base, status: "local", reason: occurrence.reason },
    };
  if (occurrence.kind === "manual")
    return {
      targetVersion: null,
      occurrence: { ...base, status: "manual", reason: occurrence.reason },
    };
  if (failure)
    return { targetVersion: null, occurrence: { ...base, status: "error", reason: failure } };
  if (!packument)
    return {
      targetVersion: null,
      occurrence: { ...base, status: "error", reason: "package metadata is unavailable" },
    };
  const target = selectedTarget(packument, tag);
  if (!target)
    return {
      targetVersion: null,
      occurrence: { ...base, status: "error", reason: `dist-tag '${tag}' is not published` },
    };
  if (!publishedVersions(packument).includes(target))
    return {
      targetVersion: null,
      occurrence: {
        ...base,
        status: "error",
        reason: `dist-tag '${tag}' does not identify a published version`,
      },
    };
  if (occurrence.kind === "current")
    return {
      targetVersion: target,
      occurrence: { ...base, status: "current", reason: occurrence.reason },
    };
  const allowed = resolveSpecificationVersion(occurrence.currentSpecification, packument);
  if (!allowed)
    return {
      targetVersion: target,
      occurrence: {
        ...base,
        status: "manual",
        reason: "no published version satisfies the current specification",
      },
    };
  const selected = chosen ?? target;
  const withVersions = { ...base, allowedVersion: allowed, selectedVersion: selected };
  // `update` stays inside the current line, but still reports a newer breaking one.
  const breakingTarget =
    mode === "update" && semver.gt(target, allowed) && isBreakingChange(allowed, target)
      ? target
      : null;
  const withBudget = (reason: string): string =>
    unproven
      ? `${reason}; the peer search stopped at its budget, so a newer compatible set may exist`
      : reason;
  const withBreaking = (reason: string): string => {
    const complete = withBudget(reason);
    return breakingTarget
      ? `${complete}; breaking update ${tag}@${breakingTarget} is available via askr upgrade`
      : complete;
  };
  const unchanged = (reason: string): ReturnType<typeof planOne> => ({
    targetVersion: target,
    occurrence: breakingTarget
      ? {
          ...withVersions,
          status: "breaking",
          reason: withBudget("breaking update is available via askr upgrade"),
        }
      : { ...withVersions, status: "current", reason: withBudget(reason) },
  });
  if (blocker)
    return {
      targetVersion: target,
      occurrence: { ...withVersions, status: "manual", reason: withBreaking(blocker) },
    };
  if (semver.gt(selected, target))
    return unchanged(`allowed version ${selected} is ahead of ${tag}@${target}`);
  if (
    occurrence.section === "peerDependencies" &&
    semver.satisfies(selected, occurrence.currentSpecification, { includePrerelease: true })
  )
    return unchanged("the selected version remains supported by the declared peer range");
  const declared = semver.minVersion(occurrence.currentSpecification)?.version ?? allowed;
  if (!semver.gt(selected, declared)) {
    return unchanged(
      selected === target
        ? "the declared version is current"
        : `compatible version ${selected} selected below ${tag}@${target}`,
    );
  }
  const analysis = analyzeRange(occurrence.currentSpecification);
  if (!analysis.shape)
    return {
      targetVersion: target,
      occurrence: { ...withVersions, status: "manual", reason: analysis.reason },
    };
  const breaking = isBreakingChange(allowed, selected);
  if (mode === "update" && breaking)
    return {
      targetVersion: target,
      occurrence: {
        ...withVersions,
        status: "breaking",
        reason: "breaking update is available via askr upgrade",
      },
    };
  const proposedSpecification = rewriteRange(analysis.shape, selected, breaking);
  if (proposedSpecification === occurrence.currentSpecification) {
    return unchanged("the selected version cannot further rebase this range style");
  }
  return {
    targetVersion: target,
    occurrence: {
      ...withVersions,
      proposedSpecification,
      breakingTarget,
      status: breaking ? "breaking" : "safe",
      reason: withBreaking(
        selected === target
          ? "selected tag target is eligible"
          : `compatible version ${selected} selected below ${tag}@${target}`,
      ),
    },
  };
}

interface WorkspaceState {
  selected: boolean;
  current: string | null;
  /** Versions the solver may choose, most wanted first. */
  domain: string[];
  /** How many leading versions of the domain are newer than the current one. */
  advancing: number;
}

interface Requirement {
  dependency: string;
  range: string;
  peer: boolean;
  optional: boolean;
}

function optionalPeer(meta: VersionMetadata, peer: string): boolean {
  const value = meta.peerDependenciesMeta?.[peer];
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).optional === true,
  );
}

const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Peer ranges first, then the ranges of direct dependencies, each by name. */
function requirementsOf(meta: VersionMetadata, local: boolean): Requirement[] {
  return [meta.peerDependencies, meta.dependencies].flatMap((section, index) =>
    Object.entries(section ?? {})
      .sort(([left], [right]) => byCodeUnit(left, right))
      .flatMap(([dependency, range]) => {
        const peer = index === 0;
        if (typeof range !== "string") return [];
        // A local manifest may use protocols such as `workspace:` here.
        if ((local || !peer) && !semver.validRange(range)) return [];
        return [{ dependency, range, peer, optional: peer && optionalPeer(meta, dependency) }];
      }),
  );
}

interface Solved {
  choices: Map<string, string>;
  blockers: Map<string, string>;
  unproven: Set<string>;
}

function solveWorkspace(
  workspace: string,
  selectedOccurrences: DependencyOccurrence[],
  context: DependencyOccurrence[],
  options: PlannerOptions,
  localPackages: ReadonlyMap<string, LocalPackage>,
  mode: "update" | "upgrade",
): Solved {
  const { packuments } = options;
  const tags = options.tags ?? {};
  const selectedNames = new Set(
    selectedOccurrences.filter((entry) => entry.kind === "fetch").map((entry) => entry.package),
  );
  const byName = new Map<string, DependencyOccurrence>();
  for (const item of context
    .filter((entry) => entry.workspace === workspace)
    .sort(
      (left, right) =>
        byCodeUnit(left.package, right.package) ||
        DEPENDENCY_SECTIONS.indexOf(left.section) - DEPENDENCY_SECTIONS.indexOf(right.section) ||
        byCodeUnit(left.currentSpecification, right.currentSpecification),
    ))
    if (!byName.has(item.package)) byName.set(item.package, item);

  const states = new Map<string, WorkspaceState>();
  for (const [name, occurrence] of byName) {
    const packument = packuments.get(name);
    const current = packument
      ? resolveSpecificationVersion(occurrence.currentSpecification, packument)
      : (options.localVersions?.get(name) ?? null);
    const selected = selectedNames.has(name);
    let domain: string[] = [];
    let advancing = 0;
    if (selected && packument && current) {
      const target = selectedTarget(packument, options.cliTag ?? tags[name] ?? "latest");
      const minimum = semver.minVersion(occurrence.currentSpecification)?.version ?? current;
      if (target)
        domain = publishedVersions(packument)
          .filter(
            (version) =>
              semver.gte(version, minimum) &&
              semver.lte(version, target) &&
              eligible(packument, version, target, minimum) &&
              (mode === "upgrade" || !isBreakingChange(current, version)),
          )
          .reverse();
      advancing = domain.filter((version) => semver.gt(version, current)).length;
      // Staying put is always possible, even above the tag target.
      if (!domain.includes(current)) domain.push(current);
    }
    states.set(name, { selected, current, domain, advancing });
  }

  const requirements = new Map<string, Requirement[]>();
  const required = (name: string, version: string | null): Requirement[] => {
    const key = `${name}@${version}`;
    let found = requirements.get(key);
    if (!found) {
      const packument = packuments.get(name);
      const local = packument ? undefined : localPackages.get(name);
      const meta = packument ? version && metadata(packument, version) : local;
      found = meta ? requirementsOf(meta, local !== undefined) : [];
      requirements.set(key, found);
    }
    return found;
  };
  const satisfied = new Map<string, boolean>();
  const satisfies = (version: string, range: string): boolean => {
    const key = `${version} ${range}`;
    let result = satisfied.get(key);
    if (result === undefined) {
      result = semver.satisfies(version, range, { includePrerelease: true });
      satisfied.set(key, result);
    }
    return result;
  };
  /**
   * The rule every chosen set obeys. A range is left alone while neither side
   * moves, so a problem that was already there never blocks anything.
   */
  const violates = (
    requirement: Requirement,
    providerMoves: boolean,
    version: string | null | undefined,
    dependencyMoves: boolean,
  ): boolean => {
    if (!providerMoves && !dependencyMoves) return false;
    if (!version) return requirement.peer && !requirement.optional;
    return !satisfies(version, requirement.range);
  };

  const names = [...states.keys()].sort(byCodeUnit);
  const variables = names.filter((name) => states.get(name)!.domain.length > 0);
  const indexOf = new Map(variables.map((name, index) => [name, index]));
  /** Installed and not moving: unselected dependencies and local workspaces. */
  const fixed = new Map<string, string | null>(
    names.flatMap((name) => {
      const state = states.get(name)!;
      if (state.selected) return [];
      return state.current || localPackages.has(name) ? [[name, state.current] as const] : [];
    }),
  );
  const domainOf = (name: string): string[] => states.get(name)!.domain;
  const moves = (name: string, version: string): boolean => version !== states.get(name)!.current;

  const solverVariables: SolverVariable[] = variables.map((name) => {
    const state = states.get(name)!;
    return {
      allowed: state.domain.map(() => true),
      advancing: state.advancing,
      keep: state.domain.indexOf(state.current!),
    };
  });
  const constraints = new Map<string, SolverConstraint>();
  const forbid = (provider: number, value: number, dependency: number, other: number): void => {
    const left = Math.min(provider, dependency);
    const right = Math.max(provider, dependency);
    const key = `${left} ${right}`;
    let constraint = constraints.get(key);
    if (!constraint) {
      const width = solverVariables[right].allowed.length;
      const pairs = solverVariables[left].allowed.map(() =>
        Array.from({ length: width }, () => true),
      );
      constraint = { left, right, pairs };
      constraints.set(key, constraint);
    }
    if (provider === left) constraint.pairs[value][other] = false;
    else constraint.pairs[other][value] = false;
  };

  variables.forEach((name, index) => {
    domainOf(name).forEach((version, value) => {
      const providerMoves = moves(name, version);
      for (const requirement of required(name, version)) {
        const { dependency } = requirement;
        const other = indexOf.get(dependency);
        if (other !== undefined && other !== index) {
          domainOf(dependency).forEach((candidate, otherValue) => {
            if (violates(requirement, providerMoves, candidate, moves(dependency, candidate)))
              forbid(index, value, other, otherValue);
          });
          continue;
        }
        const installed = other === index ? version : fixed.get(dependency);
        if (violates(requirement, providerMoves, installed, false))
          solverVariables[index].allowed[value] = false;
      }
    });
  });
  for (const [name, version] of fixed) {
    for (const requirement of required(name, version)) {
      const index = indexOf.get(requirement.dependency);
      if (index === undefined) continue;
      domainOf(requirement.dependency).forEach((candidate, value) => {
        if (violates(requirement, false, candidate, moves(requirement.dependency, candidate)))
          solverVariables[index].allowed[value] = false;
      });
    }
  }

  // Search only packages that constrain one another together, so independent
  // groups neither share a budget nor multiply each other's search space.
  const neighbors = variables.map(() => new Set<number>());
  for (const { left, right } of constraints.values()) {
    neighbors[left].add(right);
    neighbors[right].add(left);
  }
  const choices = new Map<string, string>();
  const unproven = new Set<string>();
  const seen = new Set<number>();
  variables.forEach((_, start) => {
    if (seen.has(start)) return;
    const component = [start];
    seen.add(start);
    for (const member of component) {
      for (const neighbor of neighbors[member]) {
        if (seen.has(neighbor)) continue;
        seen.add(neighbor);
        component.push(neighbor);
      }
    }
    component.sort((left, right) => left - right);
    const position = new Map(component.map((member, index) => [member, index]));
    const solution = solve(
      component.map((member) => solverVariables[member]),
      [...constraints.values()]
        .filter(({ left }) => position.has(left))
        .sort((a, b) => a.left - b.left || a.right - b.right)
        .map(({ left, right, pairs }) => ({
          left: position.get(left)!,
          right: position.get(right)!,
          pairs,
        })),
      options.searchBudget ?? SEARCH_BUDGET,
    );
    component.forEach((member, index) => {
      const name = variables[member];
      choices.set(name, domainOf(name)[solution.values[index]]);
      if (!solution.complete) unproven.add(name);
    });
  });

  const explain = (attempted: ReadonlyMap<string, string>): string | null => {
    const installed = new Map([...fixed, ...attempted]);
    for (const name of [...installed.keys()].sort(byCodeUnit)) {
      const version = installed.get(name)!;
      for (const requirement of required(name, version)) {
        const { dependency, range } = requirement;
        const other = installed.get(dependency);
        const providerMoves = attempted.has(name) && moves(name, version);
        const dependencyMoves = attempted.has(dependency) && moves(dependency, other!);
        if (!violates(requirement, providerMoves, other, dependencyMoves)) continue;
        const provider = version ? `${name}@${version}` : name;
        return other
          ? `${provider} requires ${dependency}@${range}`
          : `${provider} requires missing peer ${dependency}@${range}`;
      }
    }
    return null;
  };

  const blockers = new Map<string, string>();
  for (const name of variables) {
    const state = states.get(name)!;
    if (state.advancing === 0 || choices.get(name) !== state.current) continue;
    const attempted = new Map(choices).set(name, state.domain[0]);
    blockers.set(
      name,
      explain(attempted) ?? "no jointly peer-compatible update advances this dependency",
    );
  }
  return { choices, blockers, unproven };
}

/** Workspaces that others depend on come first, so their new ranges are known. */
function workspaceOrder(context: DependencyOccurrence[]): string[] {
  const dependencies = new Map<string, Set<string>>();
  for (const { workspace } of context) dependencies.set(workspace, new Set());
  for (const occurrence of context)
    if (dependencies.has(occurrence.package))
      dependencies.get(occurrence.workspace)!.add(occurrence.package);
  const ordered = new Set<string>();
  const visiting = new Set<string>();
  const visit = (name: string): void => {
    if (ordered.has(name) || visiting.has(name)) return;
    visiting.add(name);
    for (const dependency of [...dependencies.get(name)!].sort(byCodeUnit)) visit(dependency);
    ordered.add(name);
  };
  for (const name of [...dependencies.keys()].sort(byCodeUnit)) visit(name);
  return [...ordered];
}

function aggregateStatus(occurrences: PlannedOccurrence[]): UpdateStatus {
  return occurrences.reduce<UpdateStatus>(
    (status, occurrence) =>
      STATUS_PRIORITY[occurrence.status] > STATUS_PRIORITY[status] ? occurrence.status : status,
    "current",
  );
}

function summarize(decisions: PackageDecision[]): UpdateSummary {
  const summary: UpdateSummary = {
    packages: decisions.length,
    occurrences: 0,
    changedOccurrences: 0,
    current: 0,
    safe: 0,
    breaking: 0,
    local: 0,
    manual: 0,
    error: 0,
  };
  for (const decision of decisions) {
    decision.status = aggregateStatus(decision.occurrences);
    decision.reason =
      decision.occurrences.find((entry) => entry.status === decision.status)?.reason ?? "";
    summary[decision.status] += 1;
    summary.occurrences += decision.occurrences.length;
    summary.changedOccurrences += decision.occurrences.filter(
      (entry) => entry.proposedSpecification,
    ).length;
  }
  return summary;
}

export function planUpdates(options: PlannerOptions): UpdatePlan {
  const failures = options.failures ?? new Map<string, string>();
  const tags = options.tags ?? {};
  const mode: PlannerMode = options.mode ?? "update";
  const context = options.contextOccurrences ?? options.occurrences;
  const localPackages = new Map(options.localPackages);
  const results = new Map<DependencyOccurrence, ReturnType<typeof planOne>>();
  const workspaces = new Set([
    ...workspaceOrder(context),
    ...options.occurrences.map((entry) => entry.workspace),
  ]);
  for (const workspace of workspaces) {
    const occurrences = options.occurrences.filter((entry) => entry.workspace === workspace);
    if (occurrences.length === 0) continue;
    const solution =
      mode === "force"
        ? undefined
        : solveWorkspace(workspace, occurrences, context, options, localPackages, mode);
    for (const occurrence of occurrences) {
      const name = occurrence.package;
      const result = planOne(
        occurrence,
        options.packuments.get(name),
        failures.get(name),
        options.cliTag ?? tags[name] ?? "latest",
        mode,
        solution?.choices.get(name),
        solution?.blockers.get(name),
        solution?.unproven.has(name),
      );
      if (solution?.unproven.has(name)) result.occurrence.searchIncomplete = true;
      results.set(occurrence, result);
      // Dependents of this workspace see the peer range this run writes.
      const local = localPackages.get(workspace);
      const proposed = result.occurrence.proposedSpecification;
      if (local && proposed && occurrence.section === "peerDependencies")
        localPackages.set(workspace, {
          ...local,
          peerDependencies: { ...local.peerDependencies, [name]: proposed },
        });
    }
  }
  const grouped = new Map<string, DependencyOccurrence[]>();
  for (const occurrence of options.occurrences)
    grouped.set(occurrence.package, [...(grouped.get(occurrence.package) ?? []), occurrence]);
  const decisions = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([packageName, occurrences]): PackageDecision => {
      const selectedTag = options.cliTag ?? tags[packageName] ?? "latest";
      const planned = occurrences.map((occurrence) => results.get(occurrence)!);
      const targetVersion = planned.find((entry) => entry.targetVersion)?.targetVersion ?? null;
      const plannedOccurrences = planned.map((entry) => entry.occurrence);
      const status = aggregateStatus(plannedOccurrences);
      return {
        package: packageName,
        selectedTag,
        targetVersion,
        status,
        reason: plannedOccurrences.find((entry) => entry.status === status)?.reason ?? "",
        occurrences: plannedOccurrences,
      };
    });
  const selectedNames = new Set(grouped.keys());
  for (const [packageName, failure] of [...failures].sort(([a], [b]) => a.localeCompare(b))) {
    if (selectedNames.has(packageName)) continue;
    const occurrences = context
      .filter((entry) => entry.package === packageName)
      .map((entry): PlannedOccurrence => ({
        ...baseOccurrence(entry),
        status: "error",
        reason: `peer compatibility lookup failed: ${failure}`,
      }));
    decisions.push({
      package: packageName,
      selectedTag: options.cliTag ?? tags[packageName] ?? "latest",
      targetVersion: null,
      status: "error",
      reason: `peer compatibility lookup failed: ${failure}`,
      occurrences,
    });
  }
  decisions.sort((a, b) => a.package.localeCompare(b.package));
  const summary = summarize(decisions);
  return { decisions, summary, hasErrors: summary.error > 0 };
}
