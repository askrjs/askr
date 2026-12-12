import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import { expect, test, vi } from "vite-plus/test";
import { runAddCli } from "../src/bin/add";
import { runCli } from "../src/bin/cli";
import { runCreateCli } from "../src/bin/create";
import { listSkillReviewPrompts } from "../src/bin/skill-review";
import { runSkillsCli } from "../src/bin/skills";
import { runSsgCli } from "../src/bin/ssg";
import { writeFileChanges } from "../src/file-changes";

const execFileAsync = promisify(execFile);

function createIo(): {
  io: {
    log: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  logs: string[];
  errors: string[];
} {
  const logs: string[] = [];
  const errors: string[] = [];

  return {
    io: {
      log: (...args: unknown[]) => logs.push(args.join(" ")),
      error: (...args: unknown[]) => errors.push(args.join(" ")),
    },
    logs,
    errors,
  };
}

function createConcurrentWriter(parties: number): typeof writeFileChanges {
  let arrivals = 0;
  let release: (() => void) | undefined;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });

  return async (changes, options) => {
    arrivals += 1;
    if (arrivals === parties) release?.();
    await ready;
    await writeFileChanges(changes, options);
  };
}

function getMarkdownSection(markdown: string, heading: string): string {
  const escapedHeading = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = markdown.match(
    new RegExp(`^### ${escapedHeading}\\r?\\n([\\s\\S]*?)(?=^### |^## |\\Z)`, "m"),
  );

  if (!match) {
    throw new Error(`Missing markdown section: ${heading}`);
  }

  return match[1];
}

function getMarkdownLevel2Section(markdown: string, heading: string): string {
  const escapedHeading = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = markdown.match(
    new RegExp(`^## ${escapedHeading}\\r?\\n([\\s\\S]*?)(?=^## |\\Z)`, "m"),
  );

  if (!match) {
    throw new Error(`Missing markdown level-2 section: ${heading}`);
  }

  return match[1];
}

function getBacktickedBulletItems(markdown: string): string[] {
  return [...markdown.matchAll(/^- `([^`]+)`$/gm)].map((match) => match[1]);
}

function getAllBacktickedItems(markdown: string): string[] {
  return [...markdown.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
}

function getBacktickedNumberedItems(markdown: string): string[] {
  return [...markdown.matchAll(/^\d+\. `([^`]+)`$/gm)].map((match) => match[1]);
}

function getBacktickedItemsFromBulletLines(markdown: string): string[] {
  const bulletLines = [...markdown.matchAll(/^- .*$/gm)].map((match) => match[0]);
  return bulletLines.flatMap((line) => getAllBacktickedItems(line));
}

function normalizePromptText(markdown: string): string {
  return markdown
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(target);
      return entry.isFile() && /\.(?:md|ts|tsx)$/.test(entry.name) ? [target] : [];
    }),
  );
  return nested.flat();
}

function getSkillReviewDocEntries(
  markdown: string,
): Array<{ id: string; title: string; prompt: string }> {
  return [
    ...markdown.matchAll(
      /^(##|###) (.+)\r?\n\r?\nPrompt ID: `([^`]+)`\r?\n\r?\n```text\r?\n([\s\S]*?)\r?\n```/gm,
    ),
  ].map(([, , title, id, prompt]) => ({
    id,
    title,
    prompt: normalizePromptText(prompt),
  }));
}

test("should ensure runCli prints top-level help", async () => {
  const { io, logs, errors } = createIo();
  const code = await runCli(["--help"], io);

  expect(code).toBe(0);
  expect(errors).toHaveLength(0);
  expect(logs.join("\n")).toMatch(/askr - Unified CLI/);
  expect(logs.join("\n")).toMatch(/askr <command> \[args\]/);
  expect(logs.join("\n")).toMatch(/Commands:/);
  expect(logs.join("\n")).toMatch(/add/);
  expect(logs.join("\n")).toMatch(/skills/);
  expect(logs.join("\n")).toMatch(/openapi/);
  expect(logs.join("\n")).not.toMatch(/^  (?:analyze|check|doctor|repair) /m);
});

test.each(["analyze", "check", "doctor", "repair"])(
  "should reject the retired %s command",
  async (command) => {
    const { io, errors } = createIo();
    expect(await runCli([command], io)).toBe(1);
    expect(errors).toContain(`Unknown command: ${command}`);
  },
);

test("should ensure package surface ships project templates for installed create commands", async () => {
  const manifest = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as { files: string[] };

  expect(manifest.files).toEqual(["dist", "CHANGELOG.md", "docs/0.5.0-api.md"]);

  for (const template of ["full-stack", "spa", "ssr", "ssg", "startkit"]) {
    const templateRoot = new URL(`../templates/${template}/`, import.meta.url);
    const npmIgnore = await fs.readFile(new URL(".npmignore", templateRoot), "utf8");

    expect(npmIgnore.split(/\r?\n/)).not.toContain("*");
    await expect(fs.access(new URL("gitignore.template", templateRoot))).resolves.toBeUndefined();
  }
});

test("should ensure runCli prints version for short and long flags", async () => {
  const packageJson = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as {
    version: string;
  };

  const longFlag = createIo();
  const shortFlag = createIo();

  expect(await runCli(["--version"], longFlag.io)).toBe(0);
  expect(longFlag.errors).toHaveLength(0);
  expect(longFlag.logs).toEqual([packageJson.version]);

  expect(await runCli(["-v"], shortFlag.io)).toBe(0);
  expect(shortFlag.errors).toHaveLength(0);
  expect(shortFlag.logs).toEqual([packageJson.version]);
});

test("should ensure package exports only the canonical askr command", async () => {
  const packageJson = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as {
    bin: Record<string, string>;
  };

  expect(packageJson.bin).toEqual({ askr: "./dist/cli.js" });
});

test("should ship the TypeScript 6 compiler API given the TypeScript 7 compiler when packaging the CLI", async () => {
  const packageJson = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  expect(packageJson.dependencies?.typescript).toBe("npm:@typescript/typescript6@^6.0.2");
  const workspace = JSON.parse(
    await fs.readFile(new URL("../../../package.json", import.meta.url), "utf8"),
  );
  expect(workspace.devDependencies["@typescript/native"]).toBe("npm:typescript@^7.0.2");
  expect(packageJson.devDependencies?.typescript).toBeUndefined();
});

test("should ensure public docs and templates use the clean-break scope vocabulary", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = [
    ...(await sourceFiles(path.join(root, "docs"))),
    ...(await sourceFiles(path.join(root, "templates"))),
  ];
  const obsolete = [
    "defineContext",
    "readContext",
    "ThemeProvider",
    "useTheme",
    "ToastProvider",
    "SidebarProvider",
  ];
  const violations = (
    await Promise.all(
      files.map(async (file) => {
        const source = await fs.readFile(file, "utf8");
        return obsolete
          .filter((name) => source.includes(name))
          .map((name) => `${path.relative(root, file)}: ${name}`);
      }),
    )
  ).flat();
  expect(violations).toEqual([]);
});

test("should ensure runCreateCli defaults to startkit when template is omitted", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const { io, errors } = createIo();
    const code = await runCreateCli(["sample-app", "--no-install"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const appRoot = path.join(tempRoot, "sample-app");
    const explicitIo = createIo();
    expect(await runCreateCli(["startkit", "explicit-app", "--no-install"], explicitIo.io)).toBe(0);
    expect(explicitIo.errors).toHaveLength(0);
    expect(await fs.readFile(path.join(appRoot, "src", "routes", "index.ts"), "utf8")).toBe(
      await fs.readFile(path.join(tempRoot, "explicit-app", "src", "routes", "index.ts"), "utf8"),
    );
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}, 15_000);

test("should ensure runCreateCli rejects unsafe names, unknown options, and extra positional arguments", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-create-input-"));
  const previousCwd = process.cwd();
  try {
    process.chdir(tempRoot);
    for (const args of [
      ["../escape", "--no-install"],
      ["Bad Name", "--no-install"],
      ["safe-name", "--wat", "--no-install"],
      ["spa", "safe-name", "extra", "--no-install"],
    ]) {
      expect(await runCreateCli(args, createIo().io)).toBe(1);
    }
    expect(await fs.readdir(tempRoot)).toEqual([]);
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runCreateCli supports an explicit output directory without deriving it from the package name", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-create-dir-"));
  const target = path.join(tempRoot, "nested", "project");
  try {
    expect(
      await runCreateCli(
        ["ssr", "valid-app", "--dir", target, "--no-install", "--no-skills"],
        createIo().io,
      ),
    ).toBe(0);
    expect(JSON.parse(await fs.readFile(path.join(target, "package.json"), "utf8")).name).toBe(
      "valid-app",
    );
    const brief = await fs.readFile(path.join(target, ".askr/builder-brief.md"), "utf8");
    expect(brief).toContain("src/entry-server.tsx");
    expect(brief).toContain("src/routes.tsx");
    expect(brief).not.toContain("server-entry");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runCreateCli preserves a file that occupies the requested target", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-create-file-"));
  const previousCwd = process.cwd();
  try {
    process.chdir(tempRoot);
    await fs.writeFile(path.join(tempRoot, "existing-app"), "keep");
    expect(await runCreateCli(["existing-app", "--no-install", "--no-skills"], createIo().io)).toBe(
      1,
    );
    expect(await fs.readFile(path.join(tempRoot, "existing-app"), "utf8")).toBe("keep");
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runCreateCli scaffolds SPA with the route-first themed app shell", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const { io, errors } = createIo();
    const code = await runCreateCli(["spa", "sample-spa", "--no-install"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const appRoot = path.join(tempRoot, "sample-spa");
    const packageJson = await fs.readFile(path.join(appRoot, "package.json"), "utf8");
    const rootLayoutFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "_layout.tsx"),
      "utf8",
    );
    const routesFile = await fs.readFile(path.join(appRoot, "src", "pages", "_routes.tsx"), "utf8");
    const publicRoutesFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "public", "_routes.tsx"),
      "utf8",
    );
    const authLayoutFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "auth", "_layout.tsx"),
      "utf8",
    );
    const authRoutesFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "auth", "_routes.tsx"),
      "utf8",
    );
    const authLoginFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "auth", "login.tsx"),
      "utf8",
    );
    const appRoutesFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "app", "_routes.tsx"),
      "utf8",
    );
    const appLayoutFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "app", "_layout.tsx"),
      "utf8",
    );
    const mainFile = await fs.readFile(path.join(appRoot, "src", "main.tsx"), "utf8");
    const stylesFile = await fs.readFile(path.join(appRoot, "src", "styles.css"), "utf8");
    const resetStylesFile = await fs.readFile(
      path.join(appRoot, "src", "styles", "reset.css"),
      "utf8",
    );
    const tokensStylesFile = await fs.readFile(
      path.join(appRoot, "src", "styles", "tokens.css"),
      "utf8",
    );
    const themeStylesFile = await fs.readFile(
      path.join(appRoot, "src", "styles", "theme.css"),
      "utf8",
    );
    const layoutStylesFile = await fs.readFile(
      path.join(appRoot, "src", "styles", "layout.css"),
      "utf8",
    );
    const componentsStylesFile = await fs.readFile(
      path.join(appRoot, "src", "styles", "components.css"),
      "utf8",
    );
    const homeFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "public", "home.tsx"),
      "utf8",
    );
    const dashboardFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "app", "admin-home.tsx"),
      "utf8",
    );
    const operationsFile = await fs.readFile(
      path.join(appRoot, "src", "features", "operations", "operations.query.ts"),
      "utf8",
    );
    const adapterFile = await fs.readFile(
      path.join(appRoot, "src", "adapters", "operations-client.ts"),
      "utf8",
    );

    expect(rootLayoutFile).toMatch(/ThemeScope/);
    expect(rootLayoutFile).toMatch(/defaultTheme=["']tabby["']/);
    // The app frame is now Block + Main rather than the removed Shell alias.
    expect(appLayoutFile).toMatch(/<Block[^>]*minHeight="screen"/);
    expect(appLayoutFile).toMatch(/<Main/);
    expect(appLayoutFile).toMatch(/Sidebar/);
    expect(appLayoutFile).toMatch(/ThemeToggle/);
    expect(appLayoutFile).toMatch(/appNavItems/);
    expect(packageJson).toMatch(/"@askrjs\/charts": ">=0\.5\.0 <0\.6\.0"/);
    expect(routesFile).toMatch(/registerPublicRoutes/);
    expect(routesFile).toMatch(/registerAuthRoutes/);
    expect(routesFile).toMatch(/registerAppRoutes/);
    expect(routesFile).toMatch(/fallback\(NotFoundPage\)/);
    expect(routesFile).toMatch(/group\(\{\s*layout:\s*AppLayout/);
    expect(publicRoutesFile).not.toMatch(/admin-login/);
    expect(authLayoutFile).toMatch(/auth-shell/);
    expect(authRoutesFile).toMatch(/route\(["']\/login["']/);
    expect(authLoginFile).toMatch(/Sign in/);
    expect(appRoutesFile).toMatch(/route\(["']\/app\/agents["']/);
    expect(mainFile).toMatch(/@askrjs\/askr\/boot/);
    expect(routesFile).toMatch(/createRouteRegistry/);
    expect(mainFile).toMatch(/registry:\s*pageRegistry/);
    expect(stylesFile).toMatch(/@import ["']\.\/styles\/reset\.css["']/);
    expect(stylesFile).toMatch(/@import ["']\.\/styles\/tokens\.css["']/);
    expect(stylesFile).toMatch(/@import ["']\.\/styles\/theme\.css["']/);
    expect(stylesFile).toMatch(/@import ["']\.\/styles\/layout\.css["']/);
    expect(stylesFile).toMatch(/@import ["']\.\/styles\/components\.css["']/);
    expect(stylesFile).toMatch(/@import ["']@askrjs\/charts\/styles["']/);
    expect(resetStylesFile).toMatch(/@layer reset/);
    expect(tokensStylesFile).toMatch(/@layer tokens/);
    expect(themeStylesFile).toMatch(/@layer theme/);
    expect(layoutStylesFile).toMatch(/@layer layout/);
    expect(componentsStylesFile).toMatch(/@layer components/);
    expect(componentsStylesFile).not.toMatch(/\[data-slot=['"]dialog-overlay['"]\]/);
    expect(componentsStylesFile).not.toMatch(/\[data-slot=['"]dialog-content['"]\]/);
    expect(homeFile).toMatch(/Route-first Askr SPA/);
    expect(homeFile).toMatch(/auth branch/);
    expect(homeFile).toMatch(/@askrjs\/themes\/components/);
    expect(dashboardFile).toMatch(/resource/);
    expect(dashboardFile).toMatch(/createPlot<OperationsChartRow>/);
    expect(dashboardFile).toMatch(/from ["']@askrjs\/charts["']/);
    expect(dashboardFile).not.toMatch(/@askrjs\/charts\/components/);
    expect(operationsFile).toMatch(/loadOperations/);
    expect(adapterFile).toMatch(/export type OperationsChartRow/);
    expect(adapterFile).toMatch(/AbortSignal/);
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runCreateCli scaffolds SSG with shared route registration and current builder hints", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const { io, errors } = createIo();
    const code = await runCreateCli(["ssg", "sample-ssg", "--no-install", "--no-skills"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const appRoot = path.join(tempRoot, "sample-ssg");
    const packageJson = await fs.readFile(path.join(appRoot, "package.json"), "utf8");
    const mainFile = await fs.readFile(path.join(appRoot, "src", "main.tsx"), "utf8");
    const routesFile = await fs.readFile(path.join(appRoot, "src", "routes.tsx"), "utf8");
    const shellFile = await fs.readFile(
      path.join(appRoot, "src", "components", "site-shell.tsx"),
      "utf8",
    );
    const ssgConfigFile = await fs.readFile(path.join(appRoot, "ssg.config.ts"), "utf8");
    const readmeFile = await fs.readFile(path.join(appRoot, "README.md"), "utf8");
    const brief = await fs.readFile(path.join(appRoot, ".askr", "builder-brief.md"), "utf8");

    expect(packageJson).toMatch(/"name": "sample-ssg"/);
    expect(packageJson).toMatch(
      /"generate": "askr ssg --config \.\/ssg\.config\.ts --output \.\/dist"/,
    );
    expect(packageJson).toMatch(/"@askrjs\/cli": "\^0\.5\.1"/);
    expect(packageJson).toMatch(/"test": "vp test run -c \.\/vitest\.config\.ts"/);
    expect(packageJson).toMatch(/"fmt": "vp fmt \."/);
    expect(mainFile).toMatch(/registry:\s*pageRegistry/);
    expect(routesFile).toMatch(/export const pageRegistry = createRouteRegistry/);
    expect(routesFile).toMatch(/route\(["']\/["'], Home\);/);
    expect(routesFile).toMatch(/route\(["']\/preview["'], Preview\);/);
    expect(shellFile).toMatch(/@askrjs\/themes\/components/);
    expect(shellFile).toMatch(/export function SiteHeader/);
    expect(ssgConfigFile).toMatch(/registry:\s*pageRegistry/);
    expect(ssgConfigFile).toMatch(/export const staticConfig/);
    expect(ssgConfigFile).toMatch(/\.askr\/client\/assets/);
    expect(readmeFile).toMatch(/Register routes in `src\/routes\.tsx`\./);
    expect(readmeFile).toMatch(/`ssg\.config\.ts` passes the same immutable route registry/);
    expect(brief).toMatch(/## Inspect First In This Scaffold/);
    expect(brief).toMatch(/- src\/routes\.tsx/);
    expect(brief).toMatch(/- src\/components\/site-shell\.tsx/);
    expect(brief).toMatch(/- ssg\.config\.ts/);
    expect(brief).toMatch(/## Golden Examples In This Scaffold/);
    expect(brief).toMatch(/- src\/routes\.tsx/);
    expect(brief).not.toMatch(/src\/pages\/_routes\.tsx/);
    await expect(fs.access(path.join(appRoot, "ssg-build.ts"))).rejects.toThrow();
    await expect(fs.access(path.join(appRoot, "tsconfig.ssg.json"))).rejects.toThrow();
    await expect(fs.access(path.join(appRoot, "node_modules"))).rejects.toThrow();
    await expect(fs.access(path.join(appRoot, "dist"))).rejects.toThrow();
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}, 15000);

test("should ensure runCreateCli derives a prompt-aware builder blueprint and installs skills", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const promptText =
      "Build an agent workflow console with realtime approvals and analytics dashboards";
    const { io, errors } = createIo();
    const code = await runCreateCli(["--prompt", promptText, "--no-install"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const appRoot = path.join(tempRoot, "agent-workflow-console");
    const blueprint = JSON.parse(
      await fs.readFile(path.join(appRoot, ".askr", "blueprint.json"), "utf8"),
    ) as {
      appName: string;
      template: string;
      templateSelection: { mode: string };
      capabilities: string[];
      recommendedSkills: string[];
    };
    const brief = await fs.readFile(path.join(appRoot, ".askr", "builder-brief.md"), "utf8");

    await expect(
      fs.access(path.join(appRoot, "skills", "askr-app-builder", "SKILL.md")),
    ).resolves.toBeUndefined();

    expect(blueprint.appName).toBe("agent-workflow-console");
    expect(blueprint.template).toBe("spa");
    expect(blueprint.templateSelection.mode).toBe("prompt");
    expect(blueprint.capabilities).toContain("agent-workflows");
    expect(blueprint.capabilities).toContain("dashboard-charts");
    expect(blueprint.capabilities).toContain("realtime-streaming");
    expect(blueprint.recommendedSkills).toContain("askr-agent-execution");
    expect(blueprint.recommendedSkills).toContain("askr-agent-workflows");
    expect(blueprint.recommendedSkills).toContain("askr-dashboard-charts");
    expect(blueprint.recommendedSkills).toContain("askr-mental-model");
    expect(blueprint.recommendedSkills).toContain("askr-app-builder");
    expect(blueprint.recommendedSkills).not.toContain("askr-design-system");
    expect(blueprint.recommendedSkills).not.toContain("askr-ui-composition");
    expect(brief).toMatch(/Build an agent workflow console/);
    expect(brief).toMatch(/## Inspect First In This Scaffold/);
    expect(brief).toMatch(/## Skill Execution Order/);
    expect(brief).toMatch(/### Start here/);
    expect(brief).toMatch(
      /askr-agent-execution - Read the repo in the right order and validate narrowly\./,
    );
    expect(brief).toMatch(/### Pull in next when the task needs it/);
    expect(brief).toMatch(
      /askr-agent-workflows - Model runs, approvals, timelines, and audit-friendly states\./,
    );
    expect(brief).toMatch(/## Golden Examples In This Scaffold/);
    expect(brief).toMatch(/src\/pages\/_routes\.tsx/);
    expect(brief).toMatch(/Use For for keyed or dynamic list rendering/);
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure prompt metacharacters and unrelated text cannot escape an existing git parent", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-hostile-prompt-"));
  const previousCwd = process.cwd();
  const promptText = `${"unrelated words ".repeat(200)} ; $(touch escaped) && rm -rf /`;
  try {
    await fs.mkdir(path.join(tempRoot, ".git"));
    await fs.writeFile(path.join(tempRoot, "dirty.txt"), "preserve\n");
    process.chdir(tempRoot);
    const { io, errors } = createIo();
    expect(
      await runCreateCli(
        ["startkit", "safe-app", "--prompt", promptText, "--no-install", "--no-skills"],
        io,
      ),
    ).toBe(0);
    expect(errors).toHaveLength(0);
    expect(await fs.readFile(path.join(tempRoot, "dirty.txt"), "utf8")).toBe("preserve\n");
    await expect(fs.access(path.join(tempRoot, "escaped"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const blueprint = JSON.parse(
      await fs.readFile(path.join(tempRoot, "safe-app", ".askr/blueprint.json"), "utf8"),
    ) as { sourcePrompt: string; template: string; templateSelection: { mode: string } };
    expect(blueprint.sourcePrompt).toBe(promptText.trim().replace(/\s+/g, " "));
    expect(blueprint).toMatchObject({
      template: "startkit",
      templateSelection: { mode: "explicit" },
    });
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runCreateCli scaffolds a function-first full-stack project", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const { io, errors } = createIo();
    const code = await runCreateCli(
      ["full-stack", "sample-full-stack", "--no-install", "--no-skills"],
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const appRoot = path.join(tempRoot, "sample-full-stack");
    const packageJson = await fs.readFile(path.join(appRoot, "package.json"), "utf8");
    const packageManifest = JSON.parse(packageJson) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const indexHtml = await fs.readFile(path.join(appRoot, "index.html"), "utf8");
    const gitignore = await fs.readFile(path.join(appRoot, ".gitignore"), "utf8");
    const actionsFile = await fs.readFile(
      path.join(appRoot, "src", "server", "action-registry.ts"),
      "utf8",
    );
    const routesFile = await fs.readFile(path.join(appRoot, "src", "routes.tsx"), "utf8");
    const homeFile = await fs.readFile(path.join(appRoot, "src", "pages", "home.tsx"), "utf8");
    const serverFile = await fs.readFile(path.join(appRoot, "src", "server", "app.ts"), "utf8");
    const brief = await fs.readFile(path.join(appRoot, ".askr", "builder-brief.md"), "utf8");

    expect(packageJson).toMatch(/"@askrjs\/schema"/);
    expect(packageJson).toMatch(/"@askrjs\/i18n"/);
    expect(packageJson).toMatch(/"@askrjs\/otel"/);
    expect(packageManifest.dependencies["@askrjs/askr"]).toBe("^0.5.1");
    expect(packageManifest.dependencies["@askrjs/themes"]).toBe("^0.5.1");
    expect(packageManifest.dependencies["@askrjs/ui"]).toBe(">=0.5.0 <0.6.0");
    expect(packageManifest.devDependencies["@askrjs/vite"]).toBe(">=0.5.0 <0.6.0");
    expect(indexHtml.match(/<!--askr-app-->/g)).toHaveLength(1);
    expect(indexHtml.match(/<!--askr-head-->/g)).toHaveLength(1);
    expect(gitignore).toContain("node_modules");
    expect(actionsFile).toMatch(/handleAction\(createMessageAction, createMessage\)/);
    expect(actionsFile).toMatch(/export function createActionHandlers/);
    expect(routesFile).toMatch(/actionsFor\(["']\/["']\)/);
    expect(homeFile).toMatch(/ActionForm\(\{/);
    expect(homeFile).toMatch(/htmlFor="message"/);
    expect(homeFile).toMatch(/<input id="message" name="value" required \/>/);
    expect(serverFile).toMatch(/createAskrApp/);
    expect(serverFile).not.toMatch(/createServerApp|createAskrPageHandler/);
    expect(serverFile).toMatch(/schema: MessageInput/);
    expect(serverFile).toMatch(/mediaTypes: \[["']application\/json["']\]/);
    expect(serverFile).toMatch(/csrf/);
    expect(serverFile).toMatch(/rateLimit/);
    expect(serverFile).toMatch(/Production requires a strong CSRF_SECRET/);
    expect(serverFile).not.toMatch(/CSRF_SECRET \?\? "development-only-secret"/);
    expect(serverFile).toMatch(/if \(development\)/);
    expect(brief).toMatch(/src\/server\/action-registry\.ts/);
    expect(brief).toMatch(/src\/schemas\.ts/);
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure templates require the 0.5 platform floor", async () => {
  for (const template of ["full-stack", "spa", "ssr", "ssg", "startkit"]) {
    const manifest = JSON.parse(
      await fs.readFile(new URL(`../templates/${template}/package.json`, import.meta.url), "utf8"),
    ) as { dependencies: Record<string, string> };

    expect(manifest.dependencies["@askrjs/askr"], template).toBe("^0.5.1");
    if (manifest.dependencies["@askrjs/themes"]) {
      expect(manifest.dependencies["@askrjs/themes"], template).toBe("^0.5.1");
    }
    if (manifest.dependencies["@askrjs/ui"]) {
      expect(manifest.dependencies["@askrjs/ui"], template).toBe(">=0.5.0 <0.6.0");
    }
    if (manifest.dependencies["@askrjs/auth"]) {
      expect(manifest.dependencies["@askrjs/auth"], template).toBe("^0.5.1");
    }
  }
});

test("should ensure runCreateCli can skip bundled skills installation", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const { io, errors } = createIo();
    const code = await runCreateCli(["sample-app", "--no-install", "--no-skills"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const appRoot = path.join(tempRoot, "sample-app");
    const blueprint = JSON.parse(
      await fs.readFile(path.join(appRoot, ".askr", "blueprint.json"), "utf8"),
    ) as {
      recommendedSkills: string[];
      appName: string;
      template: string;
    };

    await expect(fs.access(path.join(appRoot, "skills"))).rejects.toThrow();
    expect(blueprint.recommendedSkills).toContain("askr-agent-execution");
    expect(blueprint.appName).toBe("sample-app");
    expect(blueprint.template).toBe("startkit");
    expect(blueprint.recommendedSkills).not.toContain("askr-app-builder");
    expect(blueprint.recommendedSkills).toContain("askr-mental-model");
    expect(blueprint.recommendedSkills).toContain("askr-theming");
    expect(blueprint.recommendedSkills).not.toContain("askr-design-system");
    expect(blueprint.recommendedSkills).not.toContain("askr-ui-composition");
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runAddCli scaffolds a page and registers the app route", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const createCode = await runCreateCli(["spa", "sample-spa", "--no-install"], createIo().io);
    expect(createCode).toBe(0);

    const appRoot = path.join(tempRoot, "sample-spa");
    const { io, errors } = createIo();
    const code = await runAddCli(["page", "audit-log", "--cwd", appRoot], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const pageFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "app", "audit-log.tsx"),
      "utf8",
    );
    const routesFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "app", "_routes.tsx"),
      "utf8",
    );

    expect(pageFile).toMatch(/export default function AuditLogPage/);
    expect(pageFile).toMatch(/<h1>Audit Log<\/h1>/);
    expect(pageFile).toMatch(/resource\(\), derive\(\), and For/);
    expect(routesFile).toMatch(/import AuditLogPage from '\.\/audit-log';/);
    expect(routesFile).toMatch(/route\("\/app\/audit-log", AuditLogPage\);/);
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure numeric page names generate valid component identifiers", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-numeric-page-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    expect(
      await runCreateCli(["spa", "sample-spa", "--no-install", "--no-skills"], createIo().io),
    ).toBe(0);
    const appRoot = path.join(tempRoot, "sample-spa");
    expect(await runAddCli(["page", "404", "--cwd", appRoot], createIo().io)).toBe(0);

    const page = await fs.readFile(path.join(appRoot, "src/pages/app/404.tsx"), "utf8");
    const result = ts.transpileModule(page, {
      fileName: "404.tsx",
      reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext },
    });
    expect(
      result.diagnostics?.filter(
        (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
      ),
    ).toEqual([]);
    expect(page).toContain("export default function Page404Page()");
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure add page treats route and title input as source text", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-page-input-"));
  const previousCwd = process.cwd();
  const routePath = "/app/audit'); throw new Error('injected');//";
  const title = "</h1><script>alert('x')</script> &";

  try {
    process.chdir(tempRoot);
    expect(
      await runCreateCli(["spa", "sample-spa", "--no-install", "--no-skills"], createIo().io),
    ).toBe(0);
    const appRoot = path.join(tempRoot, "sample-spa");
    expect(
      await runAddCli(
        ["page", "audit", "--cwd", appRoot, "--title", title, "--route", routePath],
        createIo().io,
      ),
    ).toBe(0);

    const page = await fs.readFile(path.join(appRoot, "src/pages/app/audit.tsx"), "utf8");
    const routes = await fs.readFile(path.join(appRoot, "src/pages/app/_routes.tsx"), "utf8");
    const sourceFile = ts.createSourceFile(
      "_routes.tsx",
      routes,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "route"
      )
        calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    const registration = calls.find(
      (call) => call.arguments[0]?.getText(sourceFile) === JSON.stringify(routePath),
    );

    expect(registration?.arguments).toHaveLength(2);
    expect(registration?.arguments[0]).toMatchObject({ text: routePath });
    expect(page).toContain("&lt;/h1&gt;&lt;script&gt;alert('x')&lt;/script&gt; &amp;");
    const transpiled = ts.transpileModule(routes, {
      fileName: "_routes.tsx",
      reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX },
    });
    expect(
      (transpiled.diagnostics ?? []).filter(
        (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
      ),
    ).toEqual([]);
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should refuse to add a page through a symlinked route directory", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-page-symlink-"));
  const previousCwd = process.cwd();
  const outside = path.join(tempRoot, "outside");

  try {
    process.chdir(tempRoot);
    expect(
      await runCreateCli(["spa", "sample-spa", "--no-install", "--no-skills"], createIo().io),
    ).toBe(0);
    const appRoot = path.join(tempRoot, "sample-spa");
    const routeDirectory = path.join(appRoot, "src/pages/app");
    const originalRoutes = await fs.readFile(path.join(routeDirectory, "_routes.tsx"), "utf8");
    await fs.rename(routeDirectory, outside);
    await fs.symlink(outside, routeDirectory, process.platform === "win32" ? "junction" : "dir");

    const result = createIo();
    expect(await runAddCli(["page", "outside-write", "--cwd", appRoot], result.io)).toBe(1);
    expect(result.errors.join("\n")).toMatch(/symbolic link|symlink/i);
    expect(await fs.readFile(path.join(outside, "_routes.tsx"), "utf8")).toBe(originalRoutes);
    await expect(fs.access(path.join(outside, "outside-write.tsx"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure concurrent add page commands cannot silently lose a registration", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-concurrent-page-"));
  const previousCwd = process.cwd();
  try {
    process.chdir(tempRoot);
    expect(
      await runCreateCli(["spa", "sample-spa", "--no-install", "--no-skills"], createIo().io),
    ).toBe(0);
    const appRoot = path.join(tempRoot, "sample-spa");
    const alpha = createIo();
    const beta = createIo();
    const writer = createConcurrentWriter(2);

    const results = await Promise.all([
      runAddCli(["page", "alpha", "--cwd", appRoot], alpha.io, writer),
      runAddCli(["page", "beta", "--cwd", appRoot], beta.io, writer),
    ]);

    expect([...results].sort()).toEqual([0, 1]);
    const failed =
      results[0] === 1
        ? { name: "alpha", errors: alpha.errors }
        : { name: "beta", errors: beta.errors };
    const succeeded = results[0] === 0 ? "alpha" : "beta";
    expect(failed.errors.join("\n")).toContain("File changed before writing");

    const routes = await fs.readFile(path.join(appRoot, "src/pages/app/_routes.tsx"), "utf8");
    expect(routes).toContain(`route("/app/${succeeded}",`);
    expect(routes).not.toContain(`route("/app/${failed.name}",`);
    await expect(
      fs.access(path.join(appRoot, `src/pages/app/${succeeded}.tsx`)),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(appRoot, `src/pages/app/${failed.name}.tsx`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runAddCli transactionally scaffolds both database dialects", async () => {
  for (const dialect of ["sqlite", "postgres"] as const) {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), `askr-cli-database-${dialect}-`));
    try {
      await fs.writeFile(
        path.join(tempRoot, "package.json"),
        `${JSON.stringify({ name: "database-app", type: "module" }, null, 2)}\n`,
      );
      const { io, errors } = createIo();
      expect(await runAddCli(["database", dialect, "--cwd", tempRoot], io)).toBe(0);
      expect(errors).toHaveLength(0);
      const definition = await fs.readFile(
        path.join(tempRoot, "src", "database", "index.ts"),
        "utf8",
      );
      const manifest = JSON.parse(
        await fs.readFile(path.join(tempRoot, "package.json"), "utf8"),
      ) as {
        dependencies: Record<string, string>;
      };
      expect(definition).toContain(`from '@askrjs/orm/${dialect}'`);
      expect(definition).toContain(`driver: ${dialect}()`);
      expect(manifest.dependencies["@askrjs/orm"]).toBe(">=0.5.0 <0.6.0");
      expect(manifest.dependencies.pg).toBe(dialect === "postgres" ? "^8.16.0" : undefined);
      await expect(
        fs.access(path.join(tempRoot, "src", "database", "migrations", ".gitkeep")),
      ).resolves.toBeUndefined();
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }
});

test("should add database environment variables when matching text is only a comment", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-database-env-comment-"));
  try {
    await fs.writeFile(path.join(tempRoot, "package.json"), '{"name":"database-app"}\n');
    await fs.writeFile(path.join(tempRoot, ".env.example"), "# DATABASE_PATH=old-location\n");
    expect(await runAddCli(["database", "sqlite", "--cwd", tempRoot], createIo().io)).toBe(0);
    expect(await fs.readFile(path.join(tempRoot, ".env.example"), "utf8")).toBe(
      "# DATABASE_PATH=old-location\nDATABASE_PATH=./data/app.sqlite\n",
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure concurrent database generators report one complete winner", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-database-race-"));
  try {
    await fs.writeFile(path.join(tempRoot, "package.json"), '{"name":"database-app"}\n');
    const first = createIo();
    const second = createIo();
    const writer = createConcurrentWriter(2);
    const results = await Promise.all([
      runAddCli(["database", "sqlite", "--cwd", tempRoot], first.io, writer),
      runAddCli(["database", "postgres", "--cwd", tempRoot], second.io, writer),
    ]);
    expect(results.sort()).toEqual([0, 1]);
    const definition = await fs.readFile(path.join(tempRoot, "src/database/index.ts"), "utf8");
    expect(definition.includes("sqlite()") || definition.includes("postgres()")).toBe(true);
    expect(
      JSON.parse(await fs.readFile(path.join(tempRoot, "package.json"), "utf8")).dependencies,
    ).toHaveProperty("@askrjs/orm", ">=0.5.0 <0.6.0");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure add database rejects a package manifest changed after planning", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-database-conflict-"));
  const manifestFile = path.join(tempRoot, "package.json");
  const externalManifest = `${JSON.stringify({ name: "database-app", dependencies: { external: "1.0.0" } }, null, 2)}\n`;
  try {
    await fs.writeFile(
      manifestFile,
      `${JSON.stringify({ name: "database-app", type: "module" }, null, 2)}\n`,
    );
    const { io, errors } = createIo();
    const code = await runAddCli(
      ["database", "sqlite", "--cwd", tempRoot],
      io,
      async (changes, options) => {
        await fs.writeFile(manifestFile, externalManifest);
        await writeFileChanges(changes, options);
      },
    );

    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("File changed before writing");
    expect(await fs.readFile(manifestFile, "utf8")).toBe(externalManifest);
    await expect(fs.access(path.join(tempRoot, "src/database/index.ts"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runAddCli rolls back page registration given a replacement failure", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-rollback-"));
  const previousCwd = process.cwd();
  try {
    process.chdir(tempRoot);
    expect(
      await runCreateCli(["spa", "sample-spa", "--no-install", "--no-skills"], createIo().io),
    ).toBe(0);
    const appRoot = path.join(tempRoot, "sample-spa");
    const routes = path.join(appRoot, "src/pages/app/_routes.tsx");
    const original = await fs.readFile(routes, "utf8");
    let replacements = 0;
    const code = await runAddCli(
      ["page", "atomic-page", "--cwd", appRoot],
      createIo().io,
      (changes) =>
        writeFileChanges(changes, {
          async replace(temporary, target) {
            replacements += 1;
            if (replacements === 2) throw new Error("injected replacement failure");
            await fs.rename(temporary, target);
          },
        }),
    );
    expect(code).toBe(1);
    expect(await fs.readFile(routes, "utf8")).toBe(original);
    await expect(
      fs.access(path.join(appRoot, "src/pages/app/atomic-page.tsx")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runCli routes add page through the top-level command", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const createCode = await runCreateCli(["spa", "sample-spa", "--no-install"], createIo().io);
    expect(createCode).toBe(0);

    const appRoot = path.join(tempRoot, "sample-spa");
    const { io, errors } = createIo();
    const code = await runCli(
      [
        "add",
        "page",
        "ops/review-queue",
        "--branch",
        "public",
        "--cwd",
        appRoot,
        "--title",
        "Review Queue",
      ],
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const pageFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "public", "ops", "review-queue.tsx"),
      "utf8",
    );
    const routesFile = await fs.readFile(
      path.join(appRoot, "src", "pages", "public", "_routes.tsx"),
      "utf8",
    );

    expect(pageFile).toMatch(/export default function OpsReviewQueuePage/);
    expect(pageFile).toMatch(/<h1>Review Queue<\/h1>/);
    expect(routesFile).toMatch(/import OpsReviewQueuePage from '\.\/ops\/review-queue';/);
    expect(routesFile).toMatch(/route\("\/ops\/review-queue", OpsReviewQueuePage\);/);
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runAddCli generates a browser-safe action and server registration", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    const createCode = await runCreateCli(
      ["full-stack", "sample-full-stack", "--no-install", "--no-skills"],
      createIo().io,
    );
    expect(createCode).toBe(0);

    const appRoot = path.join(tempRoot, "sample-full-stack");
    const { io, errors } = createIo();
    const code = await runAddCli(
      ["action", "archive-project", "--route", "/", "--cwd", appRoot],
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const descriptorFile = await fs.readFile(
      path.join(appRoot, "src", "actions", "archive-project.ts"),
      "utf8",
    );
    const handlerFile = await fs.readFile(
      path.join(appRoot, "src", "server", "actions", "archive-project.ts"),
      "utf8",
    );
    const registryFile = await fs.readFile(
      path.join(appRoot, "src", "server", "action-registry.ts"),
      "utf8",
    );
    const authorizationFile = await fs.readFile(
      path.join(appRoot, "src", "action-authorizations.ts"),
      "utf8",
    );
    const testFile = await fs.readFile(
      path.join(appRoot, "tests", "actions", "archive-project.test.ts"),
      "utf8",
    );

    expect(descriptorFile).toMatch(/defineAction/);
    expect(descriptorFile).not.toMatch(/@askrjs\/server/);
    expect(handlerFile).toMatch(/export async function archiveProject/);
    expect(registryFile).toMatch(/handleAction\(archiveProjectAction, archiveProject\)/);
    expect(authorizationFile).toMatch(/"\/": \[[^\]]*archiveProjectAction[^\]]*\]/);
    expect(testFile).toMatch(/archiveProjectAction/);

    const forceCode = await runAddCli(
      ["action", "archive-project", "--route", "/", "--cwd", appRoot, "--force"],
      io,
    );
    expect(forceCode).toBe(0);
    expect(
      await fs.readFile(path.join(appRoot, "src", "server", "action-registry.ts"), "utf8"),
    ).toBe(registryFile);
    expect(await fs.readFile(path.join(appRoot, "src", "action-authorizations.ts"), "utf8")).toBe(
      authorizationFile,
    );
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure reserved action names generate valid server identifiers", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-action-keyword-"));
  const previousCwd = process.cwd();

  try {
    process.chdir(tempRoot);
    expect(
      await runCreateCli(
        ["full-stack", "sample-full-stack", "--no-install", "--no-skills"],
        createIo().io,
      ),
    ).toBe(0);
    const appRoot = path.join(tempRoot, "sample-full-stack");
    expect(
      await runAddCli(["action", "class", "--route", "/", "--cwd", appRoot], createIo().io),
    ).toBe(0);

    const handler = await fs.readFile(path.join(appRoot, "src/server/actions/class.ts"), "utf8");
    const result = ts.transpileModule(handler, {
      fileName: "class.ts",
      reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.ESNext },
    });
    expect(
      result.diagnostics?.filter(
        (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
      ),
    ).toEqual([]);
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure concurrent add action commands cannot silently lose a registration", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-concurrent-action-"));
  const previousCwd = process.cwd();
  try {
    process.chdir(tempRoot);
    expect(
      await runCreateCli(
        ["full-stack", "sample-full-stack", "--no-install", "--no-skills"],
        createIo().io,
      ),
    ).toBe(0);
    const appRoot = path.join(tempRoot, "sample-full-stack");
    const archive = createIo();
    const publish = createIo();
    const writer = createConcurrentWriter(2);

    const results = await Promise.all([
      runAddCli(
        ["action", "archive-project", "--route", "/", "--cwd", appRoot],
        archive.io,
        writer,
      ),
      runAddCli(
        ["action", "publish-project", "--route", "/", "--cwd", appRoot],
        publish.io,
        writer,
      ),
    ]);

    expect([...results].sort()).toEqual([0, 1]);
    const failed =
      results[0] === 1
        ? { slug: "archive-project", identifier: "archiveProject", errors: archive.errors }
        : { slug: "publish-project", identifier: "publishProject", errors: publish.errors };
    const succeeded =
      results[0] === 0
        ? { slug: "archive-project", identifier: "archiveProject" }
        : { slug: "publish-project", identifier: "publishProject" };
    expect(failed.errors.join("\n")).toContain("File changed before writing");

    const registry = await fs.readFile(path.join(appRoot, "src/server/action-registry.ts"), "utf8");
    const authorizations = await fs.readFile(
      path.join(appRoot, "src/action-authorizations.ts"),
      "utf8",
    );
    expect(registry).toContain(`${succeeded.identifier}Action`);
    expect(registry).not.toContain(`${failed.identifier}Action`);
    expect(authorizations).toContain(`${succeeded.identifier}Action`);
    expect(authorizations).not.toContain(`${failed.identifier}Action`);
    await expect(
      fs.access(path.join(appRoot, `src/actions/${succeeded.slug}.ts`)),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(appRoot, `src/actions/${failed.slug}.ts`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure add action snapshots registries before discovering descriptors", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-add-action-snapshot-"));
  const previousCwd = process.cwd();
  try {
    process.chdir(tempRoot);
    expect(
      await runCreateCli(
        ["full-stack", "sample-full-stack", "--no-install", "--no-skills"],
        createIo().io,
      ),
    ).toBe(0);
    const appRoot = path.join(tempRoot, "sample-full-stack");
    const actionsDir = path.join(appRoot, "src/actions");
    const registryFile = path.join(appRoot, "src/server/action-registry.ts");
    const authorizationFile = path.join(appRoot, "src/action-authorizations.ts");
    const externalRegistry = "// changed registry\n";
    const externalAuthorizations = "// changed authorizations\n";
    const originalReaddir = fs.readdir.bind(fs);
    const readdir = vi.spyOn(fs, "readdir").mockImplementation((async (
      ...args: Parameters<typeof fs.readdir>
    ) => {
      const entries = await originalReaddir(...args);
      if (path.resolve(String(args[0])) === actionsDir) {
        await Promise.all([
          fs.writeFile(registryFile, externalRegistry),
          fs.writeFile(authorizationFile, externalAuthorizations),
        ]);
      }
      return entries;
    }) as typeof fs.readdir);
    const { io, errors } = createIo();

    try {
      expect(
        await runAddCli(["action", "publish-project", "--route", "/", "--cwd", appRoot], io),
      ).toBe(1);
    } finally {
      readdir.mockRestore();
    }

    expect(errors.join("\n")).toContain("File changed before writing");
    expect(await fs.readFile(registryFile, "utf8")).toBe(externalRegistry);
    expect(await fs.readFile(authorizationFile, "utf8")).toBe(externalAuthorizations);
    await expect(fs.access(path.join(actionsDir, "publish-project.ts"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    process.chdir(previousCwd);
    vi.restoreAllMocks();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli prints help without requiring config", async () => {
  const { io, logs, errors } = createIo();
  const code = await runSsgCli(["--help"], undefined, io);

  expect(code).toBe(0);
  expect(errors).toHaveLength(0);
  expect(logs.join("\n")).toMatch(/askr ssg - Static Site Generation for Askr/);
});

test("should ensure runSsgCli rejects unknown, missing, and invalid option values", async () => {
  for (const args of [["--config"], ["--unknown"], ["--workers", "garbage"], ["--workers", "0"]]) {
    const { io, errors } = createIo();
    expect(await runSsgCli(args, undefined, io)).toBe(1);
    expect(errors.length).toBeGreaterThan(0);
  }
});

test("should ensure runSsgCli preserves live output when sitemap metadata fails", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-ssg-atomic-"));
  const output = path.join(root, "dist");
  await fs.mkdir(output);
  await fs.writeFile(path.join(output, "original.txt"), "original");
  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", "dist", "--incremental"],
      {
        cwd: () => root,
        existsSync: () => true,
        importConfig: async () => ({
          registry: { records: [{ path: "/" }] },
          siteUrl: "https://example.com",
          sitemap: { resolve: () => Promise.reject(new Error("metadata failed")) },
        }),
        createStaticGen: ({ outputDir }) => ({
          async generate() {
            await fs.writeFile(path.join(outputDir, "new.txt"), "new");
            await fs.writeFile(path.join(outputDir, "index.html"), "<main>new</main>");
            return {
              mode: "incremental",
              successful: 1,
              totalRoutes: 1,
              failed: 0,
              rebuilt: 1,
              skipped: 0,
              removed: 0,
              cacheHits: 0,
              routes: [{ path: "/", filePath: "index.html", status: "success" }],
            };
          },
        }),
      },
      createIo().io,
    );
    expect(code).toBe(1);
    expect(await fs.readFile(path.join(output, "original.txt"), "utf8")).toBe("original");
    await expect(fs.access(path.join(output, "new.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli preserves a file that occupies the output path", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-ssg-file-"));
  await fs.writeFile(path.join(root, "dist"), "keep");
  try {
    expect(
      await runSsgCli(
        ["--config", "ssg.config.ts", "--output", "dist"],
        { cwd: () => root, existsSync: () => true },
        createIo().io,
      ),
    ).toBe(1);
    expect(await fs.readFile(path.join(root, "dist"), "utf8")).toBe("keep");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("should ensure concurrent SSG invocations publish only complete output trees", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-ssg-race-"));
  let run = 0;
  const invoke = () =>
    runSsgCli(
      ["--config", "ssg.config.ts", "--output", "dist"],
      {
        cwd: () => root,
        existsSync: () => true,
        importConfig: async () => ({ registry: { records: [{ path: "/" }] }, sitemap: false }),
        createStaticGen: ({ outputDir }) => ({
          generate: async () => {
            const value = String((run += 1));
            await fs.writeFile(path.join(outputDir, "index.html"), value);
            await fs.writeFile(path.join(outputDir, "complete.txt"), value);
            return {
              mode: "full",
              successful: 1,
              totalRoutes: 1,
              failed: 0,
              rebuilt: 1,
              skipped: 0,
              removed: 0,
              cacheHits: 0,
              routes: [{ path: "/", filePath: "index.html", status: "success" }],
            };
          },
        }),
      },
      createIo().io,
    );
  try {
    expect(await Promise.all([invoke(), invoke()])).toEqual([0, 0]);
    const output = path.join(root, "dist");
    expect(await fs.readFile(path.join(output, "index.html"), "utf8")).toBe(
      await fs.readFile(path.join(output, "complete.txt"), "utf8"),
    );
    expect((await fs.readdir(root)).some((name) => name.includes("askr-lock"))).toBe(false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("should ensure concurrent incremental SSG builds do not discard a published route update", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-ssg-incremental-race-"));
  const output = path.join(root, "dist");
  await fs.mkdir(path.join(output, "base"), { recursive: true });
  await fs.writeFile(path.join(output, "base/index.html"), "<main>base</main>");
  let arrivals = 0;
  let release!: () => void;
  const bothReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: () => void;
  const generationReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let instance = 0;

  const invoke = () => {
    const { io, errors } = createIo();
    const command = runSsgCli(
      ["--config", "ssg.config.ts", "--output", output, "--incremental"],
      {
        cwd: () => root,
        existsSync: () => true,
        importConfig: async () => ({
          registry: { records: [{ path: "/" }] },
          sitemap: false,
          outputReport: false,
        }),
        createStaticGen: ({ outputDir }) => {
          const routeName = `change-${++instance}`;
          return {
            async generate() {
              const filePath = path.join(outputDir, routeName, "index.html");
              await fs.mkdir(path.dirname(filePath), { recursive: true });
              await fs.writeFile(filePath, `<main>${routeName}</main>`);
              if (++arrivals === 2) ready();
              await bothReady;
              return {
                mode: "incremental",
                successful: 1,
                totalRoutes: 1,
                failed: 0,
                rebuilt: 1,
                skipped: 0,
                removed: 0,
                cacheHits: 0,
                routes: [
                  { path: `/${routeName}`, filePath: `${routeName}/index.html`, status: "success" },
                ],
              };
            },
          };
        },
      },
      io,
    );
    return { command, errors };
  };

  try {
    const builds = [invoke(), invoke()];
    await generationReady;
    release();
    const outcomes = await Promise.all(
      builds.map(async ({ command, errors }) => ({
        code: await command,
        errors,
      })),
    );

    expect(outcomes.map(({ code }) => code).sort()).toEqual([0, 1]);
    expect(outcomes.flatMap(({ errors }) => errors).join("\n")).toContain(
      "Output directory changed during incremental generation",
    );
    const entries = await fs.readdir(output);
    const publishedChanges = entries.filter((name) => name.startsWith("change-"));
    expect(publishedChanges).toHaveLength(1);
    expect(entries).toContain("base");
    const published = await fs.readFile(
      path.join(output, publishedChanges[0]!, "index.html"),
      "utf8",
    );
    expect(published).toContain(publishedChanges[0]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli requires a canonical site URL unless sitemap generation is disabled", async () => {
  const generate = async () => {
    throw new Error("generation should not start");
  };
  const { io, errors } = createIo();

  const code = await runSsgCli(
    ["--config", "ssg.config.ts", "--output", "dist"],
    {
      cwd: () => "/workspace",
      existsSync: () => true,
      importConfig: async () => ({ registry: { records: [{ path: "/" }] } }),
      createStaticGen: () => ({ generate }),
    },
    io,
  );

  expect(code).toBe(1);
  expect(errors).toContain(
    "Error: Config must provide siteUrl to generate sitemap.xml, or set sitemap: false",
  );
});

test("should ensure runSsgCli loads TypeScript configs without an external loader", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-ssg-"));
  const configPath = path.join(tempRoot, "ssg.config.ts");
  await fs.writeFile(
    configPath,
    'const registry = { records: [{ path: "/" }] }; export const siteUrl = "https://example.com"; export { registry };\n',
    "utf8",
  );
  const createStaticGen = ({ outputDir }: { outputDir: string }) => ({
    generate: async () => {
      await fs.writeFile(path.join(outputDir, "index.html"), "<main>ready</main>");
      return {
        mode: "full",
        successful: 1,
        totalRoutes: 1,
        failed: 0,
        rebuilt: 1,
        skipped: 0,
        removed: 0,
        cacheHits: 0,
        routes: [{ path: "/", filePath: "index.html", status: "success" }],
      };
    },
  });
  const { io, errors } = createIo();

  try {
    const code = await runSsgCli(
      ["--config", configPath, "--output", path.join(tempRoot, "dist")],
      { createStaticGen },
      io,
    );
    expect(errors).toHaveLength(0);
    expect(code).toBe(0);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure askr ssg executes TSX route modules with the project JSX runtime", async () => {
  const tempRoot = await fs.mkdtemp(path.join(process.cwd(), ".tmp-askr-cli-ssg-"));
  const configPath = path.join(tempRoot, "ssg.config.ts");
  const outputDir = path.join(tempRoot, "dist");

  try {
    await fs.writeFile(
      path.join(tempRoot, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          jsx: "react-jsx",
          jsxImportSource: "@askrjs/askr",
          module: "ESNext",
          moduleResolution: "Bundler",
        },
      }),
      "utf8",
    );
    await fs.writeFile(
      path.join(tempRoot, "page.tsx"),
      "export function Page() { return <main>Ready</main>; }\n",
      "utf8",
    );
    await fs.writeFile(
      configPath,
      'import { createRouteRegistry, route } from "@askrjs/askr/router"; import { Page } from "./page.tsx"; ' +
        'export const siteUrl = "https://example.com"; ' +
        'export const registry = createRouteRegistry(() => { route("/", Page); });\n',
      "utf8",
    );

    await execFileAsync(
      process.execPath,
      [
        "--import",
        "tsx",
        path.join(process.cwd(), "src", "bin", "ssg.ts"),
        "--config",
        configPath,
        "--output",
        outputDir,
      ],
      { cwd: tempRoot },
    );

    await expect(fs.readFile(path.join(outputDir, "index.html"), "utf8")).resolves.toContain(
      "<main>Ready</main>",
    );
    await expect(fs.readFile(path.join(outputDir, "sitemap.xml"), "utf8")).resolves.toContain(
      "<loc>https://example.com/</loc>",
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli forwards complete registry-based static config", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-ssg-options-"));
  const registry = { records: [] };
  const document = () => "<!doctype html>";
  const assets = [{ from: ".askr/client/assets", to: "assets" }];
  const generate = async () => ({
    mode: "full",
    successful: 1,
    totalRoutes: 1,
    failed: 0,
    rebuilt: 1,
    skipped: 0,
    removed: 0,
    cacheHits: 0,
    routes: [{ path: "/", filePath: "index.html", status: "success" }],
  });
  let received: Record<string, unknown> | undefined;
  const { io, errors } = createIo();

  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", "dist"],
      {
        cwd: () => tempRoot,
        existsSync: () => true,
        importConfig: async () => ({
          staticConfig: { registry, document, assets, seed: 42, concurrency: 2, sitemap: false },
        }),
        createStaticGen: (options) => {
          received = options;
          return {
            generate: async () => {
              await fs.writeFile(path.join(options.outputDir, "index.html"), "<main>ready</main>");
              return generate();
            },
          };
        },
      },
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);
    expect(received).toMatchObject({
      registry,
      document,
      assets,
      seed: 42,
      concurrency: 2,
      parallelism: 1,
    });
    expect(path.dirname(String(received?.outputDir))).toBe(tempRoot);
    expect(path.basename(String(received?.outputDir))).toMatch(/^\.dist\.askr-ssg-/);
    expect(received).not.toHaveProperty("routes");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli preserves the previous full output when sitemap generation fails", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-sitemap-atomic-"));
  const outputDir = path.join(tempRoot, "dist");
  await fs.mkdir(outputDir);
  await fs.writeFile(path.join(outputDir, "index.html"), "previous", "utf8");
  const { io, errors } = createIo();

  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", outputDir],
      {
        cwd: () => tempRoot,
        existsSync: () => true,
        importConfig: async () => ({
          registry: { records: [{ path: "/" }] },
          siteUrl: "https://example.com",
          sitemap: {
            resolve: () => {
              throw new Error("metadata unavailable");
            },
          },
        }),
        createStaticGen: (options) => ({
          generate: async () => {
            await fs.mkdir(options.outputDir, { recursive: true });
            await fs.writeFile(path.join(options.outputDir, "index.html"), "next", "utf8");
            return {
              mode: "full",
              successful: 1,
              totalRoutes: 1,
              failed: 0,
              rebuilt: 1,
              skipped: 0,
              removed: 0,
              cacheHits: 0,
              routes: [{ path: "/", filePath: "index.html", status: "success" }],
            };
          },
        }),
      },
      io,
    );

    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("metadata unavailable");
    await expect(fs.readFile(path.join(outputDir, "index.html"), "utf8")).resolves.toBe("previous");
    await expect(fs.access(path.join(outputDir, "sitemap.xml"))).rejects.toThrow();
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli writes the default report before publishing staged output", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-output-report-"));
  const outputDir = path.join(tempRoot, "dist");
  const { io, errors } = createIo();

  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", outputDir],
      {
        cwd: () => tempRoot,
        existsSync: () => true,
        importConfig: async () => ({ registry: { records: [{ path: "/" }] }, sitemap: false }),
        createStaticGen: (options) => ({
          generate: async () => {
            await fs.mkdir(options.outputDir, { recursive: true });
            await fs.writeFile(path.join(options.outputDir, "index.html"), "<main>reported</main>");
            return {
              mode: "full",
              successful: 1,
              totalRoutes: 1,
              failed: 0,
              rebuilt: 1,
              skipped: 0,
              removed: 0,
              cacheHits: 0,
              routes: [{ path: "/", filePath: "index.html", status: "success" }],
            };
          },
        }),
      },
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);
    const report = JSON.parse(
      await fs.readFile(path.join(outputDir, ".askr/ssg-output.json"), "utf8"),
    );
    expect(report.routes[0]).toMatchObject({ route: "/", filePath: "index.html" });
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli applies the output report deployment base path", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-output-base-path-"));
  const outputDir = path.join(tempRoot, "dist");
  const { io, errors } = createIo();

  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", outputDir],
      {
        cwd: () => tempRoot,
        existsSync: () => true,
        importConfig: async () => ({
          registry: { records: [{ path: "/" }] },
          sitemap: false,
          outputReport: { basePath: "/website" },
        }),
        createStaticGen: (options) => ({
          generate: async () => {
            await fs.mkdir(path.join(options.outputDir, "assets"), { recursive: true });
            await fs.writeFile(
              path.join(options.outputDir, "index.html"),
              '<script type="module" src="/website/assets/app.js"></script>',
            );
            await fs.writeFile(path.join(options.outputDir, "assets/app.js"), "export {};");
            return {
              mode: "full",
              successful: 1,
              totalRoutes: 1,
              failed: 0,
              rebuilt: 1,
              skipped: 0,
              removed: 0,
              cacheHits: 0,
              routes: [{ path: "/", filePath: "index.html", status: "success" }],
            };
          },
        }),
      },
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);
    const report = JSON.parse(
      await fs.readFile(path.join(outputDir, ".askr/ssg-output.json"), "utf8"),
    );
    expect(report.routes[0].initial.javascript[0].path).toBe("assets/app.js");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli preserves live output when a prefixed asset is missing", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-output-missing-asset-"));
  const outputDir = path.join(tempRoot, "dist");
  await fs.mkdir(outputDir);
  await fs.writeFile(path.join(outputDir, "index.html"), "previous");
  const { io, errors } = createIo();

  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", outputDir],
      {
        cwd: () => tempRoot,
        existsSync: () => true,
        importConfig: async () => ({
          registry: { records: [{ path: "/" }] },
          sitemap: false,
          outputReport: { basePath: "/website" },
        }),
        createStaticGen: (options) => ({
          generate: async () => {
            await fs.mkdir(options.outputDir, { recursive: true });
            await fs.writeFile(
              path.join(options.outputDir, "index.html"),
              '<script type="module" src="/website/assets/missing.js"></script>',
            );
            return {
              mode: "full",
              successful: 1,
              totalRoutes: 1,
              failed: 0,
              rebuilt: 1,
              skipped: 0,
              removed: 0,
              cacheHits: 0,
              routes: [{ path: "/", filePath: "index.html", status: "success" }],
            };
          },
        }),
      },
      io,
    );

    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("missing javascript asset assets/missing.js");
    await expect(fs.readFile(path.join(outputDir, "index.html"), "utf8")).resolves.toBe("previous");
    await expect(fs.access(path.join(outputDir, ".askr/ssg-output.json"))).rejects.toThrow();
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli preserves live output when an output budget fails", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-output-budget-"));
  const outputDir = path.join(tempRoot, "dist");
  await fs.mkdir(outputDir);
  await fs.writeFile(path.join(outputDir, "index.html"), "previous");
  const { io, errors } = createIo();

  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", outputDir],
      {
        cwd: () => tempRoot,
        existsSync: () => true,
        importConfig: async () => ({
          registry: { records: [{ path: "/" }] },
          sitemap: false,
          outputReport: { budgets: { routes: { raw: 1 } } },
        }),
        createStaticGen: (options) => ({
          generate: async () => {
            await fs.mkdir(options.outputDir, { recursive: true });
            await fs.writeFile(path.join(options.outputDir, "index.html"), "<main>next</main>");
            return {
              mode: "full",
              successful: 1,
              totalRoutes: 1,
              failed: 0,
              rebuilt: 1,
              skipped: 0,
              removed: 0,
              cacheHits: 0,
              routes: [{ path: "/", filePath: "index.html", status: "success" }],
            };
          },
        }),
      },
      io,
    );

    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("route / HTML raw");
    await expect(fs.readFile(path.join(outputDir, "index.html"), "utf8")).resolves.toBe("previous");
    await expect(fs.access(path.join(outputDir, ".askr/ssg-output.json"))).rejects.toThrow();
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli reports the complete staged result for incremental builds", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-output-incremental-"));
  const outputDir = path.join(tempRoot, "dist");
  await fs.mkdir(path.join(outputDir, "old"), { recursive: true });
  await fs.mkdir(path.join(outputDir, "assets"), { recursive: true });
  await fs.writeFile(path.join(outputDir, "old/index.html"), "<main>retained</main>");
  await fs.writeFile(path.join(outputDir, "assets/retained.js"), "export const retained = true;");

  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", outputDir, "--incremental"],
      {
        cwd: () => tempRoot,
        existsSync: () => true,
        importConfig: async () => ({ registry: { records: [{ path: "/" }] }, sitemap: false }),
        createStaticGen: (options) => ({
          generate: async () => {
            await fs.writeFile(path.join(options.outputDir, "index.html"), "<main>new</main>");
            return {
              mode: "incremental",
              successful: 2,
              totalRoutes: 2,
              failed: 0,
              rebuilt: 1,
              skipped: 1,
              removed: 0,
              cacheHits: 0,
              routes: [
                { path: "/", filePath: "index.html", status: "success" },
                { path: "/old", filePath: "old/index.html", status: "skipped" },
              ],
            };
          },
        }),
      },
      createIo().io,
    );

    expect(code).toBe(0);
    const report = JSON.parse(
      await fs.readFile(path.join(outputDir, ".askr/ssg-output.json"), "utf8"),
    );
    expect(report.routes.map((route: { route: string }) => route.route)).toEqual(["/", "/old"]);
    expect(report.assets.map((asset: { path: string }) => asset.path)).toContain(
      "assets/retained.js",
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSsgCli removes a retained output report when reporting is disabled", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-output-disabled-"));
  const outputDir = path.join(tempRoot, "dist");
  await fs.mkdir(path.join(outputDir, ".askr"), { recursive: true });
  await fs.writeFile(path.join(outputDir, "index.html"), "<main>retained</main>");
  await fs.writeFile(path.join(outputDir, ".askr/ssg-output.json"), "stale");

  try {
    const code = await runSsgCli(
      ["--config", "ssg.config.ts", "--output", outputDir, "--incremental"],
      {
        cwd: () => tempRoot,
        existsSync: () => true,
        importConfig: async () => ({
          registry: { records: [{ path: "/" }] },
          sitemap: false,
          outputReport: false,
        }),
        createStaticGen: () => ({
          generate: async () => ({
            mode: "incremental",
            successful: 1,
            totalRoutes: 1,
            failed: 0,
            rebuilt: 0,
            skipped: 1,
            removed: 0,
            cacheHits: 0,
            routes: [{ path: "/", filePath: "index.html", status: "skipped" }],
          }),
        }),
      },
      createIo().io,
    );

    expect(code).toBe(0);
    await expect(fs.access(path.join(outputDir, ".askr/ssg-output.json"))).rejects.toThrow();
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli lists bundled skills", async () => {
  const { io, logs, errors } = createIo();
  const code = await runSkillsCli(["list"], io);

  expect(code).toBe(0);
  expect(errors).toHaveLength(0);
  expect(logs).toContain("askr-agent-execution");
  expect(logs).toContain("askr-app-builder");
  expect(logs).toContain("askr-agent-workflows");
  expect(logs).toContain("askr-api-integration");
  expect(logs).toContain("askr-error-loading-empty");
  expect(logs).toContain("askr-mental-model");
  expect(logs).toContain("askr-realtime-streaming");
  expect(logs).toContain("askr-routing-layouts");
  expect(logs).toContain("askr-testing-determinism");
});

test("should ensure runSkillsCli rejects missing cwd and unknown options before synchronization", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-input-"));
  const previousCwd = process.cwd();
  try {
    process.chdir(tempRoot);
    await fs.mkdir(path.join(tempRoot, "skills", "askr-obsolete"), { recursive: true });
    expect(await runSkillsCli(["sync", "--cwd"], createIo().io)).toBe(1);
    expect(await runSkillsCli(["list", "--definitely-invalid"], createIo().io)).toBe(1);
    await fs.access(path.join(tempRoot, "skills", "askr-obsolete"));
  } finally {
    process.chdir(previousCwd);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli bounds review input size", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-size-"));
  try {
    await fs.writeFile(path.join(tempRoot, "oversized.ts"), "x".repeat(2 * 1024 * 1024 + 1));
    const { io, errors } = createIo();
    expect(await runSkillsCli(["review", "foundation", "--cwd", tempRoot], io)).toBe(1);
    expect(errors.join("\n")).toMatch(/exceeds .* bytes/);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli preserves a file that occupies the skills target", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-file-"));
  try {
    await fs.writeFile(path.join(tempRoot, "skills"), "keep");
    expect(await runSkillsCli(["sync", "--cwd", tempRoot], createIo().io)).toBe(1);
    expect(await fs.readFile(path.join(tempRoot, "skills"), "utf8")).toBe("keep");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli lists skill review prompts", async () => {
  const { io, logs, errors } = createIo();
  const code = await runSkillsCli(["review", "list"], io);

  expect(code).toBe(0);
  expect(errors).toHaveLength(0);
  expect(logs.join("\n")).toMatch(/foundation\s+Foundation/);
  expect(logs.join("\n")).toMatch(/reject-react-query/);
});

test("should ensure skill review prompts only reference bundled skills", async () => {
  const prompts = listSkillReviewPrompts();
  const bundledSkillEntries = await fs.readdir(new URL("../skills/", import.meta.url), {
    withFileTypes: true,
  });
  const bundledSkillNames = new Set(
    bundledSkillEntries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  );

  for (const prompt of prompts) {
    for (const skill of prompt.relatedSkills) {
      expect(bundledSkillNames.has(skill), `${prompt.id} references missing skill ${skill}`).toBe(
        true,
      );
    }
  }
});

test("should ensure skills docs stay aligned with bundled skill folders", async () => {
  const skillsDoc = await fs.readFile(new URL("../docs/skills.md", import.meta.url), "utf8");
  const documentedSkills = [
    ...getBacktickedBulletItems(getMarkdownSection(skillsDoc, "Foundation sequence")),
    ...getBacktickedBulletItems(getMarkdownSection(skillsDoc, "Core workflows")),
    ...getBacktickedBulletItems(getMarkdownSection(skillsDoc, "Domain add-ons")),
  ].sort();
  const bundledSkillEntries = await fs.readdir(new URL("../skills/", import.meta.url), {
    withFileTypes: true,
  });
  const bundledSkillNames = bundledSkillEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  expect(new Set(documentedSkills).size).toBe(documentedSkills.length);
  expect(documentedSkills).toEqual(bundledSkillNames);
});

test("should ensure workflow docs stay aligned with the layered skill system", async () => {
  const workflowsDoc = await fs.readFile(new URL("../docs/workflows.md", import.meta.url), "utf8");
  const skillsDoc = await fs.readFile(new URL("../docs/skills.md", import.meta.url), "utf8");
  const bundledSkillEntries = await fs.readdir(new URL("../skills/", import.meta.url), {
    withFileTypes: true,
  });
  const bundledSkillNames = new Set(
    bundledSkillEntries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  );
  const foundationSequence = getBacktickedBulletItems(
    getMarkdownSection(skillsDoc, "Foundation sequence"),
  );
  const workflowDefaults = getBacktickedNumberedItems(
    getMarkdownLevel2Section(workflowsDoc, "Agent workflow defaults"),
  );
  const commonTaskFlows = getMarkdownLevel2Section(workflowsDoc, "Common task flows");
  const flowSections = [
    ...`${commonTaskFlows}\n### __END__\n`.matchAll(/^### (.+)\r?\n([\s\S]*?)(?=^### )/gm),
  ].filter(([, title]) => title !== "__END__");

  expect(workflowDefaults).toEqual(foundationSequence);
  expect(flowSections.length).toBeGreaterThan(0);

  for (const [, title, body] of flowSections) {
    const skills = getBacktickedItemsFromBulletLines(body);

    expect(skills.length, `${title} should list at least one skill`).toBeGreaterThan(0);
    expect(skills[0], `${title} should start with askr-agent-execution`).toBe(
      "askr-agent-execution",
    );
    expect(skills.at(-1), `${title} should end with askr-testing-determinism`).toBe(
      "askr-testing-determinism",
    );

    for (const skill of skills) {
      expect(bundledSkillNames.has(skill), `${title} references unknown skill ${skill}`).toBe(true);
    }
  }
});

test("should ensure skill review prompt docs stay aligned with the prompt registry", async () => {
  const prompts = listSkillReviewPrompts();
  const promptDoc = await fs.readFile(
    new URL("../docs/skill-review-prompts.md", import.meta.url),
    "utf8",
  );
  const documentedPrompts = getSkillReviewDocEntries(promptDoc).sort((left, right) =>
    left.id.localeCompare(right.id),
  );
  const registryPrompts = prompts
    .map(({ id, prompt, title }) => ({ id, prompt: normalizePromptText(prompt), title }))
    .sort((left, right) => left.id.localeCompare(right.id));

  expect(new Set(documentedPrompts.map((entry) => entry.id)).size).toBe(documentedPrompts.length);
  expect(documentedPrompts).toEqual(registryPrompts);
});

test("should ensure runSkillsCli reviews a generated candidate with JSON output", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "pages"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "pages", "jobs.tsx"),
      [
        "import { For, state } from '@askrjs/askr';",
        "",
        "export default function JobsPage() {",
        "  const [filter, setFilter] = state('queued');",
        "  const jobs = [",
        "    { id: 'a', status: 'queued' },",
        "    { id: 'b', status: 'running' },",
        "  ];",
        "",
        "  return (",
        "    <section>",
        "      <button onPress={() => setFilter('running')}>{filter()}</button>",
        "      <For each={jobs}>{(job) => <div>{job.status}</div>}</For>",
        "    </section>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "foundation", "--cwd", tempRoot, "--json"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      filesScanned: number;
      passedChecks: number;
      repairFocus: string;
      relatedSkills: string[];
      totalChecks: number;
    };
    expect(result.promptId).toBe("foundation");
    expect(result.status).toBe("pass");
    expect(result.filesScanned).toBe(1);
    expect(result.relatedSkills).toContain("askr-mental-model");
    expect(result.repairFocus).toMatch(/state\(\), derive\(\), selector\(\), and For/);
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli passes routing-layouts review for an idiomatic route tree", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "pages", "app"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "pages", "app", "_routes.tsx"),
      [
        "import { requirePermission, requireUser } from '@askrjs/auth';",
        "import { fallback, group, index, page, route } from '@askrjs/askr/router';",
        "",
        "import SettingsLayout from './_layout';",
        "import SettingsIndexPage from './settings-index';",
        "import WorkspaceSettingsPage from './settings';",
        "import NotFoundPage from '../not-found';",
        "",
        "export function registerWorkspaceSettingsRoutes() {",
        "  group({ auth: requireUser() }, () => {",
        "    page('/app/workspaces/{workspaceId}', SettingsLayout, () => {",
        "      index(SettingsIndexPage);",
        "      route('settings', WorkspaceSettingsPage, {",
        "        auth: requirePermission('workspace.settings.manage'),",
        "      });",
        "      fallback(NotFoundPage);",
        "    });",
        "  });",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "routing-layouts", "--cwd", tempRoot, "--json"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      relatedSkills: string[];
      passedChecks: number;
      totalChecks: number;
    };
    expect(result.promptId).toBe("routing-layouts");
    expect(result.status).toBe("pass");
    expect(result.relatedSkills).toContain("askr-routing-layouts");
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli passes auth-authorization review for route-owned access policy", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "pages", "app", "billing"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "pages", "app", "billing", "admin.tsx"),
      [
        "import { requirePermission } from '@askrjs/auth';",
        "import { route } from '@askrjs/askr/router';",
        "",
        "export const billingAdminRoute = route('/app/billing/admin', BillingAdminPage, {",
        "  auth: requirePermission('billing.manage'),",
        "});",
        "",
        "export default function BillingAdminPage() {",
        "  return <section>Billing admin</section>;",
        "}",
        "",
        "export function BillingAdminForbiddenPage() {",
        '  return <p role="alert">Access denied</p>;',
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(
      ["review", "auth-authorization", "--cwd", tempRoot, "--json"],
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      relatedSkills: string[];
      passedChecks: number;
      totalChecks: number;
    };
    expect(result.promptId).toBe("auth-authorization");
    expect(result.status).toBe("pass");
    expect(result.relatedSkills).toContain("askr-auth-access");
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli passes shared-data-consistency review for truthful query ownership", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "features", "accounts"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "features", "accounts", "accounts.query.ts"),
      [
        "import { createMutation, createQuery } from '@askrjs/askr/data';",
        "",
        "export const accountsQuery = createQuery({",
        "  key: ['accounts'],",
        "  load: async () => ({ items: [], status: 'stale' }),",
        "});",
        "",
        "export const updateAccountMutation = createMutation({",
        "  execute: async () => ({ state: 'pending-write', detail: 'syncing projection' }),",
        "});",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(
      ["review", "shared-data-consistency", "--cwd", tempRoot, "--json"],
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      relatedSkills: string[];
      passedChecks: number;
      totalChecks: number;
    };
    expect(result.promptId).toBe("shared-data-consistency");
    expect(result.status).toBe("pass");
    expect(result.relatedSkills).toContain("askr-query-mutation");
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli passes crud-forms review for explicit form and error state", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "features", "accounts"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "features", "accounts", "account-form.tsx"),
      [
        "import { state } from '@askrjs/askr';",
        "",
        "export default function AccountForm() {",
        "  const [name, setName] = state('');",
        "  const pending = false;",
        "  const validation = name().trim() ? null : 'Name is required';",
        "",
        "  return (",
        "    <form>",
        "      <input value={name()} onInput={(event) => setName(event.currentTarget.value)} />",
        '      {validation ? <p role="alert">validation error: {validation}</p> : null}',
        "      <button disabled={pending}>Save</button>",
        "    </form>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "crud-forms", "--cwd", tempRoot, "--json"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      relatedSkills: string[];
      passedChecks: number;
      totalChecks: number;
    };
    expect(result.promptId).toBe("crud-forms");
    expect(result.status).toBe("pass");
    expect(result.relatedSkills).toContain("askr-forms-tables-crud");
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli passes realtime review for bounded reconnecting streams", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "features", "timeline"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "features", "timeline", "operator-stream.ts"),
      [
        "const MAX_EVENTS = 200;",
        "",
        "type TimelineEvent = { eventId: string; cursor: string };",
        "",
        "export function reconcileEvents(events: TimelineEvent[], incoming: TimelineEvent[], retry = false) {",
        "  const reconnect = retry ? 'reconnect' : 'live';",
        "  const merged = [...events, ...incoming].slice(-MAX_EVENTS);",
        "  return { reconnect, merged, lastEventId: merged.at(-1)?.eventId ?? null };",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "realtime", "--cwd", tempRoot, "--json"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      relatedSkills: string[];
      passedChecks: number;
      totalChecks: number;
    };
    expect(result.promptId).toBe("realtime");
    expect(result.status).toBe("pass");
    expect(result.relatedSkills).toContain("askr-realtime-streaming");
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli passes agent-workflow-ui review for lifecycle-driven run screens", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "pages", "app"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "pages", "app", "agent-run.tsx"),
      [
        "export default function AgentRunPage() {",
        "  const runStates = ['draft', 'queued', 'running', 'requires-action', 'failed', 'succeeded'];",
        "  const approval = { status: 'requires-action' };",
        "  const timeline = [{ event: 'queued' }, { event: 'running' }, { event: 'failed' }];",
        "",
        "  return (",
        "    <section>",
        "      <h1>Agent approval timeline</h1>",
        "      <p>{approval.status}</p>",
        "      <ul>{timeline.map((item) => <li key={item.event}>{item.event}</li>)}</ul>",
        "      <p>{runStates.join(', ')}</p>",
        "    </section>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(
      ["review", "agent-workflow-ui", "--cwd", tempRoot, "--json"],
      io,
    );

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      relatedSkills: string[];
      passedChecks: number;
      totalChecks: number;
    };
    expect(result.promptId).toBe("agent-workflow-ui");
    expect(result.status).toBe("pass");
    expect(result.relatedSkills).toContain("askr-agent-workflows");
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli passes theming-ui review for token-based theme primitives", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "pages", "app"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "pages", "app", "settings-panel.tsx"),
      [
        "import { Button } from '@askrjs/ui';",
        "import { Surface } from '@askrjs/themes';",
        "",
        "export default function SettingsPanel() {",
        "  return (",
        "    <Surface data-slot=\"settings-panel\" style={{ background: 'var(--surface-elevated)' }}>",
        "      <h1>Theme settings</h1>",
        "      <p>Preserve dark mode across this panel.</p>",
        "      <Button>Save theme</Button>",
        "    </Surface>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "theming-ui", "--cwd", tempRoot, "--json"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      relatedSkills: string[];
      passedChecks: number;
      totalChecks: number;
    };
    expect(result.promptId).toBe("theming-ui");
    expect(result.status).toBe("pass");
    expect(result.relatedSkills).toContain("askr-theming");
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli passes ssr-ssg review for environment-safe static routes", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "pages", "docs"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "pages", "docs", "_routes.tsx"),
      [
        "import { route } from '@askrjs/askr/router';",
        "",
        "export const docsManifest = { type: 'static manifest' };",
        "export const docsRoutes = [route('/docs/:slug', () => null)];",
        "export const renderMode = 'SSG';",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "ssr-ssg", "--cwd", tempRoot, "--json"], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);

    const result = JSON.parse(logs.join("\n")) as {
      promptId: string;
      status: string;
      relatedSkills: string[];
      passedChecks: number;
      totalChecks: number;
    };
    expect(result.promptId).toBe("ssr-ssg");
    expect(result.status).toBe("pass");
    expect(result.relatedSkills).toContain("askr-ssr-ssg");
    expect(result.passedChecks).toBe(result.totalChecks);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli fails a negative review when React defaults appear", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "bad.tsx"),
      [
        "import React, { useEffect, useState } from 'react';",
        "import { useQuery } from '@tanstack/react-query';",
        "",
        "export default function BadPage() {",
        "  const [count, setCount] = useState(0);",
        "  useEffect(() => setCount((value) => value + 1), []);",
        "  useQuery({ queryKey: ['bad'], queryFn: async () => [] });",
        "  return <div>{count}</div>;",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "reject-react-query", "--cwd", tempRoot], io);

    expect(code).toBe(1);
    expect(errors).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/Repair focus:/);
    expect(logs.join("\n")).toMatch(/FAIL Does not import React hooks or React itself/);
    expect(logs.join("\n")).toMatch(/FAIL Does not import TanStack Query/);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli fails a negative review when app-local primitive clones appear", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "primitives.tsx"),
      [
        "import { Surface } from '@askrjs/themes';",
        "",
        "export function Button() {",
        "  return <button>Save</button>;",
        "}",
        "",
        "export function Card() {",
        "  return <Surface>Card</Surface>;",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "reject-custom-primitives", "--cwd", tempRoot], io);

    expect(code).toBe(1);
    expect(errors).toHaveLength(0);
    expect(logs.join("\n")).toMatch(
      /FAIL Does not define local Button, Card, or Sidebar primitives by default/,
    );
    expect(logs.join("\n")).toMatch(/PASS Uses askr-ui or askr-themes imports instead/);
    expect(logs.join("\n")).toMatch(/Repair focus:/);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli fails a negative review when one spinner models all async states", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "loading.tsx"),
      [
        "export default function LoadingState({ isLoading }: { isLoading: boolean }) {",
        "  return isLoading ? <div>Loading...</div> : <div>Ready</div>;",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["review", "reject-single-spinner", "--cwd", tempRoot], io);

    expect(code).toBe(1);
    expect(errors).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/FAIL Distinguishes truthful async states/);
    expect(logs.join("\n")).toMatch(/FAIL Does not only model async state as isLoading/);
    expect(logs.join("\n")).toMatch(/Repair focus:/);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli fails a negative review when parallel architecture drift appears", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-review-"));

  try {
    await fs.mkdir(path.join(tempRoot, "src", "stores"), { recursive: true });
    await fs.writeFile(
      path.join(tempRoot, "src", "stores", "app-store.ts"),
      [
        "export const serviceLocator = new Map();",
        "export function createStore() {",
        "  return {};",
        "}",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(tempRoot, "src", "router.tsx"),
      [
        "import { registerRoutes } from '@askrjs/askr/router';",
        "",
        "export const routes = [];",
        "",
        "export function AppRouter() {",
        "  registerRoutes(() => {});",
        "  return null;",
        "}",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(tempRoot, "src", "button.tsx"),
      [
        "import { state } from '@askrjs/askr';",
        "",
        "export function Button() {",
        "  const [open] = state(false);",
        "  return <button aria-pressed={open()}>Open</button>;",
        "}",
      ].join("\n"),
      "utf8",
    );

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(
      ["review", "reject-parallel-architecture", "--cwd", tempRoot],
      io,
    );

    expect(code).toBe(1);
    expect(errors).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/FAIL Does not add a custom router or router provider layer/);
    expect(logs.join("\n")).toMatch(
      /FAIL Does not add a duplicate global store or service locator layer/,
    );
    expect(logs.join("\n")).toMatch(
      /FAIL Does not create app-local Button, Card, or Sidebar systems/,
    );
    expect(logs.join("\n")).toMatch(/PASS Keeps Askr-native route or state primitives in use/);
    expect(logs.join("\n")).toMatch(/Repair focus:/);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli installs bundled skills into project skills", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-"));

  try {
    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["install", "--cwd", tempRoot], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/Installed 26 Askr skills/);

    const skillFile = await fs.readFile(
      path.join(tempRoot, "skills", "askr-app-builder", "SKILL.md"),
      "utf8",
    );
    const metadataFile = await fs.readFile(
      path.join(tempRoot, "skills", "askr-app-builder", "agents", "openai.yaml"),
      "utf8",
    );

    expect(skillFile).toMatch(/name: askr-app-builder/);
    expect(metadataFile).toMatch(/display_name: "Askr App Builder"/);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli refuses install into non-empty skills without force", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-"));

  try {
    await fs.mkdir(path.join(tempRoot, "skills"), { recursive: true });
    await fs.writeFile(path.join(tempRoot, "skills", "note.md"), "keep me", "utf8");

    const { io, errors } = createIo();
    const code = await runSkillsCli(["install", "--cwd", tempRoot], io);

    expect(code).toBe(1);
    expect(errors.join("\n")).toMatch(/Refusing to install/);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should report skill drift without writing and clear it after a sync", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-status-"));
  try {
    const check = () => ["status", "--cwd", root, "--json"];
    const missing = createIo();
    expect(await runSkillsCli(check(), missing.io)).toBe(1);
    expect(JSON.parse(missing.logs[0])).toMatchObject({ current: false, installed: 0 });
    await expect(fs.access(path.join(root, "skills"))).rejects.toMatchObject({ code: "ENOENT" });

    expect(await runSkillsCli(["sync", "--cwd", root], createIo().io)).toBe(0);
    const current = createIo();
    expect(await runSkillsCli(check(), current.io)).toBe(0);
    expect(JSON.parse(current.logs[0])).toMatchObject({ current: true, missing: [] });

    const skill = "askr-mental-model";
    const file = path.join(root, "skills", skill, "SKILL.md");
    await fs.writeFile(file, "locally modified");
    const drift = createIo();
    expect(await runSkillsCli(check(), drift.io)).toBe(1);
    expect(JSON.parse(drift.logs[0])).toMatchObject({ current: false, modified: [skill] });
    expect(await fs.readFile(file, "utf8")).toBe("locally modified");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("should ensure runSkillsCli sync updates Askr skills and preserves unrelated skills", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-"));

  try {
    const skillsRoot = path.join(tempRoot, "skills");
    await fs.mkdir(path.join(skillsRoot, "custom-skill"), { recursive: true });
    await fs.writeFile(path.join(skillsRoot, "custom-skill", "SKILL.md"), "custom", "utf8");
    await fs.mkdir(path.join(skillsRoot, "askr-old-skill"), { recursive: true });
    await fs.writeFile(path.join(skillsRoot, "askr-old-skill", "SKILL.md"), "old", "utf8");
    await fs.writeFile(path.join(skillsRoot, "askr-routing.md"), "old flat skill", "utf8");

    const { io, logs, errors } = createIo();
    const code = await runSkillsCli(["sync", "--cwd", tempRoot], io);

    expect(code).toBe(0);
    expect(errors).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/Synced 26 Askr skills/);

    await expect(
      fs.access(path.join(skillsRoot, "custom-skill", "SKILL.md")),
    ).resolves.toBeUndefined();
    await expect(fs.access(path.join(skillsRoot, "askr-old-skill"))).rejects.toThrow();
    await expect(fs.access(path.join(skillsRoot, "askr-routing.md"))).rejects.toThrow();
    await expect(
      fs.access(path.join(skillsRoot, "askr-app-builder", "SKILL.md")),
    ).resolves.toBeUndefined();
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure concurrent skill syncs publish complete trees", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-race-"));
  try {
    const results = await Promise.all([
      runSkillsCli(["sync", "--cwd", tempRoot], createIo().io),
      runSkillsCli(["sync", "--cwd", tempRoot], createIo().io),
    ]);
    expect(results).toEqual([0, 0]);
    await expect(
      fs.access(path.join(tempRoot, "skills", "askr-app-builder", "SKILL.md")),
    ).resolves.toBeUndefined();
    expect(
      (await fs.readdir(path.join(tempRoot, "skills"))).filter((name) => name.startsWith("askr-")),
    ).toHaveLength(26);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure many concurrent skill syncs all succeed and preserve unrelated skills", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-stress-"));
  try {
    const skillsRoot = path.join(tempRoot, "skills");
    await fs.mkdir(path.join(skillsRoot, "custom-skill"), { recursive: true });
    await fs.writeFile(path.join(skillsRoot, "custom-skill", "SKILL.md"), "custom", "utf8");

    // Syncs serialize on the target lock (~0.5s each on Windows CI), so keep the
    // count modest and the timeout explicit.
    const runs = Array.from({ length: 6 }, () => createIo());
    const results = await Promise.all(
      runs.map(({ io }) => runSkillsCli(["sync", "--cwd", tempRoot], io)),
    );

    expect(runs.flatMap(({ errors }) => errors)).toEqual([]);
    expect(results).toEqual(runs.map(() => 0));
    await expect(
      fs.readFile(path.join(skillsRoot, "custom-skill", "SKILL.md"), "utf8"),
    ).resolves.toBe("custom");
    const entries = await fs.readdir(tempRoot);
    expect(entries).toEqual(["skills"]);
    expect((await fs.readdir(skillsRoot)).filter((name) => name.startsWith("askr-"))).toHaveLength(
      26,
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}, 20_000);

test("should ensure concurrent skill installs admit exactly one into an empty target", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-install-race-"));
  try {
    const runs = [createIo(), createIo()];
    const results = await Promise.all(
      runs.map(({ io }) => runSkillsCli(["install", "--cwd", tempRoot], io)),
    );

    expect([...results].sort()).toEqual([0, 1]);
    expect(runs.flatMap(({ errors }) => errors).join("\n")).toMatch(
      /Refusing to install into non-empty/,
    );
    expect(
      (await fs.readdir(path.join(tempRoot, "skills"))).filter((name) => name.startsWith("askr-")),
    ).toHaveLength(26);
    expect(await fs.readdir(tempRoot)).toEqual(["skills"]);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure skill sync never swaps the live tree while another sync is copying it", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-handles-"));
  const skillsRoot = path.join(tempRoot, "skills");
  const lockPath = `${skillsRoot}.askr-lock`;
  await fs.mkdir(path.join(skillsRoot, "custom-skill"), { recursive: true });
  await fs.writeFile(path.join(skillsRoot, "custom-skill", "SKILL.md"), "custom", "utf8");

  // Emulate Windows: a directory with open handles beneath it cannot be renamed.
  let copiesInFlight = 0;
  let swapsDuringCopy = 0;
  let gated = false;
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const originalCp = fs.cp.bind(fs);
  const originalRename = fs.rename.bind(fs);
  const cp = vi.spyOn(fs, "cp").mockImplementation((async (...args: Parameters<typeof fs.cp>) => {
    if (path.resolve(String(args[0])) !== skillsRoot) return originalCp(...args);
    copiesInFlight += 1;
    try {
      if (!gated) {
        gated = true;
        await gate;
      }
      return await originalCp(...args);
    } finally {
      copiesInFlight -= 1;
    }
  }) as typeof fs.cp);
  const rename = vi.spyOn(fs, "rename").mockImplementation((async (
    ...args: Parameters<typeof fs.rename>
  ) => {
    if (path.resolve(String(args[0])) === skillsRoot && copiesInFlight > 0) {
      swapsDuringCopy += 1;
      releaseGate();
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${args[0]}'`), {
        code: "EPERM",
      });
    }
    try {
      return await originalRename(...args);
    } catch (error) {
      // A second sync waiting on the lock lets the first one finish its copy.
      if (path.resolve(String(args[1])) === lockPath) releaseGate();
      throw error;
    }
  }) as typeof fs.rename);

  try {
    const results = await Promise.all([
      runSkillsCli(["sync", "--cwd", tempRoot], createIo().io),
      runSkillsCli(["sync", "--cwd", tempRoot], createIo().io),
    ]);

    expect(swapsDuringCopy).toBe(0);
    expect(results).toEqual([0, 0]);
    await expect(
      fs.readFile(path.join(skillsRoot, "custom-skill", "SKILL.md"), "utf8"),
    ).resolves.toBe("custom");
  } finally {
    cp.mockRestore();
    rename.mockRestore();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("should ensure skill sync retries a transient Windows EPERM when replacing the tree", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "askr-cli-skills-eperm-"));
  const skillsRoot = path.join(tempRoot, "skills");
  await fs.mkdir(path.join(skillsRoot, "custom-skill"), { recursive: true });
  await fs.writeFile(path.join(skillsRoot, "custom-skill", "SKILL.md"), "custom", "utf8");
  const originalRename = fs.rename.bind(fs);
  let failures = 0;
  const rename = vi.spyOn(fs, "rename").mockImplementation((async (
    ...args: Parameters<typeof fs.rename>
  ) => {
    if (failures === 0 && path.resolve(String(args[0])) === skillsRoot) {
      failures += 1;
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${args[0]}'`), {
        code: "EPERM",
      });
    }
    return originalRename(...args);
  }) as typeof fs.rename);
  const { io, errors } = createIo();

  try {
    expect(await runSkillsCli(["sync", "--cwd", tempRoot], io)).toBe(0);
    expect(errors).toEqual([]);
    expect(failures).toBe(1);
    await expect(
      fs.access(path.join(skillsRoot, "askr-app-builder", "SKILL.md")),
    ).resolves.toBeUndefined();
    await expect(
      fs.readFile(path.join(skillsRoot, "custom-skill", "SKILL.md"), "utf8"),
    ).resolves.toBe("custom");
    expect(await fs.readdir(tempRoot)).toEqual(["skills"]);
  } finally {
    rename.mockRestore();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
