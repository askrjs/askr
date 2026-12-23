import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { runSkillReview } from "../src/bin/skill-review";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

it("reviews a project whose lockfiles are larger than a reviewable file", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr skill review "));
  roots.push(root);
  await fs.writeFile(path.join(root, "package.json"), "{}");
  for (const name of ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml"])
    await fs.writeFile(path.join(root, name), " ".repeat(3 * 1024 * 1024));

  await expect(runSkillReview("foundation", { cwd: root })).resolves.toMatchObject({
    filesScanned: 1,
  });
});
