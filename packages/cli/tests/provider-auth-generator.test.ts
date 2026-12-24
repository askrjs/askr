import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ts from "typescript";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { runAddCli } from "../src/bin/add";
import { runCreateCli } from "../src/bin/create";
import { writeFileChanges } from "../src/file-changes";
import { findTemplateDir } from "../src/template-path";

// Lets a test stand in a starter that the auth wiring no longer recognizes.
const starters = vi.hoisted(() => ({ directory: "" }));
vi.mock("../src/template-path", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/template-path")>();
  return {
    findTemplateDir: async (template: string) =>
      starters.directory || original.findTemplateDir(template),
  };
});

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const providers = ["auth0", "microsoft", "google", "apple"] as const;
const names = {
  auth0: ["AUTH0_DOMAIN", "AUTH0_CLIENT_ID", "AUTH0_CLIENT_SECRET"],
  microsoft: ["MICROSOFT_TENANT_ID", "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"],
  google: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  apple: ["APPLE_SERVICES_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY_PATH"],
} as const;

function capture() {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    logs,
    errors,
    io: {
      log: (...values: unknown[]) => logs.push(values.join(" ")),
      error: (...values: unknown[]) => errors.push(values.join(" ")),
    },
  };
}

async function scaffold(template = "ssr") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-provider-generator-"));
  roots.push(root);
  const target = path.join(root, "app");
  const output = capture();
  expect(
    await runCreateCli([template, "provider-app", "--dir", target, "--no-install"], output.io),
  ).toBe(0);
  expect(output.errors).toEqual([]);
  return target;
}

async function contents(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function visit(directory: string) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) {
        const relative = path.relative(root, file).split(path.sep).join("/");
        files[relative] = await fs.readFile(file, "utf8");
      }
    }
  }
  await visit(root);
  return files;
}

function expectParseable(files: Record<string, string>, before: Record<string, string>): void {
  for (const [fileName, content] of Object.entries(files)) {
    if (!/\.tsx?$/.test(fileName) || before[fileName] === content) continue;
    const result = ts.transpileModule(content, {
      fileName,
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.Preserve,
      },
    });
    expect(
      result.diagnostics?.filter(
        (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
      ),
      fileName,
    ).toEqual([]);
  }
}

afterEach(async () => {
  starters.directory = "";
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe.each(providers)("add auth %s", (provider) => {
  test("registers one server preset and router binding, blank environment names, and exact console values", async () => {
    const root = await scaffold();
    const before = await contents(root);
    const output = capture();
    expect(
      await runAddCli(
        [
          "auth",
          provider,
          "--cwd",
          root,
          "--origin",
          "https://app.example",
          "--origin",
          "https://preview.example",
        ],
        output.io,
      ),
    ).toBe(0);
    expect(output.errors).toEqual([]);
    const files = await contents(root);
    expectParseable(files, before);
    const server = files[`src/auth/providers/${provider}.ts`];
    expect(server).toContain(`@askrjs/auth/providers/${provider}`);
    expect(server).toContain(`id: "${provider}"`);
    expect(files["src/auth/server.ts"]).toContain("providers:");
    expect(files["src/auth/server.ts"]).toContain("AUTH_SESSION_SECRET");
    expect(files["src/auth/client.ts"]).toContain("createSessionAuth");
    expect(files["src/routes.tsx"]).toContain("auth: sessionAuth");
    expect(files["src/entry-server.tsx"]).toContain("auth: providerAuth()");
    for (const name of ["APP_ORIGIN", "AUTH_SESSION_SECRET", ...names[provider]]) {
      expect(files[".env.example"].split(/\r?\n/)).toContain(`${name}=`);
    }
    const printed = output.logs.join("\n");
    for (const origin of ["https://app.example", "https://preview.example"]) {
      expect(printed).toContain(`${origin}/auth/callback/${provider}`);
      expect(printed).toContain(`Logout: ${origin}/auth/logout`);
      expect(printed).toContain(`${origin}/`);
    }
    expect(printed).toMatch(/confidential|web application/i);
    const expectedScopes =
      provider === "apple"
        ? "openid email name"
        : provider === "google"
          ? "openid profile email"
          : "openid profile email offline_access";
    expect(printed).toContain(`Identity scopes: ${expectedScopes}`);
    if (provider === "apple") expect(printed).toMatch(/localhost/i);
    if (provider === "google") expect(printed).toMatch(/consent screen/i);
    if (provider === "microsoft") expect(printed).toMatch(/tenant/i);
    expect(server).not.toMatch(/readFile[^;\n]*\.env/);
  });

  test("is byte-idempotent and never reads actual secret values", async () => {
    const root = await scaffold();
    await fs.writeFile(
      path.join(root, ".env"),
      "AUTH_SESSION_SECRET=do-not-copy-actual-session-secret\nGOOGLE_CLIENT_SECRET=do-not-copy-google-secret\n",
    );
    const args = ["auth", provider, "--cwd", root, "--origin", "https://app.example"];
    const output = capture();
    expect(await runAddCli(args, output.io)).toBe(0);
    const before = await contents(root);
    expect(await runAddCli(args, output.io)).toBe(0);
    expect(await contents(root)).toEqual(before);
    for (const [file, text] of Object.entries(before)) {
      if (file !== ".env") expect(text).not.toContain("do-not-copy-");
    }
    expect(output.logs.join("\n")).not.toContain("do-not-copy-");
  });
});

test("adds a second provider beside the first without replacing application customization", async () => {
  const root = await scaffold();
  const output = capture();
  expect(
    await runAddCli(
      ["auth", "google", "--cwd", root, "--origin", "https://app.example"],
      output.io,
    ),
  ).toBe(0);
  const entry = path.join(root, "src/entry-server.tsx");
  await fs.appendFile(entry, "\n// Application-owned customization remains.\n");
  expect(
    await runAddCli(
      ["auth", "microsoft", "--cwd", root, "--origin", "https://app.example"],
      output.io,
    ),
  ).toBe(0);
  const files = await contents(root);
  expect(files["src/auth/server.ts"]).toContain("googleProvider");
  expect(files["src/auth/server.ts"]).toContain("microsoftProvider");
  expect(files["src/auth/providers/google.ts"]).toContain("createGoogleProvider");
  expect(files["src/auth/providers/microsoft.ts"]).toContain("createMicrosoftProvider");
  expect(files["src/entry-server.tsx"]).toContain("Application-owned customization remains");
});

test("requires explicit valid origins and refuses unknown providers without writing", async () => {
  const root = await scaffold();
  const before = await contents(root);
  for (const args of [
    ["auth", "google"],
    ["auth", "unknown", "--origin", "https://app.example"],
    ["auth", "google", "--origin", "https://app.example/private"],
    ["auth", "google", "--origin", "https://user:secret@app.example"],
    ["auth", "google", "--origin", "https://app.example#fragment"],
  ]) {
    const output = capture();
    expect(await runAddCli([...args, "--cwd", root], output.io)).toBe(1);
    expect(output.errors.join("\n")).toMatch(/origin|provider/i);
    expect(await contents(root)).toEqual(before);
  }
});

test.each(["minimal", "ssg"])("refuses provider auth for %s without writing", async (template) => {
  const root = await scaffold(template);
  const before = await contents(root);
  const origin = ["--origin", "https://app.example"];
  const target = path.join(root, "another-app");
  expect(
    await runCreateCli(
      [template, "another-app", "--dir", target, "--no-install", "--auth", "google", ...origin],
      capture().io,
    ),
  ).toBe(1);
  expect(await runAddCli(["auth", "google", "--cwd", root, ...origin], capture().io)).toBe(1);
  expect(await contents(root)).toEqual(before);
});

test("guards generated-file ownership and rolls back a failed shared-file transaction", async () => {
  const root = await scaffold();
  const before = await contents(root);
  const failingWriter: typeof writeFileChanges = (changes) =>
    writeFileChanges(changes, {
      replace: async (temporary, target) => {
        if (target.endsWith(`${path.sep}server.ts`))
          throw new Error("Injected publication failure");
        await fs.rename(temporary, target);
      },
    });
  const args = ["auth", "google", "--cwd", root, "--origin", "https://app.example"];
  expect(await runAddCli(args, capture().io, failingWriter)).toBe(1);
  expect(await contents(root)).toEqual(before);
  expect(await runAddCli(args, capture().io)).toBe(0);
  await fs.appendFile(path.join(root, "src/auth/server.ts"), "\n// custom provider wiring\n");
  const customized = await contents(root);
  const output = capture();
  expect(
    await runAddCli(["auth", "apple", "--cwd", root, "--origin", "https://app.example"], output.io),
  ).toBe(1);
  expect(output.errors.join("\n")).toMatch(/custom|changed|owned|review/i);
  expect(await contents(root)).toEqual(customized);
});

test("create --auth uses the same provider artifacts as add auth", async () => {
  const added = await scaffold();
  expect(
    await runAddCli(
      ["auth", "google", "--cwd", added, "--origin", "https://app.example"],
      capture().io,
    ),
  ).toBe(0);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askr-provider-create-"));
  roots.push(root);
  const created = path.join(root, "app");
  const output = capture();
  expect(
    await runCreateCli(
      [
        "ssr",
        "provider-app",
        "--dir",
        created,
        "--auth",
        "google",
        "--origin",
        "https://app.example",
        "--no-install",
      ],
      output.io,
    ),
  ).toBe(0);
  const addedFiles = await contents(added);
  const createdFiles = await contents(created);
  for (const [file, content] of Object.entries(addedFiles)) {
    if (file.startsWith("src/auth/") || file === ".askr/auth.json" || file === ".env.example") {
      expect(createdFiles[file]).toBe(content);
    }
  }
});

test.each(["full-stack", "spa", "startkit"])(
  "provider selection replaces authoritative demo wiring in %s",
  async (template) => {
    const root = await scaffold(template);
    const before = await contents(root);
    expect(
      await runAddCli(
        ["auth", "google", "--cwd", root, "--origin", "https://app.example"],
        capture().io,
      ),
    ).toBe(0);
    const files = await contents(root);
    expectParseable(files, before);
    const server = files[template === "full-stack" ? "src/server/app.ts" : "src/entry-server.tsx"];
    expect(server).toContain("auth: providerAuth()");
    expect(server).not.toContain("createAuth(");
    expect(server).not.toContain('"demo-session"');
    expect(files["src/auth/client.ts"]).toContain("createSessionAuth");
    expect(files["package.json"]).toContain("@askrjs/server");
    expect(files["package.json"]).toContain("vp build --ssr server.ts");
    if (template === "spa" || template === "startkit") {
      expect(files["src/main.tsx"]).toContain("if (root.hasChildNodes())");
      expect(files["src/main.tsx"]).toContain("await hydrateSPA({ root, registry: pageRegistry })");
      expect(files["src/main.tsx"]).toMatch(/const root = document\.getElementById\(['"]app['"]\)/);
      expect(files["index.html"]).toContain('id="app"><!--askr-app-->');
      expect(files["vite.config.ts"]).toContain("askrServer(");
    }
    if (template === "startkit") {
      expect(files["src/routes/auth-config.ts"]).toContain("sessionAuth");
      expect(files["src/routes/auth-config.ts"]).not.toContain("getSessionEmail");
      expect(files["src/pages/auth/login.tsx"]).not.toContain("signIn");
      expect(files["src/components/app-header.tsx"]).not.toContain("signOut");
      expect(files["src/lib/mock-data.ts"]).not.toContain("startkit:session");
      expect(files["src/lib/mock-data.ts"]).toContain("startkit:appearance");
    }
  },
);

test.each([
  ["ssr", "src/routes.tsx", "createRouteRegistry(() => {"],
  ["spa", "src/pages/app/_layout.tsx", "LogOutIcon, "],
  ["startkit", "src/router.tsx", "./routes/auth-config"],
  ["startkit", "tests/resources.test.ts", "should sign in and sign out session state"],
  ["full-stack", "src/server/app.ts", "ctx.auth.session?.id"],
])("writes nothing when %s wiring is missing from %s", async (template, file, expected) => {
  const root = await scaffold(template);
  const starter = await fs.mkdtemp(path.join(os.tmpdir(), "askr-provider-starter-"));
  roots.push(starter);
  await fs.cp(await findTemplateDir(template), starter, { recursive: true });
  // Change the starter and the project alike: the project still matches it.
  for (const directory of [starter, root]) {
    const target = path.join(directory, file);
    const content = await fs.readFile(target, "utf8");
    expect(content).toContain(expected);
    await fs.writeFile(target, content.replaceAll(expected, "renamed"));
  }
  starters.directory = starter;
  const before = await contents(root);
  const output = capture();
  expect(
    await runAddCli(
      ["auth", "google", "--cwd", root, "--origin", "https://app.example"],
      output.io,
    ),
  ).toBe(1);
  expect(output.errors.join("\n")).toContain(file);
  expect(await contents(root)).toEqual(before);
});

test("refuses symlinked output ownership without touching the outside target", async () => {
  const root = await scaffold();
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "askr-provider-outside-"));
  roots.push(outside);
  await fs.writeFile(path.join(outside, "sentinel"), "preserve outside bytes");
  await fs.symlink(
    outside,
    path.join(root, "src/auth"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const output = capture();
  expect(
    await runAddCli(
      ["auth", "google", "--cwd", root, "--origin", "https://app.example"],
      output.io,
    ),
  ).toBe(1);
  expect(output.errors.join("\n")).toMatch(/symbolic|symlink|owned/i);
  expect(await fs.readdir(outside)).toEqual(["sentinel"]);
  expect(await fs.readFile(path.join(outside, "sentinel"), "utf8")).toBe("preserve outside bytes");
});

test.each(["ssr", "full-stack", "spa", "startkit"])(
  "generated %s provider launcher preserves the canonical origin and built assets",
  async (template) => {
    const root = await scaffold(template);
    expect(
      await runAddCli(
        ["auth", "google", "--cwd", root, "--origin", "https://app.example:8443"],
        capture().io,
      ),
    ).toBe(0);
    const files = await contents(root);
    const config = JSON.parse(files["tsconfig.json"]);
    expect(config.compilerOptions.types).toContain("node");
    expect(config.compilerOptions.types.filter((name: string) => name === "node")).toHaveLength(1);

    // Execute the generated launcher from its production build location. Only
    // the external transport and Vite virtual app are replaced by fixture modules.
    const output = path.join(root, "dist", "server");
    await fs.mkdir(output, { recursive: true });
    const privatePaths = [
      "/server",
      "/server/server.js",
      "/.vite/manifest.json",
      "/SERVER/secret.js",
      "/assets/../server/secret.js",
      "\\server\\secret.js",
    ];
    const publicPaths = [
      "/assets/main.js",
      "/favicon.svg",
      "/server-status",
      "/.vite-public/logo.svg",
    ];
    await fs.writeFile(
      path.join(output, "transport.mjs"),
      `import { writeFile } from "node:fs/promises";
export async function serve(app, options) {
  await writeFile(new URL("./result.json", import.meta.url), JSON.stringify({
    baseUrl: options.baseUrl,
    allowedHosts: options.allowedHosts,
    assetsRoot: options.assets.root,
    exclusions: Object.fromEntries(${JSON.stringify([...privatePaths, ...publicPaths])}.map(pathname => [pathname, options.assets.exclude?.(pathname)])),
  }));
  return { url: "http://127.0.0.1" };
}`,
    );
    await fs.writeFile(path.join(output, "app.mjs"), "export default {};\n");
    const transpile = (source: string) =>
      ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
    await fs.writeFile(path.join(output, "env.mjs"), transpile(files["src/auth/env.ts"]));
    const source = files["server.ts"]
      .replace(/(["'])@askrjs\/node\1/, '"./transport.mjs"')
      .replace(/(["'])virtual:askr-server\1/, '"./app.mjs"')
      .replace('"./src/auth/env"', '"./env.mjs"');
    await fs.writeFile(path.join(output, "server.mjs"), transpile(source));
    await execFileAsync(process.execPath, [path.join(output, "server.mjs")], {
      env: { ...process.env, APP_ORIGIN: "https://app.example:8443", PORT: "0" },
    });
    const options = JSON.parse(await fs.readFile(path.join(output, "result.json"), "utf8"));
    expect(options.baseUrl).toBe("https://app.example:8443");
    expect(options.allowedHosts).toEqual(["app.example:8443"]);
    expect(await fs.realpath(options.assetsRoot)).toBe(await fs.realpath(path.join(root, "dist")));
    for (const pathname of privatePaths) {
      expect(options.exclusions[pathname], pathname).toBe(true);
    }
    for (const pathname of publicPaths) {
      expect(options.exclusions[pathname], pathname).toBe(false);
    }
  },
);

test("adds auth to starter files that have a byte-order mark, and keeps it", async () => {
  const root = await scaffold();
  const marked = ["package.json", "tsconfig.json", "vite.config.ts", ".askr/blueprint.json"];
  for (const file of marked) {
    const target = path.join(root, file);
    await fs.writeFile(target, `\uFEFF${await fs.readFile(target, "utf8")}`);
  }
  const add = async (provider: string) => {
    const output = capture();
    const args = ["auth", provider, "--cwd", root, "--origin", "https://app.example"];
    expect(await runAddCli(args, output.io)).toBe(0);
    expect(output.errors).toEqual([]);
  };
  await add("google");
  // A second provider reads the configuration that the first one wrote.
  const state = path.join(root, ".askr/auth.json");
  await fs.writeFile(state, `\uFEFF${await fs.readFile(state, "utf8")}`);
  await add("apple");
  for (const file of [...marked, ".askr/auth.json"]) {
    expect((await fs.readFile(path.join(root, file), "utf8")).startsWith("\uFEFF"), file).toBe(
      true,
    );
  }
});

async function editManifest(root: string, edit: (manifest: any) => void): Promise<void> {
  const file = path.join(root, "package.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  edit(manifest);
  await fs.writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

const addGoogle = ["auth", "google", "--origin", "https://app.example", "--cwd"];

test.each(["ssr", "full-stack", "spa", "startkit"])(
  "adds auth to a %s project whose versions differ from this starter's, and keeps them",
  async (template) => {
    const root = await scaffold(template);
    await editManifest(root, (manifest) => {
      manifest.dependencies["@askrjs/askr"] = "^0.8.3";
      manifest.dependencies["@askrjs/themes"] = "0.7.1";
      manifest.dependencies.zod = "^4.0.0";
      manifest.devDependencies["vite-plus"] = "1.9.0";
      manifest.scripts.lint = "vp lint";
      delete manifest.packageManager;
    });
    const output = capture();
    expect(await runAddCli([...addGoogle, root], output.io)).toBe(0);
    expect(output.errors).toEqual([]);
    const manifest = JSON.parse((await contents(root))["package.json"]);
    expect(manifest.dependencies).toMatchObject({
      "@askrjs/askr": "^0.8.3",
      "@askrjs/themes": "0.7.1",
      zod: "^4.0.0",
    });
    for (const name of ["@askrjs/auth", "@askrjs/node", "@askrjs/server"])
      expect(manifest.dependencies[name], name).toEqual(expect.any(String));
    expect(manifest.devDependencies["vite-plus"]).toBe("1.9.0");
    expect(manifest.scripts.lint).toBe("vp lint");
    expect(manifest.scripts.preview).toBe("node dist/server/server.js");
  },
);

test("keeps the range of an auth package that the project already depends on", async () => {
  const root = await scaffold("startkit");
  await editManifest(root, (manifest) => {
    manifest.dependencies["@askrjs/auth"] = "0.8.2";
  });
  expect(await runAddCli([...addGoogle, root], capture().io)).toBe(0);
  const manifest = JSON.parse((await contents(root))["package.json"]);
  expect(manifest.dependencies["@askrjs/auth"]).toBe("0.8.2");
});

test.each(["build", "preview"])("refuses to replace a custom %s script", async (script) => {
  const root = await scaffold("spa");
  await editManifest(root, (manifest) => {
    manifest.scripts[script] = "node my-own.js";
  });
  const before = await contents(root);
  const output = capture();
  expect(await runAddCli([...addGoogle, root], output.io)).toBe(1);
  expect(output.errors.join("\n")).toContain("package.json");
  expect(output.errors.join("\n")).toContain(script);
  expect(await contents(root)).toEqual(before);
});

test.each([
  [
    "src/features/session.ts",
    'import { getSessionEmail } from "../lib/mock-data";\nexport const who = getSessionEmail();\n',
    "getSessionEmail",
  ],
  [
    "src/features/session.ts",
    'import { signIn as enter } from "../lib/mock-data.js";\nexport { enter };\n',
    "signIn",
  ],
  [
    "src/session.tsx",
    'import * as data from "./lib/mock-data";\nexport const out = () => data.signOut();\n',
    "signOut",
  ],
  [
    "tests/session.test.ts",
    'const { isAuthenticated } = await import("../src/lib/mock-data");\nisAuthenticated();\n',
    "isAuthenticated",
  ],
  [
    "src/features/coverage/who.ts",
    'import { getSessionEmail } from "../../lib/mock-data";\nexport const who = getSessionEmail();\n',
    "getSessionEmail",
  ],
  ["src/dist/who.ts", 'export { getSessionEmail } from "../lib/mock-data";\n', "getSessionEmail"],
  [
    "src/index-access.ts",
    'import * as data from "./lib/mock-data";\nexport const who = data["getSessionEmail"]();\n',
    "getSessionEmail",
  ],
  [
    "src/computed.ts",
    'import * as data from "./lib/mock-data";\nexport const call = (key: keyof typeof data) => data[key];\n',
    "could not determine",
  ],
  [
    "src/re-export.ts",
    'import * as data from "./lib/mock-data";\nexport { data };\n',
    "could not determine",
  ],
  [
    "src/passed.ts",
    'import * as data from "./lib/mock-data";\nexport const all = Object.values(data);\n',
    "could not determine",
  ],
  [
    "src/subpath.ts",
    'import { getSessionEmail } from "#lib/mock-data";\nexport const who = getSessionEmail();\n',
    "getSessionEmail",
  ],
  [
    "src/type-query.ts",
    'export type SignIn = typeof import("./lib/mock-data").signIn;\n',
    "signIn",
  ],
  [
    "tests/mocked.test.ts",
    'import { vi } from "vite-plus/test";\nvi.mock("../src/lib/mock-data");\n',
    "could not determine",
  ],
  ["src/lazy.ts", 'export const data = import("./lib/mock-data");\n', "could not determine"],
  [
    "src/exported.ts",
    'export const data = await import("./lib/mock-data");\n',
    "could not determine",
  ],
  [
    "tests/import-mock.test.ts",
    'import { vi } from "vite-plus/test";\nconst data = await vi.importMock("../src/lib/mock-data");\ndata.signIn();\n',
    "could not determine",
  ],
  [
    "tests/spy.test.ts",
    'import { vi } from "vite-plus/test";\nconst data = await import("../src/lib/mock-data");\nvi.spyOn(data, "signIn");\n',
    "signIn",
  ],
  [
    "tests/partial.test.ts",
    'import { vi } from "vite-plus/test";\nvi.mock("../src/lib/mock-data", async (original) => ({ ...(await original()) }));\n',
    "could not determine",
  ],
  ["src/required.ts", 'export const data = require("./lib/mock-data");\n', "could not determine"],
  ["src/data.ts", 'export * from "./lib/mock-data";\n', "signIn"],
  ["src/alias.ts", 'export { signIn } from "@/lib/mock-data";\n', "signIn"],
])("writes nothing when %s still uses a removed mock-data export", async (file, source, name) => {
  const root = await scaffold("startkit");
  await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await fs.writeFile(path.join(root, file), source);
  const before = await contents(root);
  const output = capture();
  expect(await runAddCli([...addGoogle, root], output.io)).toBe(1);
  expect(output.errors.join("\n")).toContain(file);
  expect(output.errors.join("\n")).toContain(name);
  expect(await contents(root)).toEqual(before);
});

test("removes the demo session when other files only use mock-data exports that stay", async () => {
  const root = await scaffold("startkit");
  await fs.writeFile(
    path.join(root, "src/own.ts"),
    'import * as data from "./lib/mock-data";\nimport { appearanceMode } from "./lib/mock-data";\n// signIn is gone\nexport const mode = [data.appearanceMode(), appearanceMode()];\n',
  );
  await fs.writeFile(
    path.join(root, "src/kept.ts"),
    'import * as data from "./lib/mock-data";\nexport const mode: data.AppearanceMode = data["appearanceMode"]();\nexport type Next = typeof import("./lib/mock-data").nextAppearance;\nexport const lazy = async () => {\n  const { appearanceMode } = await import("./lib/mock-data");\n  return appearanceMode();\n};\n',
  );
  for (const directory of ["build", "coverage", "dist"]) {
    await fs.mkdir(path.join(root, directory));
    await fs.writeFile(
      path.join(root, directory, "out.js"),
      'import { signIn } from "../src/lib/mock-data";\n',
    );
  }
  await fs.mkdir(path.join(root, "node_modules/x"), { recursive: true });
  await fs.writeFile(
    path.join(root, "node_modules/x/index.ts"),
    'import { signIn } from "../../src/lib/mock-data";\n',
  );
  const output = capture();
  expect(await runAddCli([...addGoogle, root], output.io)).toBe(0);
  expect(output.errors).toEqual([]);
});

test("adds auth when package.json maps a name of its own to mock-data", async () => {
  const root = await scaffold("startkit");
  await editManifest(root, (manifest) => {
    manifest.imports = { "#session": "./src/lib/mock-data.ts" };
  });
  await fs.writeFile(path.join(root, "src/own.ts"), 'export { signIn } from "#session";\n');
  const output = capture();
  expect(await runAddCli([...addGoogle, root], output.io)).toBe(1);
  expect(output.errors.join("\n")).toContain("src/own.ts");
});

test("keeps the indentation of package.json", async () => {
  const root = await scaffold("spa");
  const file = path.join(root, "package.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, `${JSON.stringify(manifest, null, "\t")}\n`);
  expect(await runAddCli([...addGoogle, root], capture().io)).toBe(0);
  const written = await fs.readFile(file, "utf8");
  expect(written).toBe(`${JSON.stringify(JSON.parse(written), null, "\t")}\n`);
});

test.each([
  ["0.5.2", "0.5"],
  ["~0.5.2", "~0.5"],
  ["^0.5.2 || ^0.8.0", "^0.5 || ^0.8"],
  [">=0.5.2", ">=0.5"],
])("gives the added packages every patch release of the askr range %s", async (askr, added) => {
  const root = await scaffold("spa");
  await editManifest(root, (manifest) => {
    manifest.dependencies["@askrjs/askr"] = askr;
  });
  expect(await runAddCli([...addGoogle, root], capture().io)).toBe(0);
  const { dependencies } = JSON.parse((await contents(root))["package.json"]);
  expect(dependencies).toMatchObject({
    "@askrjs/askr": askr,
    "@askrjs/auth": added,
    "@askrjs/node": added,
    "@askrjs/server": added,
  });
});

test("adds auth when tests name mock-data or use only exports that stay", async () => {
  const root = await scaffold("startkit");
  await fs.writeFile(
    path.join(root, "tests/own.test.ts"),
    `import { describe, expect, it, vi } from "vite-plus/test";

describe("src/lib/mock-data", () => {
  it("../src/lib/mock-data", async () => {
    const data = await import("../src/lib/mock-data");
    vi.spyOn(data, "getDashboardData");
    expect(data.nextAppearance).toBeDefined();
  });
  it("uses the same name for something else", () => {
    const data = [1];
    expect(data).toHaveLength(1);
  });
});
`,
  );
  const output = capture();
  expect(await runAddCli([...addGoogle, root], output.io)).toBe(0);
  expect(output.errors).toEqual([]);
});

test.each([">=0.8.0 <0.8.5", ">0.7.5", "<=0.8.2", ">=0.5.2 <0.6.0"])(
  "copies the bounded askr range %s unchanged to the added packages",
  async (askr) => {
    const root = await scaffold("spa");
    await editManifest(root, (manifest) => {
      manifest.dependencies["@askrjs/askr"] = askr;
    });
    expect(await runAddCli([...addGoogle, root], capture().io)).toBe(0);
    const { dependencies } = JSON.parse((await contents(root))["package.json"]);
    expect(dependencies["@askrjs/node"]).toBe(askr);
  },
);
