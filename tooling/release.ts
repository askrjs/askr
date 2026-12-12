import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

type Archive = { name: string; version: string; filename: string; integrity: string };

export async function published(pkg: Archive, sha: string, request = fetch) {
  const { name, version, integrity } = pkg;
  const response = await request(
    `https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`,
  );
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`npm lookup failed for ${name}@${version}: ${response.status}`);
  const remote = await response.json();
  if (remote.gitHead !== sha || remote.dist?.integrity !== integrity) {
    throw new Error(`Release collision: ${name}@${version} has a different commit or tarball`);
  }
  return true;
}

export function releaseVersion(packages: Archive[]) {
  const versions = new Set(packages.map((p) => p.version));
  if (versions.size !== 1) throw new Error("Merge a coordinated version bump before staging");
  return packages[0].version;
}

async function run(command: string) {
  const sha = process.env.GITHUB_SHA;
  if (!sha) throw new Error("Expected the workflow commit");
  if (command === "check") {
    const packages: Archive[] = JSON.parse(readFileSync("release.json", "utf8"));
    console.log("Release", releaseVersion(packages));
    await Promise.all(packages.map((p) => published(p, sha)));
  } else if (command === "stage") {
    const pkg: Archive = JSON.parse(process.env.PACKAGE!);
    if (await published(pkg, sha)) return console.log(pkg.name, "already published and verified");
    const file = "./release/" + pkg.filename;
    const digest = createHash("sha512").update(readFileSync(file)).digest("base64");
    if ("sha512-" + digest !== pkg.integrity) throw new Error("Archive integrity mismatch");
    const tag = pkg.version.includes("-") ? "next" : "latest";
    execFileSync(
      "npm",
      ["stage", "publish", file, "--ignore-scripts", "--access", "public", "--tag", tag],
      { stdio: "inherit" },
    );
  } else if (command === "wait") {
    const packages: Archive[] = JSON.parse(process.env.PACKAGES!);
    for (const pkg of packages) {
      console.log("Waiting for", pkg.name, pkg.version);
      while (!(await published(pkg, sha))) await delay(30_000);
    }
  } else throw new Error("Expected check, stage or wait");
}

if (import.meta.main) await run(process.argv[2]);
