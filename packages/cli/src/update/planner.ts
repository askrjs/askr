import semver from "semver";
import { analyzeRange, isBreakingChange, rewriteRange } from "./range";
import { solve, type SolverConstraint, type SolverVariable } from "./solver";
import { parseDependencySpecification } from "./specification";
import {
  type DependencySection,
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

const parsedVersions = new WeakMap<Packument, readonly semver.SemVer[]>();
const sortedVersions = new WeakMap<Packument, readonly string[]>();

/** Oldest first. */
function publishedVersions(packument: Packument): readonly string[] {
  let versions = sortedVersions.get(packument);
  if (!versions) {
    versions = Object.keys(packument.versions ?? {})
      .filter((version) => semver.valid(version) !== null)
      .sort(semver.compare);
    sortedVersions.set(packument, versions);
  }
  return versions;
}

function parsedPublishedVersions(packument: Packument): readonly semver.SemVer[] {
  let versions = parsedVersions.get(packument);
  if (!versions) {
    versions = publishedVersions(packument).map((version) => new semver.SemVer(version));
    parsedVersions.set(packument, versions);
  }
  return versions;
}

function selectedTarget(packument: Packument, tag: string): string | null {
  const value = packument["dist-tags"]?.[tag];
  return typeof value === "string" && semver.valid(value) ? value : null;
}

/**
 * The version npm installs for a range: `latest` when it fits, otherwise the
 * highest that does, passing over deprecated versions while another fits.
 */
function installedByNpm(packument: Packument, range: string): string | null {
  if (semver.valid(range)) return metadata(packument, semver.valid(range)!) && semver.valid(range);
  const wanted = new semver.Range(range, { loose: true });
  const usable = (version: string): boolean => !metadata(packument, version)?.deprecated;
  const latest = selectedTarget(packument, "latest");
  if (
    latest &&
    metadata(packument, latest) &&
    usable(latest) &&
    (range === "*" || wanted.test(latest))
  )
    return latest;
  const floor = semver.minVersion(wanted);
  const published = parsedPublishedVersions(packument);
  let deprecated: string | null = null;
  for (let index = published.length - 1; index >= 0; index -= 1) {
    const version = published[index];
    if (floor && version.compare(floor) < 0) break;
    if (!wanted.test(version)) continue;
    const name = publishedVersions(packument)[index];
    if (usable(name)) return name;
    deprecated ??= name;
  }
  return deprecated;
}

/**
 * Whether npm installs exactly `version`. Looking upwards from it rejects most
 * candidates at once, where finding npm's pick would rescan every newer release.
 */
function npmInstalls(packument: Packument, range: string, version: string): boolean {
  const latest = selectedTarget(packument, "latest");
  const published = publishedVersions(packument);
  const index = published.indexOf(version);
  if (
    index === -1 ||
    semver.valid(range) ||
    metadata(packument, version)?.deprecated ||
    (latest && semver.satisfies(latest, range, { loose: true }))
  )
    return installedByNpm(packument, range) === version;
  const wanted = new semver.Range(range, { loose: true });
  const parsed = parsedPublishedVersions(packument);
  if (!wanted.test(parsed[index])) return false;
  // A rewritten caret, tilde, x-range or interval never reaches the next major.
  const lastMajor = range.includes("||") ? Number.POSITIVE_INFINITY : parsed[index].major;
  // Releases are sorted, so none can match after the first one over an upper bound.
  const caps =
    wanted.set.length === 1
      ? wanted.set[0].filter((comparator) => comparator.operator.startsWith("<"))
      : [];
  for (let above = index + 1; above < parsed.length; above += 1) {
    const release = parsed[above];
    if (release.major > lastMajor || caps.some((cap) => !cap.test(release))) break;
    if (wanted.test(release) && !metadata(packument, published[above])?.deprecated) return false;
  }
  return true;
}

function resolveSpecificationVersion(specification: string, packument: Packument): string | null {
  const parsed = parseDependencySpecification(specification);
  if (parsed.type === "tag") {
    const value = packument["dist-tags"]?.[parsed.rawSpec];
    return typeof value === "string" && semver.valid(value) ? value : null;
  }
  if (parsed.type === "version") return semver.valid(parsed.rawSpec);
  if (parsed.type === "range") return installedByNpm(packument, parsed.rawSpec);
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

/** The lowest version of the highest `||` clause, which no rewrite may go under. */
function highestClauseFloor(specification: string): string | null {
  const { shape } = analyzeRange(specification);
  if (shape?.kind !== "union") return null;
  return semver.minVersion(shape.sourceClauses[shape.highestIndex])!.version;
}

interface Rewrite {
  /** The specification to write. Absent when the current one stays. */
  proposed?: string;
  /** Set when the rewrite was refused because npm would install this instead. */
  refused?: string;
}

/**
 * What choosing `version` writes for an occurrence. A range is only rewritten
 * when npm would then install that very version. A peer range declared beside
 * another section only has to admit it, because that section decides the install.
 */
function rewriteFor(
  occurrence: DependencyOccurrence,
  packument: Packument,
  allowed: string,
  version: string,
  declaredOnly: boolean,
  forced = false,
): Rewrite {
  const specification = occurrence.currentSpecification;
  if (
    occurrence.section === "peerDependencies" &&
    semver.satisfies(version, specification, { includePrerelease: true })
  )
    return {};
  const floor = forced ? null : highestClauseFloor(specification);
  if (floor && semver.lt(version, floor)) return {};
  const declared = semver.minVersion(specification)?.version ?? allowed;
  const { shape } = analyzeRange(specification);
  if (!shape || !semver.gt(version, declared)) return {};
  const proposed = rewriteRange(shape, version, isBreakingChange(allowed, version));
  if (proposed === specification) return {};
  if (!forced && !declaredOnly && !npmInstalls(packument, proposed, version))
    return { refused: proposed };
  return { proposed };
}

/** The newest release passed over for being deprecated or a prerelease. */
function skippedRelease(
  packument: Packument,
  above: string,
  target: string,
  declared: string,
  within: (version: string) => boolean,
): string | null {
  const newestFirst = [...publishedVersions(packument)].reverse();
  const version = newestFirst.find(
    (candidate) =>
      semver.gt(candidate, above) &&
      semver.lte(candidate, target) &&
      within(candidate) &&
      !eligible(packument, candidate, target, declared),
  );
  if (!version) return null;
  return `${metadata(packument, version)?.deprecated ? "deprecated" : "prerelease"} ${version}`;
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
  declaredOnly = false,
  note?: string,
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
  // `--force` writes without checks, so it compares ranges by what they allow.
  const allowed =
    mode === "force"
      ? semver.maxSatisfying(publishedVersions(packument), occurrence.currentSpecification)
      : resolveSpecificationVersion(occurrence.currentSpecification, packument);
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
  const declared = semver.minVersion(occurrence.currentSpecification)?.version ?? allowed;
  const skipped =
    mode === "force"
      ? null
      : skippedRelease(
          packument,
          selected,
          target,
          declared,
          (version) => mode === "upgrade" || !isBreakingChange(allowed, version),
        );
  const withVersions = {
    ...base,
    allowedVersion: allowed,
    selectedVersion: selected,
    ...(skipped ? { skipped } : {}),
  };
  // `update` stays inside the current line, but still reports a newer breaking one.
  const breakingTarget =
    mode === "update" && semver.gt(target, allowed) && isBreakingChange(allowed, target)
      ? target
      : null;
  const withBudget = (reason: string): string => {
    const complete = skipped ? `${reason}; skipped ${skipped}` : reason;
    return unproven
      ? `${complete}; the peer search stopped at its budget, so a newer compatible set may exist`
      : complete;
  };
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
  const manual = (reason: string): ReturnType<typeof planOne> => ({
    targetVersion: target,
    occurrence: { ...withVersions, status: "manual", reason: withBreaking(reason) },
  });
  const rewrite = (version: string): Rewrite =>
    rewriteFor(occurrence, packument, allowed, version, declaredOnly, mode === "force");
  const refusal = ({ refused }: Rewrite): string =>
    `npm would install ${installedByNpm(packument, refused!) ?? "nothing"} for ${refused}`;
  // Nothing is written. Say so loudly if npm is what stands between us and the tag.
  const kept = (reason: string): ReturnType<typeof planOne> => {
    if (!breakingTarget && semver.gt(target, allowed)) {
      const toTarget = rewrite(target);
      if (toTarget.refused) return manual(`${refusal(toTarget)}, not ${tag}@${target}`);
    }
    return unchanged(reason);
  };
  if (blocker) return manual(blocker);
  const floor = mode === "force" ? null : highestClauseFloor(occurrence.currentSpecification);
  if (
    floor &&
    semver.lt(target, floor) &&
    !(
      occurrence.section === "peerDependencies" &&
      semver.satisfies(selected, occurrence.currentSpecification, { includePrerelease: true })
    )
  )
    return manual(`${tag}@${target} is below the highest clause, which a rewrite would drop`);
  if (semver.gt(selected, target))
    return unchanged(`allowed version ${selected} is ahead of ${tag}@${target}`);
  if (
    occurrence.section === "peerDependencies" &&
    semver.satisfies(selected, occurrence.currentSpecification, { includePrerelease: true })
  )
    return unchanged("the selected version remains supported by the declared peer range");
  if (!semver.gt(selected, declared)) {
    if (note) return unchanged(note);
    return kept(
      selected === target
        ? "the declared version is current"
        : `compatible version ${selected} selected below ${tag}@${target}`,
    );
  }
  const analysis = analyzeRange(occurrence.currentSpecification);
  if (!analysis.shape) return manual(analysis.reason);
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
  const change = rewrite(selected);
  const proposedSpecification = change.proposed;
  if (!proposedSpecification) {
    return kept(
      change.refused
        ? refusal(change)
        : "the selected version cannot further rebase this range style",
    );
  }
  // Only `--force` can write a range that installs something else.
  const installs =
    mode === "force" && !declaredOnly ? installedByNpm(packument, proposedSpecification) : selected;
  const differs = installs && installs !== selected ? installs : null;
  return {
    targetVersion: target,
    occurrence: {
      ...withVersions,
      ...(differs ? { npmInstalls: differs } : {}),
      proposedSpecification,
      breakingTarget,
      status: breaking ? "breaking" : "safe",
      reason: withBreaking(
        `${
          note ??
          (selected === target
            ? "selected tag target is eligible"
            : `compatible version ${selected} selected below ${tag}@${target}`)
        }${differs ? `; npm would install ${differs} for ${proposedSpecification}` : ""}`,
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
  // npm can install a second copy for a local workspace's ordinary dependencies.
  const sections = [meta.peerDependencies, local ? undefined : meta.dependencies];
  return sections.flatMap((section, index) =>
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

/** Which section decides what npm installs, when a project names a package twice. */
const INSTALL_PRECEDENCE: readonly DependencySection[] = [
  "devDependencies",
  "optionalDependencies",
  "dependencies",
  "peerDependencies",
];

interface Solved {
  choices: Map<string, string>;
  blockers: Map<string, string>;
  /** Why a dependency's version was decided by what another depends on. */
  notes: Map<string, string>;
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
        INSTALL_PRECEDENCE.indexOf(left.section) - INSTALL_PRECEDENCE.indexOf(right.section) ||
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
        domain = publishedVersions(packument).filter(
          (version) =>
            semver.gte(version, minimum) &&
            semver.lte(version, target) &&
            eligible(packument, version, target, minimum) &&
            (mode === "upgrade" || !isBreakingChange(current, version)) &&
            // Only versions that npm would actually install can be assumed.
            rewriteFor(occurrence, packument, current, version, false).proposed !== undefined,
        );
      // Staying put is always possible, even above the tag target.
      if (!domain.includes(current)) domain.push(current);
      domain.sort(semver.compareBuild).reverse();
      advancing = domain.indexOf(current);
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
  // Only peers constrain the search. npm can install a second copy for an
  // ordinary dependency, so those never hold a package back.
  const peersOf = (name: string, version: string | null): Requirement[] =>
    required(name, version).filter(({ peer }) => peer);

  variables.forEach((name, index) => {
    domainOf(name).forEach((version, value) => {
      const providerMoves = moves(name, version);
      for (const requirement of peersOf(name, version)) {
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
    for (const requirement of peersOf(name, version)) {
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
  const search = (members: number[], from: SolverVariable[]) => {
    const position = new Map(members.map((member, index) => [member, index]));
    return solve(
      members.map((member) => from[member]),
      [...constraints.values()]
        .filter(({ left, right }) => position.has(left) && position.has(right))
        .sort((a, b) => a.left - b.left || a.right - b.right)
        .map(({ left, right, pairs }) => ({
          left: position.get(left)!,
          right: position.get(right)!,
          pairs,
        })),
      options.searchBudget ?? SEARCH_BUDGET,
    );
  };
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
    const solution = search(component, solverVariables);
    component.forEach((member, index) => {
      const name = variables[member];
      // Keeping everything is valid here, so there is always an answer.
      choices.set(name, domainOf(name)[solution.values![index]]);
      if (!solution.complete) unproven.add(name);
    });
  });

  const explain = (attempted: ReadonlyMap<string, string>): string | null => {
    const installed = new Map([...fixed, ...attempted]);
    for (const name of [...installed.keys()].sort(byCodeUnit)) {
      const version = installed.get(name)!;
      for (const requirement of required(name, version).filter(({ peer }) => peer)) {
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

  // Exact pins are then lined up with what the chosen packages depend on.
  const pins = variables.filter(
    (name) =>
      parseDependencySpecification(byName.get(name)!.currentSpecification).type === "version",
  );
  /** The chosen packages that depend on a pin, with the range each one asks for. */
  const dependents = (pin: string): { name: string; version: string; range: string }[] =>
    [...new Map([...fixed, ...choices])]
      .sort(([left], [right]) => byCodeUnit(left, right))
      .flatMap(([name, version]) =>
        name === pin || !version
          ? []
          : required(name, version)
              .filter(({ peer, dependency }) => !peer && dependency === pin)
              .map(({ range }) => ({ name, version, range })),
      );
  /** The versions of a pin that every dependent accepts; none if they disagree. */
  const fitting = (pin: string): string[] => {
    const asked = dependents(pin);
    if (asked.length === 0) return [];
    return domainOf(pin).filter((version) => asked.every(({ range }) => satisfies(version, range)));
  };
  /**
   * Re-solves one pin, restricted to what its dependents accept. Other exact
   * pins tied to it by peers may follow; everything else stays as chosen.
   */
  const lineUp = (pin: string, restricted: ReadonlyMap<string, string[]>): boolean => {
    const declaring = new Set(
      [...restricted.keys()].flatMap((name) => dependents(name).map((entry) => entry.name)),
    );
    const free = new Set([indexOf.get(pin)!]);
    for (const member of free)
      for (const neighbor of neighbors[member]) {
        const name = variables[neighbor];
        if (pins.includes(name) && !declaring.has(name)) free.add(neighbor);
      }
    const members = [...free].sort((left, right) => left - right);
    const limited = solverVariables.map((variable, index) => {
      if (!free.has(index)) return variable;
      const name = variables[index];
      const accepted = restricted.get(name);
      const allowed = domainOf(name).map((version, value) => {
        if (!variable.allowed[value] || (accepted && !accepted.includes(version))) return false;
        // Whatever does not move with this pin limits it as a fixed choice.
        return [...neighbors[index]].every((neighbor) => {
          if (free.has(neighbor)) return true;
          const constraint = constraints.get(
            `${Math.min(index, neighbor)} ${Math.max(index, neighbor)}`,
          )!;
          const other = domainOf(variables[neighbor]).indexOf(choices.get(variables[neighbor])!);
          return index < neighbor ? constraint.pairs[value][other] : constraint.pairs[other][value];
        });
      });
      return { ...variable, allowed };
    });
    const solution = search(members, limited);
    if (!solution.values) return false;
    members.forEach((member, index) => {
      const name = variables[member];
      choices.set(name, domainOf(name)[solution.values![index]]);
      if (!solution.complete) unproven.add(name);
    });
    return true;
  };
  const unaligned = new Map(choices);
  const lined = new Map<string, string[]>();
  // A pin that moves may change what another is asked for, so repeat until still.
  for (let pass = 0; pass <= pins.length; pass += 1) {
    const before = variables.map((name) => choices.get(name)).join(" ");
    for (const pin of pins) {
      const accepted = fitting(pin);
      lined.delete(pin);
      if (accepted.length > 0 && lineUp(pin, new Map([...lined, [pin, accepted]])))
        lined.set(pin, accepted);
    }
    if (variables.map((name) => choices.get(name)).join(" ") === before) break;
  }

  const notes = new Map<string, string>();
  for (const name of pins) {
    const version = choices.get(name)!;
    const verb = version === states.get(name)!.current ? "kept at" : "moved to";
    const asking = dependents(name).find(({ range }) => satisfies(version, range));
    if (lined.has(name) && asking)
      notes.set(name, `${verb} ${version}, which ${asking.name}@${asking.version} requires`);
    else if (version !== unaligned.get(name))
      notes.set(name, `${verb} ${version} to keep peer ranges with lined-up dependencies`);
  }

  const blockers = new Map<string, string>();
  for (const name of variables) {
    const state = states.get(name)!;
    if (state.advancing === 0 || choices.get(name) !== state.current || notes.has(name)) continue;
    const attempted = new Map(choices).set(name, state.domain[0]);
    blockers.set(
      name,
      explain(attempted) ?? "no jointly peer-compatible update advances this dependency",
    );
  }
  return { choices, blockers, notes, unproven };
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
        occurrence.section === "peerDependencies" &&
          context.some(
            (entry) =>
              entry.workspace === workspace &&
              entry.package === name &&
              entry.section !== "peerDependencies",
          ),
        solution?.notes.get(name),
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
