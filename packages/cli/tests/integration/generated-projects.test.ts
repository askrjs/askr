import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { runAddCli } from "../../src/bin/add";
import { runCreateCli } from "../../src/bin/create";
import { checkProject, createWorkspaceRoot } from "../helpers/generated-project";

// Generated code is only known to work once the project that contains it passes
// its own checks. These run them against the built workspace packages.

const templates = ["ssr", "spa", "startkit", "full-stack"];
const providers = ["auth0", "microsoft", "google", "apple"];
const origin = ["--origin", "https://app.example"];
let root = "";

beforeAll(async () => {
  root = await createWorkspaceRoot("askr-generated-");
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function cli(run: typeof runAddCli, args: string[]): Promise<void> {
  const errors: string[] = [];
  const code = await run(args, { log: () => {}, error: (message) => errors.push(String(message)) });
  expect({ code, errors }).toEqual({ code: 0, errors: [] });
}

async function create(template: string, name: string, extra: string[] = []): Promise<string> {
  const project = path.join(root, name);
  await cli(runCreateCli, [template, "app", "--dir", project, "--no-install", ...extra]);
  return project;
}

async function files(project: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await fs.readdir(project, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    found[path.relative(project, file)] = await fs.readFile(file, "utf8");
  }
  return found;
}

describe.each(templates)("%s with provider auth", { timeout: 180_000 }, (template) => {
  test.each(providers)("passes its checks with %s, created or added", async (provider) => {
    const created = await create(template, `${template}-${provider}-created`, [
      "--auth",
      provider,
      ...origin,
    ]);
    const added = await create(template, `${template}-${provider}-added`);
    await cli(runAddCli, ["auth", provider, ...origin, "--cwd", added]);
    // Identical projects, so checking one covers both.
    expect(await files(added)).toEqual(await files(created));
    await checkProject(added);
  });

  test("passes its checks with every provider together", async () => {
    const project = await create(template, `${template}-all`);
    for (const provider of providers)
      await cli(runAddCli, ["auth", provider, ...origin, "--cwd", project]);
    await checkProject(project);
  });
});

test("spa passes its checks with every kind of added page", { timeout: 180_000 }, async () => {
  const project = await create("spa", "spa-pages");
  for (const args of [
    ["plain"],
    ["ops/audit-log", "--branch", "public"],
    ["2024"],
    // Route parameters and titles reach the page as text, not as expressions.
    ["user", "--route", "/users/{id}", "--title", "Users {beta} <b> & }"],
    // Names that would otherwise repeat an import in the route file.
    ["ops-log"],
    ["ops/log"],
    ["admin/home"],
  ])
    await cli(runAddCli, ["page", ...args, "--cwd", project]);
  await checkProject(project);
});
