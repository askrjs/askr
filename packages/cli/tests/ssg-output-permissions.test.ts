import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouteRegistry, route } from "@askrjs/askr/router";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { runSsgCli } from "../src/bin/ssg";

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-ssg-permissions-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const mode = async (directory: string) => (await fs.stat(directory)).mode & 0o7777;

async function run(...args: string[]): Promise<number> {
  return runSsgCli(
    ["--config", "ssg.config.ts", "--output", "site", ...args],
    {
      cwd: () => root,
      existsSync: () => true,
      importConfig: async () => ({
        registry: createRouteRegistry(() => {
          route("/", () => null);
        }),
        sitemap: false,
      }),
    },
    { log: () => {}, error: () => {} },
  );
}

test("creates a new output directory with the default permissions", async () => {
  const reference = path.join(root, "reference");
  await fs.mkdir(reference);

  expect(await run()).toBe(0);

  expect(await mode(path.join(root, "site"))).toBe(await mode(reference));
});

// Windows has no modes: chmod and stat leave these equal.
test.each([0o755, 0o775, 0o750, 0o700])(
  "keeps the permissions of an existing output directory (%i)",
  async (permissions) => {
    const output = path.join(root, "site");
    await fs.mkdir(output);
    await fs.chmod(output, permissions);
    const before = await mode(output);

    for (const args of [[], [], ["--incremental"]]) {
      expect(await run(...args)).toBe(0);
      expect(await mode(output)).toBe(before);
    }
  },
);

/** A group the user belongs to other than the one new directories get. */
async function otherGroup(): Promise<number | undefined> {
  const { gid } = await fs.stat(root);
  return process.getgroups?.().find((group) => group !== gid);
}

test("keeps the group and setgid bit of an existing output directory", async ({ skip }) => {
  const group = await otherGroup();
  if (group === undefined) return skip();
  const output = path.join(root, "site");
  await fs.mkdir(output);
  await fs.chown(output, -1, group);
  await fs.chmod(output, 0o2775);

  for (const args of [[], [], ["--incremental"]]) {
    expect(await run(...args)).toBe(0);
    expect((await fs.stat(output)).gid).toBe(group);
    expect(await mode(output)).toBe(0o2775);
    expect((await fs.stat(path.join(output, "index.html"))).gid).toBe(group);
  }
});

test("drops setgid rather than give it to another group", async ({ skip }) => {
  const group = await otherGroup();
  if (group === undefined) return skip();
  const output = path.join(root, "site");
  await fs.mkdir(output);
  await fs.chown(output, -1, group);
  await fs.chmod(output, 0o2775);
  vi.spyOn(fs, "chown").mockRejectedValue(Object.assign(new Error("denied"), { code: "EPERM" }));

  expect(await run()).toBe(0);

  expect(await mode(output)).toBe(0o775);
});
