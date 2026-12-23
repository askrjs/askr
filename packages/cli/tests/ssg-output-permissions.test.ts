import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouteRegistry, route } from "@askrjs/askr/router";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { runSsgCli } from "../src/bin/ssg";

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-ssg-permissions-"));
});

afterEach(async () => {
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
