import { execFileSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { gt, inc, rcompare, satisfies, valid } from "semver";

export function nextVersion(versions: string[], args: string[]): string {
  const current = versions.toSorted(rcompare)[0];
  if (!current) throw new Error("No public packages to bump");
  const [argument = "patch"] = args;
  const kind = argument.replace(/^--/, "");
  const version =
    kind === "patch" || kind === "minor" || kind === "major"
      ? inc(current, kind)
      : valid(argument) === argument
        ? argument
        : null;
  if (!version || args.length > 1)
    throw new Error("Usage: npm run bump [patch|minor|major|<exact-semver>]");
  if (!gt(version, current)) throw new Error(`${version} must exceed ${current}`);
  return version;
}

if (import.meta.main) {
  const read = (file: string) => readFileSync(file, "utf8");
  const workspaces: string[] = JSON.parse(read("package.json")).workspaces;
  const packages = new Set(workspaces.filter((dir) => dir.startsWith("packages/")));
  const manifests = [...packages].map((dir) => JSON.parse(read(dir + "/package.json")));
  const names = new Set(manifests.map((pkg) => pkg.name));
  const version = nextVersion(
    manifests.map((pkg) => pkg.version),
    process.argv.slice(2),
  );
  const changes = new Map<string, string>();
  const today = new Date().toISOString().slice(0, 10);

  for (const dir of [...workspaces, ...globSync("packages/cli/templates/*")]) {
    const path = dir + "/package.json";
    const source = read(path);
    const manifest = JSON.parse(source);
    if (packages.has(dir)) {
      manifest.version = version;
      const file = dir + "/CHANGELOG.md";
      const log = read(file);
      const match = /^## (\[?Unreleased\]?)\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(log);
      if (!match) throw new Error(`Missing Unreleased section in ${file}`);
      const heading = match[1].replace("Unreleased", version);
      const notes =
        match[2].trim() || "- Align the package version with the coordinated Askr release.";
      changes.set(
        file,
        log.replace(match[0], () => `## ${match[1]}\n\n## ${heading} - ${today}\n\n${notes}\n\n`),
      );
    }
    // Keep existing consumer floors while allowing npm to link the new workspace version.
    for (const field of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      for (const [name, range] of Object.entries<string>(manifest[field] ?? {})) {
        if (names.has(name) && !satisfies(version, range))
          manifest[field][name] = `${range} || ^${version}`;
      }
    }
    if (JSON.stringify(manifest) !== JSON.stringify(JSON.parse(source)))
      changes.set(path, JSON.stringify(manifest, null, 2) + "\n");
  }

  // The standalone Vite+ starter installs the tarball produced by npm pack.
  const starterFile = "packages/vite/examples/vite-plus/package.json";
  const starter = JSON.parse(read(starterFile));
  starter.devDependencies["@askrjs/vite"] = `file:../../askrjs-vite-${version}.tgz`;
  changes.set(starterFile, JSON.stringify(starter, null, 2) + "\n");

  for (const [file, text] of changes) writeFileSync(file, text);
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath!,
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { stdio: "inherit" },
  );
  console.log(
    `Prepared ${packages.size} packages at ${version}. Review the changelogs and dependency ranges before opening the bump PR.`,
  );
}
