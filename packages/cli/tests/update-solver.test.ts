import semver from "semver";
import { describe, expect, test } from "vite-plus/test";
import { planUpdates } from "../src/update/planner";
import type { DependencyOccurrence, LocalPackage, Packument } from "../src/update/types";

type Peers = Record<string, string>;
interface Release {
  version: string;
  peerDependencies?: Peers;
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
        if (next(10) === 0) release.deprecated = "do not use";
        return release;
      },
    );
    const published = releases.map((release) => release.version);
    const floor = published[next(published.length)];
    return {
      name,
      spec: next(3) === 0 ? floor : `^${floor}`,
      selected: next(6) !== 0,
      target: published[next(3) === 0 ? next(published.length) : published.length - 1],
      releases,
    };
  });
}

/** The documented rules, applied by trying every combination. */
function exhaustive(entries: Fixture[], mode: "update" | "upgrade"): Record<string, string> {
  const current = new Map(
    entries.map((entry) => [
      entry.name,
      semver.maxSatisfying(
        entry.releases.map((release) => release.version),
        entry.spec,
      )!,
    ]),
  );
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
          (mode === "upgrade" || semver.major(version) === semver.major(now)),
      )
      .map(({ version }) => version)
      .sort(semver.rcompare);
    return versions.includes(now) ? versions : [...versions, now];
  });
  const valid = (versions: string[]): boolean => {
    const installed = new Map(entries.map((entry, index) => [entry.name, versions[index]]));
    return entries.every((entry, index) => {
      const release = entry.releases.find((item) => item.version === versions[index])!;
      return Object.entries(release.peerDependencies ?? {}).every(([peer, range]) => {
        const version = installed.get(peer);
        const moved =
          versions[index] !== current.get(entry.name) ||
          (version !== undefined && version !== current.get(peer));
        if (!moved) return true;
        if (version === undefined) return release.peerDependenciesMeta?.[peer]?.optional === true;
        return semver.satisfies(version, range);
      });
    });
  };
  let best: { advances: number; ranks: number[]; versions: string[] } | undefined;
  const visit = (versions: string[]): void => {
    if (versions.length < entries.length) {
      for (const version of domains[versions.length]) visit([...versions, version]);
      return;
    }
    if (!valid(versions)) return;
    const ranks = versions.map((version, index) => domains[index].indexOf(version));
    const advances = versions.filter((version, index) =>
      semver.gt(version, current.get(entries[index].name)!),
    ).length;
    const differs = best ? ranks.findIndex((rank, index) => rank !== best!.ranks[index]) : -1;
    if (
      !best ||
      advances > best.advances ||
      (advances === best.advances && differs !== -1 && ranks[differs] < best.ranks[differs])
    )
      best = { advances, ranks, versions };
  };
  visit([]);
  return Object.fromEntries(
    entries.flatMap((entry, index) =>
      entry.selected ? [[entry.name, best!.versions[index]] as const] : [],
    ),
  );
}

describe("update peer solver", () => {
  test.each(["update", "upgrade"] as const)(
    "%s agrees with an exhaustive search on 3,000 small sets",
    (mode) => {
      for (let seed = 1; seed <= 3000; seed += 1) {
        const entries = fixtures(seed);
        if (!entries.some((entry) => entry.selected)) continue;
        const result = plan(entries, mode);
        expect(chosen(result), `seed ${seed}`).toEqual(exhaustive(entries, mode));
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
