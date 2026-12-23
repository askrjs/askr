import semver from "semver";
import { describe, expect, test } from "vite-plus/test";
import { planUpdates } from "../src/update/planner";
import type { DependencyOccurrence, LocalPackage, Packument } from "../src/update/types";

type Peers = Record<string, string>;
interface Release {
  version: string;
  peerDependencies?: Peers;
  dependencies?: Peers;
  peerDependenciesMeta?: Record<string, { optional: boolean }>;
  deprecated?: string;
}
interface Fixture {
  name: string;
  spec: string;
  selected: boolean;
  target: string;
  releases: Release[];
}

function occurrence(
  name: string,
  spec: string,
  overrides: Partial<DependencyOccurrence> = {},
): DependencyOccurrence {
  return {
    package: name,
    workspace: "app",
    manifestPath: "/app/package.json",
    relativeManifestPath: "package.json",
    section: "dependencies",
    currentSpecification: spec,
    kind: "fetch",
    registryManaged: true,
    reason: "",
    ...overrides,
  };
}

function packument(target: string, releases: Release[]): Packument {
  return {
    "dist-tags": { latest: target },
    versions: Object.fromEntries(releases.map((release) => [release.version, release])),
  };
}

function plan(fixtures: Fixture[], mode: "update" | "upgrade", searchBudget?: number) {
  const occurrences = fixtures.map((entry) => occurrence(entry.name, entry.spec));
  return planUpdates({
    mode,
    searchBudget,
    occurrences: occurrences.filter((_, index) => fixtures[index].selected),
    contextOccurrences: occurrences,
    packuments: new Map(
      fixtures.map((entry) => [entry.name, packument(entry.target, entry.releases)]),
    ),
  });
}

const chosen = (result: ReturnType<typeof planUpdates>): Record<string, string | null> =>
  Object.fromEntries(
    result.decisions.map((decision) => [decision.package, decision.occurrences[0].selectedVersion]),
  );

function random(seed: number): (limit: number) => number {
  let state = seed * 7919 + 1;
  return (limit) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
}

const VERSIONS = ["1.0.0", "1.1.0", "1.2.0", "2.0.0", "2.1.0"];
const RANGES = ["^1.0.0", "^2.0.0", ">=1.1.0", "<1.2.0", "1.0.0", "~1.1.0 || ^2.1.0", "*"];

function fixtures(seed: number): Fixture[] {
  const next = random(seed);
  const names = ["a", "b", "c", "d", "e"].slice(0, 2 + next(4));
  return names.map((name) => {
    const releases = VERSIONS.filter((_, index) => index === 0 || next(4) > 0).map(
      (version): Release => {
        const peers: Peers = {};
        const meta: Record<string, { optional: boolean }> = {};
        for (const peer of [...names, "absent"]) {
          if (peer === name || next(peer === "absent" ? 12 : 3) !== 0) continue;
          peers[peer] = RANGES[next(RANGES.length)];
          if (next(4) === 0) meta[peer] = { optional: true };
        }
        const release: Release = { version, peerDependencies: peers, peerDependenciesMeta: meta };
        const dependencies = names.filter((other) => other !== name && next(5) === 0);
        if (dependencies.length > 0)
          release.dependencies = Object.fromEntries(
            dependencies.map((other) => [other, RANGES[next(RANGES.length)]]),
          );
        if (next(10) === 0) release.deprecated = "do not use";
        return release;
      },
    );
    const published = releases.map((release) => release.version);
    const floor = published[next(published.length)];
    const higher = published[next(published.length)];
    const style = next(6);
    return {
      name,
      spec:
        style === 0
          ? floor
          : style === 1
            ? `~${floor}`
            : style === 2 && semver.gt(higher, floor)
              ? `^${floor} || ^${higher}`
              : `^${floor}`,
      selected: next(6) !== 0,
      target: published[next(3) === 0 ? next(published.length) : published.length - 1],
      releases,
    };
  });
}

/** What npm installs for a range: `latest` if it fits, else the best fit. */
function npmInstalls(entry: Fixture, range: string): string {
  const fits = entry.releases.filter(({ version }) => semver.satisfies(version, range));
  const current = fits.filter((release) => !release.deprecated);
  const latest = current.find((release) => release.version === entry.target);
  return (
    latest?.version ??
    (current.length > 0 ? current : fits).map((release) => release.version).sort(semver.rcompare)[0]
  );
}

/** The range that choosing `version` writes, for the specification styles used here. */
function written(entry: Fixture, version: string): string {
  if (!semver.gt(version, semver.minVersion(entry.spec)!)) return entry.spec;
  const current = npmInstalls(entry, entry.spec);
  const clauses = entry.spec.split(" || ");
  const highest = clauses[clauses.length - 1];
  if (semver.lt(version, semver.minVersion(highest)!)) return entry.spec;
  const operator = /^[~^]/.exec(highest)?.[0] ?? "";
  const next = `${operator}${version}`;
  if (clauses.length === 1 || semver.major(version) !== semver.major(current)) return next;
  return [...clauses.slice(0, -1), next].join(" || ");
}

/** The documented rules, applied by trying every combination. */
function exhaustive(entries: Fixture[], mode: "update" | "upgrade") {
  const current = new Map(entries.map((entry) => [entry.name, npmInstalls(entry, entry.spec)]));
  const domains = entries.map((entry) => {
    const now = current.get(entry.name)!;
    if (!entry.selected) return [now];
    const floor = semver.minVersion(entry.spec)!.version;
    const versions = entry.releases
      .filter(
        ({ version, deprecated }) =>
          semver.gte(version, floor) &&
          semver.lte(version, entry.target) &&
          (!deprecated || version === floor || version === entry.target) &&
          (mode === "upgrade" || semver.major(version) === semver.major(now)) &&
          npmInstalls(entry, written(entry, version)) === version,
      )
      .map(({ version }) => version);
    return [...new Set([...versions, now])].sort(semver.rcompare);
  });
  const valid = (versions: string[]): boolean => {
    const installed = new Map(entries.map((entry, index) => [entry.name, versions[index]]));
    return entries.every((entry, index) => {
      const release = entry.releases.find((item) => item.version === versions[index])!;
      return Object.entries(release.peerDependencies ?? {}).every(([name, range]) => {
        const version = installed.get(name);
        const moved =
          versions[index] !== current.get(entry.name) ||
          (version !== undefined && version !== current.get(name));
        if (!moved) return true;
        if (version === undefined) return release.peerDependenciesMeta?.[name]?.optional === true;
        return semver.satisfies(version, range);
      });
    });
  };
  const advances = (versions: string[], index: number): boolean =>
    semver.gt(versions[index], current.get(entries[index].name)!);
  const solveAll = (): string[] => {
    let best: { count: number; ranks: number[]; versions: string[] } | undefined;
    const visit = (versions: string[]): void => {
      if (versions.length < entries.length) {
        for (const version of domains[versions.length]) visit([...versions, version]);
        return;
      }
      if (!valid(versions)) return;
      const ranks = versions.map((version, index) => domains[index].indexOf(version));
      const count = versions.filter((_, index) => advances(versions, index)).length;
      const differs = best ? ranks.findIndex((rank, index) => rank !== best!.ranks[index]) : -1;
      if (
        !best ||
        count > best.count ||
        (count === best.count && differs !== -1 && ranks[differs] < best.ranks[differs])
      )
        best = { count, ranks, versions };
    };
    visit([]);
    return best!.versions;
  };
  const free = solveAll();
  return {
    free: Object.fromEntries(entries.map((entry, index) => [entry.name, free[index]])),
    domains: new Map(entries.map((entry, index) => [entry.name, domains[index]])),
    current,
    valid: (versions: Record<string, string>) =>
      valid(entries.map((entry) => versions[entry.name] ?? current.get(entry.name)!)),
  };
}

const isPin = (entry: Fixture): boolean => semver.valid(entry.spec) !== null;

/**
 * Ranged packages follow peers alone. An exact pin takes the newest version that
 * the chosen dependencies on it allow, unless peers rule every such version out.
 */
function checkAgainstOracle(entries: Fixture[], mode: "update" | "upgrade", seed: number): void {
  const oracle = exhaustive(entries, mode);
  const result = plan(entries, mode);
  const selected = chosen(result) as Record<string, string>;
  const all = Object.fromEntries(
    entries.map((entry) => [entry.name, selected[entry.name] ?? oracle.current.get(entry.name)!]),
  );
  expect(brokenPeers(entries, result), `seed ${seed}`).toEqual([]);
  for (const entry of entries) {
    if (!entry.selected) continue;
    if (!isPin(entry)) {
      expect(all[entry.name], `seed ${seed} ${entry.name}`).toBe(oracle.free[entry.name]);
      continue;
    }
    const ranges = entries.flatMap((provider) => {
      const range = provider.releases.find((item) => item.version === all[provider.name])
        ?.dependencies?.[entry.name];
      return range ? [range] : [];
    });
    const fitting = oracle.domains
      .get(entry.name)!
      .filter((version) => ranges.every((range) => semver.satisfies(version, range)));
    if (ranges.length === 0 || fitting.length === 0) continue;
    const better = fitting.find(
      (version) =>
        (!fitting.includes(all[entry.name]) || semver.gt(version, all[entry.name])) &&
        oracle.valid({ ...all, [entry.name]: version }),
    );
    expect(better, `seed ${seed} ${entry.name}@${all[entry.name]}`).toBeUndefined();
  }
}

/** Installs every range the plan leaves behind and looks for a newly broken peer. */
function brokenPeers(entries: Fixture[], result: ReturnType<typeof planUpdates>): string[] {
  const before = new Map(entries.map((entry) => [entry.name, npmInstalls(entry, entry.spec)]));
  const after = new Map(
    entries.map((entry) => {
      const proposed = result.decisions.find((decision) => decision.package === entry.name)
        ?.occurrences[0].proposedSpecification;
      return [entry.name, npmInstalls(entry, proposed ?? entry.spec)];
    }),
  );
  return entries.flatMap((entry) => {
    const release = entry.releases.find((item) => item.version === after.get(entry.name))!;
    return Object.entries(release.peerDependencies ?? {}).flatMap(([peer, range]) => {
      const version = after.get(peer);
      if (after.get(entry.name) === before.get(entry.name) && version === before.get(peer))
        return [];
      const held = version
        ? semver.satisfies(version, range)
        : release.peerDependenciesMeta?.[peer]?.optional === true;
      return held ? [] : [`${entry.name}@${release.version} with ${peer}@${version}`];
    });
  });
}

describe("update peer solver", () => {
  test.each(["update", "upgrade"] as const)(
    "%s agrees with an exhaustive search and breaks no peer on 3,000 sets",
    (mode) => {
      for (let seed = 1; seed <= 3000; seed += 1) {
        const entries = fixtures(seed);
        if (entries.some((entry) => entry.selected)) checkAgainstOracle(entries, mode, seed);
      }
    },
    60_000,
  );

  test("gives the same plan whatever order the input arrives in", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const entries = fixtures(seed);
      const reversed = [...entries].reverse().map((entry) => ({
        ...entry,
        releases: [...entry.releases].reverse().map((release) => ({
          ...release,
          peerDependencies: Object.fromEntries(
            Object.entries(release.peerDependencies ?? {}).reverse(),
          ),
          dependencies: Object.fromEntries(Object.entries(release.dependencies ?? {}).reverse()),
        })),
      }));
      for (const budget of [undefined, 40])
        expect(plan(reversed, "upgrade", budget), `seed ${seed}`).toEqual(
          plan(entries, "upgrade", budget),
        );
    }
  });

  /** Linked triples in which only one member can move, so optimality is slow to prove. */
  const triples = (count: number): Fixture[] => {
    const name = (index: number): string => `p-${String(index).padStart(2, "0")}`;
    return Array.from({ length: count * 3 }, (_, index) => {
      const triple = index - (index % 3);
      const others = [triple, triple + 1, triple + 2].filter((other) => other !== index);
      if (index % 3 === 2 && index + 1 < count * 3) others.push(index + 1);
      return {
        name: name(index),
        spec: "1.0.0",
        selected: true,
        target: "1.1.0",
        releases: [
          { version: "1.0.0" },
          {
            version: "1.1.0",
            peerDependencies: Object.fromEntries(others.map((other) => [name(other), "1.0.0"])),
          },
        ],
      };
    });
  };

  test("uses the best set found and says so when the budget runs out", () => {
    const entries = triples(16);
    const result = plan(entries, "upgrade", 20_000);
    const moved = entries.filter((entry) => chosen(result)[entry.name] === "1.1.0");

    expect(moved).toHaveLength(16);
    for (const entry of moved)
      for (const peer of Object.keys(entry.releases[1].peerDependencies!))
        expect(chosen(result)[peer]).toBe("1.0.0");
    expect(result.decisions.every((decision) => decision.reason.includes("budget"))).toBe(true);
  });

  test("keeps independent packages unqualified when another group runs out", () => {
    const independent: Fixture = {
      name: "solo",
      spec: "1.0.0",
      selected: true,
      target: "1.1.0",
      releases: [{ version: "1.0.0" }, { version: "1.1.0" }],
    };
    const entries = Array.from({ length: 24 }, (_, index) => ({
      name: `dense-${index}`,
      spec: "1.0.0",
      selected: true,
      target: "1.9.0",
      releases: Array.from({ length: 10 }, (__, minor) => ({
        version: `1.${minor}.0`,
        peerDependencies: { [`dense-${(index + 1) % 24}`]: `>=1.${minor}.0` },
      })),
    }));
    const result = plan([...entries, independent], "upgrade", 2_000);
    const solo = result.decisions.find((decision) => decision.package === "solo")!;

    expect(solo.occurrences[0].selectedVersion).toBe("1.1.0");
    expect(solo.reason).not.toContain("budget");
  });

  test("advances every package of a large compatible set", () => {
    const entries: Fixture[] = Array.from({ length: 60 }, (_, index) => ({
      name: `p-${index}`,
      spec: "1.0.0",
      selected: true,
      target: "1.19.0",
      releases: Array.from({ length: 20 }, (__, minor) => ({
        version: `1.${minor}.0`,
        peerDependencies: (index === 0 ? {} : { "p-0": "^1.0.0" }) as Peers,
      })),
    }));
    const result = plan(entries, "upgrade");

    expect(Object.values(chosen(result))).toEqual(entries.map(() => "1.19.0"));
    expect(result.decisions.some((decision) => decision.reason.includes("budget"))).toBe(false);
  }, 60_000);

  test("leaves a dependency that is already ahead of its dist-tag", () => {
    const result = plan(
      [
        {
          name: "host",
          spec: "^2.0.0",
          selected: true,
          target: "1.0.0",
          releases: [{ version: "1.0.0" }, { version: "2.0.0" }],
        },
        {
          name: "plugin",
          spec: "^1.0.0",
          selected: true,
          target: "1.1.0",
          releases: [
            { version: "1.0.0", peerDependencies: { host: "^2.0.0" } },
            { version: "1.1.0", peerDependencies: { host: "^2.0.0" } },
          ],
        },
      ],
      "upgrade",
    );

    expect(chosen(result)).toEqual({ host: "2.0.0", plugin: "1.1.0" });
    expect(result.decisions[0].status).toBe("current");
  });
});

describe("peer ranges of local workspaces", () => {
  const releases = [{ version: "18.0.0" }, { version: "19.0.0" }];
  const packuments = new Map([["react", packument("19.0.0", releases)]]);
  const react = occurrence("react", "^18.0.0");
  const lib = occurrence("lib", "workspace:^", { kind: "local", registryManaged: false });

  test.each([
    [{ react: "^18.0.0" }, "18.0.0"],
    [{ react: ">=18.0.0" }, "19.0.0"],
    [{ react: "workspace:*" }, "19.0.0"],
  ])("honours %j from a workspace the project depends on", (peerDependencies, version) => {
    const result = planUpdates({
      mode: "upgrade",
      occurrences: [react],
      contextOccurrences: [react, lib],
      packuments,
      localVersions: new Map([["lib", "1.0.0"]]),
      localPackages: new Map<string, LocalPackage>([["lib", { peerDependencies }]]),
    });

    expect(result.decisions[0].occurrences[0].selectedVersion).toBe(version);
    if (version === "18.0.0")
      expect(result.decisions[0].reason).toBe("lib@1.0.0 requires react@^18.0.0");
  });

  test("follows the peer range the same run writes into that workspace", () => {
    const peer = occurrence("react", "^18.0.0", {
      workspace: "lib",
      manifestPath: "/app/lib/package.json",
      relativeManifestPath: "lib/package.json",
      section: "peerDependencies",
    });
    const result = planUpdates({
      mode: "upgrade",
      occurrences: [react, peer],
      contextOccurrences: [react, lib, peer],
      packuments,
      localVersions: new Map([["lib", "1.0.0"]]),
      localPackages: new Map<string, LocalPackage>([
        ["lib", { peerDependencies: { react: "^18.0.0" } }],
      ]),
    });

    expect(
      result.decisions[0].occurrences.map((entry) => entry.proposedSpecification).sort(),
    ).toEqual(["^19.0.0", "^19.0.0"]);
  });
});

describe("versions npm would install", () => {
  const plugin: Fixture = {
    name: "plugin",
    spec: "1.0.0",
    selected: true,
    target: "1.1.0",
    releases: [
      { version: "1.0.0", peerDependencies: { host: "*" } },
      { version: "1.1.0", peerDependencies: { host: "<18.3.0" } },
    ],
  };
  const host = (spec: string): Fixture => ({
    name: "host",
    spec,
    selected: true,
    target: "18.3.1",
    releases: [{ version: "18.2.0" }, { version: "18.3.1" }],
  });

  test.each([
    ["update", "^18.2.0"],
    ["upgrade", "^18.2.0"],
    ["update", "18.x"],
    ["update", ">=18.2.0 <19.0.0"],
  ] as const)("%s holds a plugin back rather than assume an older host for %s", (mode, spec) => {
    const result = plan([host(spec), plugin], mode);

    expect(result.decisions[1].occurrences[0]).toMatchObject({
      status: "manual",
      proposedSpecification: null,
      reason: "plugin@1.1.0 requires host@<18.3.0",
    });
    expect(result.decisions[0].occurrences[0].selectedVersion).toBe("18.3.1");
  });

  test("holds the plugin back when the host is only a peer dependency", () => {
    const entries = [host("^18.2.0"), plugin];
    const occurrences = [
      occurrence("host", "^18.2.0", { section: "peerDependencies" }),
      occurrence("plugin", "1.0.0"),
    ];
    const result = planUpdates({
      mode: "upgrade",
      occurrences,
      packuments: new Map(
        entries.map((entry) => [entry.name, packument(entry.target, entry.releases)]),
      ),
    });

    expect(result.decisions[1].occurrences[0].status).toBe("manual");
  });

  test("moves an exactly pinned host to the version the plugin needs", () => {
    const pinned = host("18.2.0");
    pinned.releases.splice(1, 0, { version: "18.2.5" });

    expect(chosen(plan([pinned, plugin], "upgrade"))).toEqual({
      host: "18.2.5",
      plugin: "1.1.0",
    });
  });

  test("reports a tag target that npm would not install for the rewritten range", () => {
    const releases = [{ version: "1.0.0" }, { version: "2.0.0" }, { version: "2.1.0" }];
    const result = planUpdates({
      mode: "upgrade",
      cliTag: "next",
      occurrences: [occurrence("a", "^1.0.0")],
      packuments: new Map([
        ["a", { ...packument("1.0.0", releases), "dist-tags": { latest: "1.0.0", next: "2.0.0" } }],
      ]),
    });

    expect(result.decisions[0].occurrences[0]).toMatchObject({
      status: "manual",
      proposedSpecification: null,
    });
    expect(result.decisions[0].reason).toContain("npm would install 2.1.0 for ^2.0.0");
  });

  test.each([
    ["^1.0.0", "1.0.0", "2.0.0", "^2.0.0", "2.1.0"],
    ["^1.0.0 || ^2.0.0", "1.5.0", "1.5.0", "^1.5.0", undefined],
  ])(
    "force writes %s for the tag and names any other version npm would install",
    (spec, latest, next, proposed, installs) => {
      const releases = ["1.0.0", "1.5.0", "2.0.0", "2.1.0"].map((version) => ({ version }));
      const result = planUpdates({
        mode: "force",
        cliTag: "next",
        occurrences: [occurrence("a", spec)],
        packuments: new Map([
          ["a", { ...packument(latest, releases), "dist-tags": { latest, next } }],
        ]),
      });
      const written = result.decisions[0].occurrences[0];

      expect(written.proposedSpecification).toBe(proposed);
      expect(written.npmInstalls).toBe(installs);
      if (installs) expect(written.reason).toContain(`npm would install ${installs}`);
    },
  );

  test.each([
    ["update", "^1.0.0 || ^3.0.0", ["1.0.0", "1.5.0"]],
    ["upgrade", "^1.0.0 || ^2.0.0", ["1.0.0", "1.5.0", "2.0.0"]],
  ] as const)("%s leaves %s alone rather than drop its highest clause", (mode, spec, published) => {
    const result = planUpdates({
      mode,
      occurrences: [occurrence("a", spec)],
      packuments: new Map([
        [
          "a",
          packument(
            "1.5.0",
            published.map((version) => ({ version })),
          ),
        ],
      ]),
    });

    expect(result.decisions[0].occurrences[0]).toMatchObject({
      status: "manual",
      proposedSpecification: null,
    });
  });

  test("lets a consumer move past a local workspace's ordinary dependencies", () => {
    const result = planUpdates({
      mode: "upgrade",
      occurrences: [occurrence("react", "^18.0.0")],
      contextOccurrences: [
        occurrence("react", "^18.0.0"),
        occurrence("lib", "workspace:^", { kind: "local", registryManaged: false }),
      ],
      packuments: new Map([
        ["react", packument("19.0.0", [{ version: "18.0.0" }, { version: "19.0.0" }])],
      ]),
      localVersions: new Map([["lib", "1.0.0"]]),
      localPackages: new Map([["lib", { dependencies: { react: "^18.0.0" } }]]),
    });

    expect(result.decisions[0].occurrences[0].selectedVersion).toBe("19.0.0");
  });

  test.each([
    ["deprecated 1.5.0", { version: "1.5.0", deprecated: "broken" }],
    ["prerelease 1.5.0-rc.1", { version: "1.5.0-rc.1" }],
  ])("names a skipped %s", (description, skipped) => {
    const result = planUpdates({
      occurrences: [occurrence("a", "^1.0.0")],
      packuments: new Map([
        [
          "a",
          packument("2.0.0", [
            { version: "1.0.0" },
            { version: "1.4.0" },
            skipped,
            { version: "2.0.0" },
          ]),
        ],
      ]),
    });

    expect(result.decisions[0].reason).toContain(`skipped ${description}`);
    expect(result.decisions[0].occurrences[0].proposedSpecification).toBe("^1.4.0");
  });
});

describe("exact pins beside a package that depends on them", () => {
  const provider = (name: string, pinned: Record<string, string>): Fixture => ({
    name,
    spec: "1.0.0",
    selected: true,
    target: Object.keys(pinned).at(-1)!,
    releases: Object.entries(pinned).map(([version, range]) => ({
      version,
      dependencies: { vitest: range },
    })),
  });
  const vitest = (spec: string): Fixture => ({
    name: "vitest",
    spec,
    selected: true,
    target: "4.1.11",
    releases: ["4.1.9", "4.1.10", "4.1.11"].map((version) => ({ version })),
  });
  const vitePlus = provider("vite-plus", { "1.0.0": "4.1.10", "1.1.0": "4.1.10" });
  const occurrenceOf = (result: ReturnType<typeof planUpdates>, name: string) =>
    result.decisions.find((decision) => decision.package === name)!.occurrences[0];

  test.each([
    ["4.1.10", "4.1.10", "current", null],
    ["4.1.9", "4.1.10", "safe", "4.1.10"],
    ["4.1.11", "4.1.11", "current", null],
  ])("a pin at %s ends at %s", (pin, selectedVersion, status, proposedSpecification) => {
    for (const mode of ["update", "upgrade"] as const) {
      const result = plan([vitePlus, vitest(pin)], mode);

      expect(occurrenceOf(result, "vitest")).toMatchObject({
        selectedVersion,
        status,
        proposedSpecification,
      });
      expect(occurrenceOf(result, "vite-plus").selectedVersion).toBe("1.1.0");
      if (pin !== "4.1.11")
        expect(occurrenceOf(result, "vitest").reason).toContain("vite-plus@1.1.0 requires");
    }
  });

  test("follows the version the provider moves to", () => {
    const moving = provider("vite-plus", { "1.0.0": "4.1.10", "1.1.0": "4.1.11" });

    expect(chosen(plan([moving, vitest("4.1.10")], "upgrade")).vitest).toBe("4.1.11");
  });

  test("ignores two packages that disagree", () => {
    const other = provider("other", { "1.0.0": "4.1.9" });
    const result = plan([vitePlus, other, vitest("4.1.10")], "upgrade");

    expect(chosen(result).vitest).toBe("4.1.11");
  });

  test("puts a peer range on the pin first", () => {
    const plugin: Fixture = {
      name: "plugin",
      spec: "^1.0.0",
      selected: true,
      target: "1.0.0",
      releases: [{ version: "1.0.0", peerDependencies: { vitest: ">=4.1.11" } }],
    };
    const result = plan([vitePlus, plugin, vitest("4.1.9")], "upgrade");

    expect(chosen(result).vitest).toBe("4.1.11");
    expect(chosen(result)["vite-plus"]).toBe("1.1.0");
  });

  test("moves pins that peers tie together", () => {
    const coverage: Fixture = {
      name: "coverage",
      spec: "4.1.10",
      selected: true,
      target: "4.1.11",
      releases: ["4.1.10", "4.1.11"].map((version) => ({
        version,
        peerDependencies: { vitest: version },
      })),
    };
    const result = plan([vitePlus, coverage, vitest("4.1.10")], "upgrade");

    expect(chosen(result)).toEqual({ coverage: "4.1.10", "vite-plus": "1.1.0", vitest: "4.1.10" });
    expect(result.decisions.map((decision) => decision.status)).not.toContain("manual");
  });
});
