import fs from "node:fs/promises";
import path from "node:path";
import { keepLineEndings, type FileChange } from "../file-changes";
import { findTemplateDir } from "../template-path";
import { findExportUse, removedExports } from "./export-use";

const PROVIDERS = ["auth0", "microsoft", "google", "apple"] as const;
type Provider = (typeof PROVIDERS)[number];
const AUTH_TEMPLATES = ["ssr", "spa", "startkit", "full-stack"] as const;
type Template = (typeof AUTH_TEMPLATES)[number];

export function providerAuthTemplate(value: unknown): Template {
  const template = AUTH_TEMPLATES.find((name) => name === value);
  if (!template) {
    throw new Error(
      `Provider auth requires a session server. Choose one of ${AUTH_TEMPLATES.join(", ")}.`,
    );
  }
  return template;
}

const providerNames: Record<Provider, string> = {
  auth0: "Auth0",
  microsoft: "Microsoft",
  google: "Google",
  apple: "Apple",
};
const environmentNames: Record<Provider, readonly string[]> = {
  auth0: ["AUTH0_DOMAIN", "AUTH0_CLIENT_ID", "AUTH0_CLIENT_SECRET"],
  microsoft: ["MICROSOFT_TENANT_ID", "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"],
  google: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  apple: ["APPLE_SERVICES_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY_PATH"],
};

interface AuthState {
  readonly schemaVersion: 1;
  readonly template: Template;
  readonly providers: readonly Provider[];
  readonly origins: readonly string[];
}

export function providerAuthSelection(
  provider: string,
  values: readonly string[],
): {
  readonly provider: Provider;
  readonly origins: readonly string[];
} {
  if (!PROVIDERS.includes(provider as Provider)) {
    throw new Error("Unknown auth provider; choose auth0, microsoft, google, or apple.");
  }
  if (values.length === 0)
    throw new Error("Provider auth requires an explicit --origin https://app.example.");
  const origins = values.map((value) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error("Each --origin must be an exact HTTPS application origin.");
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      value.trim() !== value ||
      /[\\\s]/.test(value)
    ) {
      throw new Error(
        "Each --origin must be an exact HTTPS application origin without credentials, paths, queries or fragments.",
      );
    }
    return url.origin;
  });
  return { provider: provider as Provider, origins: [...new Set(origins)].sort() };
}

async function readOwned(root: string, relative: string): Promise<string | null> {
  const parts = relative.split("/");
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
    if (stat.isSymbolicLink())
      throw new Error(`Refusing symbolic link in owned auth output: ${relative}`);
    if (index !== parts.length - 1 && !stat.isDirectory())
      throw new Error(`Auth output parent is not a directory: ${relative}`);
    if (index === parts.length - 1 && !stat.isFile())
      throw new Error(`Auth output is not a regular file: ${relative}`);
  }
  return fs.readFile(current, "utf8");
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Some editors save one. It is not part of the content, but the file keeps it. */
function byteOrderMark(content: string | null): string {
  return content?.startsWith("\uFEFF") ? "\uFEFF" : "";
}

/** A checkout may convert line endings, which changes nothing about a file. */
function lines(content: string): string {
  return content.replace(/\r\n/g, "\n");
}

function readState(value: string, template: Template): AuthState {
  const parsed: unknown = JSON.parse(value.slice(byteOrderMark(value).length));
  if (
    !object(parsed) ||
    Object.keys(parsed).sort().join(",") !== "origins,providers,schemaVersion,template" ||
    parsed.schemaVersion !== 1 ||
    parsed.template !== template ||
    !Array.isArray(parsed.providers) ||
    !Array.isArray(parsed.origins) ||
    parsed.providers.length === 0 ||
    parsed.providers.some(
      (provider) => typeof provider !== "string" || !PROVIDERS.includes(provider as Provider),
    ) ||
    parsed.origins.some((origin) => typeof origin !== "string")
  ) {
    throw new Error(
      "The owned .askr/auth.json configuration changed; review it before adding auth.",
    );
  }
  const providers = parsed.providers as Provider[];
  const origins = providerAuthSelection(providers[0], parsed.origins as string[]).origins;
  if (
    JSON.stringify(providers) !== JSON.stringify([...new Set(providers)].sort()) ||
    JSON.stringify(parsed.origins) !== JSON.stringify(origins)
  )
    throw new Error("The owned auth configuration is not canonical; review it before adding auth.");
  return { schemaVersion: 1, template, providers, origins };
}

/** The indentation of a JSON file, to write it back as it was. */
function indentation(json: string): string {
  return /^([ \t]+)"/m.exec(json)?.[1] ?? "  ";
}

/**
 * The range for a package released with `@askrjs/askr`. Patch releases are not
 * shared between them, so it names no patch version.
 */
function siblingRange(range: string): string {
  // A path, tag or address is not a version range. Without its patch version, an
  // upper bound or a bare `>` would exclude releases that the range allows.
  if (/[:/<]|>(?!=)/.test(range)) return range;
  return range.replace(/(\d+\.\d+)\.\d+(?![\w.-])/g, "$1");
}

function providerFile(provider: Provider): string {
  const name = providerNames[provider];
  const fields: Record<Provider, readonly [string, string][]> = {
    auth0: [
      ["domain", "AUTH0_DOMAIN"],
      ["clientId", "AUTH0_CLIENT_ID"],
      ["clientSecret", "AUTH0_CLIENT_SECRET"],
    ],
    microsoft: [
      ["tenantId", "MICROSOFT_TENANT_ID"],
      ["clientId", "MICROSOFT_CLIENT_ID"],
      ["clientSecret", "MICROSOFT_CLIENT_SECRET"],
    ],
    google: [
      ["clientId", "GOOGLE_CLIENT_ID"],
      ["clientSecret", "GOOGLE_CLIENT_SECRET"],
    ],
    apple: [
      ["servicesId", "APPLE_SERVICES_ID"],
      ["teamId", "APPLE_TEAM_ID"],
      ["keyId", "APPLE_KEY_ID"],
    ],
  };
  return [
    ...(provider === "apple"
      ? [
          'import { createPrivateKey } from "node:crypto";',
          'import { readFileSync } from "node:fs";',
        ]
      : []),
    `import { create${name}Provider } from "@askrjs/auth/providers/${provider}";`,
    'import { requiredEnv } from "../env";',
    "",
    `export function ${provider}Provider() {`,
    `  return create${name}Provider({`,
    `    id: "${provider}",`,
    ...fields[provider].map(
      ([field, environment]) => `    ${field}: requiredEnv("${environment}"),`,
    ),
    ...(provider === "apple"
      ? [
          '    privateKey: createPrivateKey(readFileSync(requiredEnv("APPLE_PRIVATE_KEY_PATH"))).export({ format: "jwk" }),',
        ]
      : [
          "    // Identity sign-in only. Add explicit API resources/scopes before calling ctx.auth.token().",
          "    resources: [],",
        ]),
    "  });",
    "}",
    "",
  ].join("\n");
}

function withProviderOrigin(content: string): string {
  if (content.split("const port =").length !== 2 || content.split("  port,").length !== 2)
    throw new Error("The owned server template requires explicit provider origin wiring.");
  return (
    'import { requiredEnv } from "./src/auth/env";\n' +
    content
      .replace("const port =", 'const origin = requiredEnv("APP_ORIGIN");\nconst port =')
      .replace("  port,", "  port,\n  baseUrl: origin,\n  allowedHosts: [new URL(origin).host],")
  );
}

function generated(state: AuthState): Record<string, string> {
  return {
    ...Object.fromEntries(
      state.providers.map((provider) => [
        `src/auth/providers/${provider}.ts`,
        providerFile(provider),
      ]),
    ),
    "src/auth/env.ts": [
      "// Server-only: the CLI writes environment names, never credential values.",
      "export function requiredEnv(name: string): string {",
      "  const value = process.env[name];",
      "  if (!value) throw new Error(`Configure the server environment variable ${name}.`);",
      "  return value;",
      "}",
      "",
    ].join("\n"),
    "src/auth/server.ts": [
      'import type { ProviderSessionOptions } from "@askrjs/auth/server";',
      'import { requiredEnv } from "./env";',
      ...state.providers.map(
        (provider) => `import { ${provider}Provider } from "./providers/${provider}";`,
      ),
      "",
      "// Default authority is single-process. Use a shared CAS/lock store before deploying multiple workers.",
      "export function providerAuth(): ProviderSessionOptions {",
      "  return {",
      '    origin: requiredEnv("APP_ORIGIN"),',
      `    providers: [${state.providers.map((provider) => `${provider}Provider()`).join(", ")}],`,
      '    session: { secrets: [requiredEnv("AUTH_SESSION_SECRET")] },',
      '    postLogoutRedirects: ["/"],',
      "  };",
      "}",
      "",
    ].join("\n"),
    "src/auth/client.ts": [
      'import { createSessionAuth } from "@askrjs/askr/router";',
      "",
      'export const sessionAuth = createSessionAuth({ loginPath: "/login" });',
      "",
    ].join("\n"),
    "src/auth/login.tsx": [
      'import { currentRoute } from "@askrjs/askr/router";',
      'import { sessionAuth } from "./client";',
      "",
      "function returnTo(): string {",
      '  const value = currentRoute().query.get("next");',
      '  return value && value.startsWith("/") && !value.startsWith("//") && !/[\\\\\\s]/.test(value) ? value : "/";',
      "}",
      "",
      "export default function ProviderLoginPage() {",
      "  return <section><h1>Sign in</h1><p>Continue through your configured provider.</p><ul>",
      ...state.providers.map(
        (provider) =>
          `    <li><a href={sessionAuth.loginHref("${provider}", { returnTo: returnTo() })}>Continue with ${providerNames[provider]}</a></li>`,
      ),
      "  </ul></section>;",
      "}",
      "",
      "export function ProviderLogoutButton() {",
      '  return <button type="button" onClick={async () => { await sessionAuth.logout(); window.location.assign("/login"); }}>Sign out</button>;',
      "}",
      "",
    ].join("\n"),
  };
}

type Edit = readonly [pattern: string | RegExp, replacement: string];

// An edit that finds nothing would leave the starter half wired, so it fails.
function applyEdits(relative: string, content: string, edits: readonly Edit[]): string {
  return edits.reduce((result, [pattern, replacement]) => {
    const found =
      typeof pattern === "string" ? result.includes(pattern) : result.search(pattern) !== -1;
    if (!found)
      throw new Error(
        `Cannot wire auth into ${relative}: expected to find ${pattern}. Nothing was written.`,
      );
    return result.replace(pattern, () => replacement);
  }, content);
}

export async function planProviderAuth(
  root: string,
  provider: string,
  origins: readonly string[],
): Promise<{
  readonly changes: readonly FileChange[];
  readonly messages: readonly string[];
}> {
  const selected = providerAuthSelection(provider, origins);
  if ((await fs.lstat(root)).isSymbolicLink())
    throw new Error("Refusing a symbolic link project root for auth generation.");
  const blueprintText = await readOwned(root, ".askr/blueprint.json");
  if (!blueprintText)
    throw new Error(
      "Provider auth supports known `askr create` starters; review custom project wiring manually.",
    );
  const blueprint: unknown = JSON.parse(blueprintText.slice(byteOrderMark(blueprintText).length));
  if (!object(blueprint) || typeof blueprint.appName !== "string") {
    throw new Error("Provider auth requires a valid Askr project blueprint.");
  }
  const template = providerAuthTemplate(blueprint.template);
  const stateText = await readOwned(root, ".askr/auth.json");
  const previous = stateText === null ? null : readState(stateText, template);
  const state: AuthState = {
    schemaVersion: 1,
    template,
    providers: [...new Set([...(previous?.providers ?? []), selected.provider])].sort(),
    origins: [...new Set([...(previous?.origins ?? []), ...selected.origins])].sort(),
  };
  const changes: FileChange[] = [];
  const append = async (relative: string, content: string) => {
    const current = await readOwned(root, relative);
    const next = keepLineEndings(content, current);
    if (current !== next)
      changes.push({
        filePath: path.join(root, relative),
        content: next,
        expectedContent: current,
      });
  };
  const before = previous ? generated(previous) : {};
  for (const [relative, content] of Object.entries(generated(state))) {
    const current = await readOwned(root, relative);
    if ((current === null ? null : lines(current)) !== (before[relative] ?? null))
      throw new Error(
        `Generated auth file changed or is not owned: ${relative}. Review custom wiring before adding auth.`,
      );
    await append(relative, content);
  }
  if (!previous) {
    const templateDir = await findTemplateDir(template);
    const original = async (relative: string) =>
      lines(await fs.readFile(path.join(templateDir, relative), "utf8")).replace(
        /\{\{\s*appName\s*\}\}/g,
        blueprint.appName as string,
      );
    const replace = async (relative: string, transform: (content: string) => string) => {
      const current = await readOwned(root, relative);
      const expected = await original(relative);
      const mark = byteOrderMark(current);
      if (current === null || lines(current.slice(mark.length)) !== expected)
        throw new Error(
          `Starter file changed: ${relative}. Review custom wiring before adding auth.`,
        );
      await append(relative, mark + transform(expected));
    };
    // Versions move with CLI releases and dependency updates, so the manifest is
    // edited in place. Only the scripts that are replaced must be the starter's.
    const wireManifest = async (current: string | null, starter: string) => {
      const mark = byteOrderMark(current);
      const manifest: unknown = current === null ? null : JSON.parse(current.slice(mark.length));
      if (
        !object(manifest) ||
        !object(manifest.dependencies) ||
        typeof manifest.dependencies["@askrjs/askr"] !== "string"
      )
        throw new Error(
          "Cannot wire auth into package.json: expected @askrjs/askr in dependencies. Nothing was written.",
        );
      const dependencies = manifest.dependencies;
      const range = dependencies["@askrjs/askr"] as string;
      for (const name of ["@askrjs/auth", "@askrjs/node", "@askrjs/server"])
        dependencies[name] ??= siblingRange(range);
      const scripts = object(manifest.scripts) ? manifest.scripts : {};
      const starterScripts = JSON.parse(starter).scripts;
      for (const [name, command] of [
        ["build", "vp build && vp build --ssr server.ts --outDir dist/server"],
        ["preview", "node dist/server/server.js"],
      ]) {
        if (![undefined, command, starterScripts[name]].includes(scripts[name] as string))
          throw new Error(
            `Cannot wire auth into package.json: its "${name}" script was changed and would be replaced with "${command}". Restore the starter's script or wire auth by hand. Nothing was written.`,
          );
        scripts[name] = command;
      }
      manifest.scripts = scripts;
      const indent = indentation(current!.slice(mark.length));
      await append("package.json", `${mark}${JSON.stringify(manifest, null, indent)}\n`);
    };
    const routeFile =
      template === "spa"
        ? "src/pages/_routes.tsx"
        : template === "startkit"
          ? "src/router.tsx"
          : "src/routes.tsx";
    if (template === "startkit") {
      await replace(
        "src/routes/auth-config.ts",
        () => 'export { sessionAuth as routeAuth } from "../auth/client";\n',
      );
      await replace(routeFile, (content) =>
        applyEdits(routeFile, content, [
          ["import { routeAuth }", "import { sessionAuth }"],
          [/(["'])\.\/routes\/auth-config\1/, '"./auth/client"'],
          ["auth: routeAuth", "auth: sessionAuth"],
        ]),
      );
      await replace(
        "src/pages/auth/login.tsx",
        () => 'export { default } from "../../auth/login";\n',
      );
      await replace("src/components/app-header.tsx", (content) =>
        applyEdits("src/components/app-header.tsx", content, [
          [
            /import \{ signOut \} from ["']\.\.\/lib\/mock-data["'];/,
            'import { sessionAuth } from "../auth/client";',
          ],
          ["onSelect={() => {", "onSelect={async () => {"],
          ["signOut();", "await sessionAuth.logout();"],
          [
            "Session state is now cleared from local storage.",
            "The server session is now signed out.",
          ],
        ]),
      );
      let removed: string[] = [];
      await replace("src/lib/mock-data.ts", (content) => {
        const edited = applyEdits("src/lib/mock-data.ts", content, [
          [/const sessionStorageKey = ["']startkit:session["'];\n/, ""],
          [/let sessionEmail: string \| null = null;\n/, ""],
          [/\s+sessionEmail = readStorage\(sessionStorageKey\) \?\? sessionEmail;\n/, "\n"],
          [
            /export function isAuthenticated\(\): boolean \{[\s\S]*?(?=export async function getDashboardData)/,
            "",
          ],
          ["  signOut();\n", ""],
        ]);
        removed = removedExports("mock-data.ts", content, edited);
        return edited;
      });
      await replace("tests/resources.test.ts", (content) =>
        applyEdits("tests/resources.test.ts", content, [
          ["  isAuthenticated,\n", ""],
          ["  signIn,\n", ""],
          ["  signOut,\n", ""],
          [/\n {2}it\(["']should sign in and sign out session state["'],[\s\S]*?\n {2}\}\);\n/, ""],
        ]),
      );
      // Every file that this command rewrites no longer needs what it removes.
      const rewritten = new Set(
        changes.map((change) => path.relative(root, change.filePath).split(path.sep).join("/")),
      );
      const use = await findExportUse(root, "src/lib/mock-data", removed, rewritten);
      if (use)
        throw new Error(
          `Cannot wire auth: ${
            use.name
              ? `${use.file} still uses ${use.name} from src/lib/mock-data.ts, which this command removes with the demo session. Stop using it there`
              : `could not determine what ${use.file} uses from src/lib/mock-data.ts, and this command removes the demo session exports there. Import what it needs by name, or remove that use`
          }, then run the same command again. Nothing was written.`,
        );
    } else if (template === "spa") {
      await replace(
        routeFile,
        (content) =>
          'import { requireAnonymous, requireUser } from "@askrjs/auth";\nimport { sessionAuth } from "../auth/client";\n' +
          applyEdits(routeFile, content, [
            [
              "group({ layout: AuthLayout }",
              "group({ layout: AuthLayout, auth: requireAnonymous() }",
            ],
            ["group({ layout: AppLayout }", "group({ layout: AppLayout, auth: requireUser() }"],
            [/\n\}\);\s*$/, "\n}, { auth: sessionAuth });\n"],
          ]),
      );
      await replace(
        "src/pages/auth/login.tsx",
        () => 'export { default } from "../../auth/login";\n',
      );
      await replace(
        "src/pages/app/_layout.tsx",
        (content) =>
          'import { ProviderLogoutButton } from "../../auth/login";\n' +
          applyEdits("src/pages/app/_layout.tsx", content, [
            [/<NavLink href="\/" match="exact">[\s\S]*?<\/NavLink>/, "<ProviderLogoutButton />"],
            [/\bLogOutIcon,\s*/, ""],
          ]),
      );
    } else {
      const authImports =
        template === "full-stack"
          ? 'import { requireAnonymous, requireUser } from "@askrjs/auth";\n'
          : 'import { requireAnonymous } from "@askrjs/auth";\n';
      const edits: Edit[] = [
        [
          "createRouteRegistry(() => {",
          'createRouteRegistry(() => {\n  route("/login", ProviderLoginPage, { auth: requireAnonymous() });',
        ],
        [/\n\}\);\s*$/, "\n}, { auth: sessionAuth });\n"],
      ];
      if (template === "full-stack")
        edits.push([
          "group({ layout: AppLayout }",
          "group({ layout: AppLayout, auth: requireUser() }",
        ]);
      await replace(
        routeFile,
        (content) =>
          authImports +
          'import { sessionAuth } from "./auth/client";\nimport ProviderLoginPage from "./auth/login";\n' +
          applyEdits(routeFile, content, edits),
      );
    }
    const serverFile = template === "full-stack" ? "src/server/app.ts" : "src/entry-server.tsx";
    if (template === "full-stack") {
      await replace(serverFile, (content) =>
        applyEdits(serverFile, content, [
          [
            'import { createAuth } from "@askrjs/auth";',
            'import { providerAuth } from "../auth/server";',
          ],
          ['  const development = process.env.NODE_ENV !== "production";\n', ""],
          [/        if \(development\) \{[\s\S]*?\n        \}\n/, ""],
          [
            /    auth: \{\n      resolver: createAuth\(\{[\s\S]*?\n    \},/,
            "    auth: providerAuth(),",
          ],
          ['ctx.auth.session?.id ?? "anonymous"', 'ctx.auth.principal?.id ?? "anonymous"'],
        ]),
      );
      await replace(
        "src/pages/home.tsx",
        (content) =>
          'import { ProviderLogoutButton } from "../auth/login";\n' +
          applyEdits("src/pages/home.tsx", content, [
            [
              /      <form method="post" action="\/api\/session">[\s\S]*?      <\/form>/,
              "      <ProviderLogoutButton />",
            ],
          ]),
      );
    } else if (template === "ssr") {
      await replace(
        serverFile,
        (content) =>
          'import { providerAuth } from "./auth/server";\n' +
          applyEdits(serverFile, content, [
            ["  pages: pageRegistry,", "  pages: pageRegistry,\n  auth: providerAuth(),"],
          ]),
      );
    } else {
      if (
        (await readOwned(root, serverFile)) !== null ||
        (await readOwned(root, "server.ts")) !== null
      )
        throw new Error("A custom starter server already exists; review auth wiring manually.");
      await append(
        serverFile,
        `import { createAskrApp } from "@askrjs/server/askr";\nimport { pageRegistry } from "${template === "spa" ? "./pages/_routes" : "./router"}";\nimport { providerAuth } from "./auth/server";\n\nconst app = createAskrApp({ name: ${JSON.stringify(blueprint.appName)}, version: "0.1.0", dependencies: undefined, pages: pageRegistry, auth: providerAuth() });\nexport { app };\nexport default app;\n`,
      );
      await append(
        "server.ts",
        withProviderOrigin(
          lines(await fs.readFile(path.join(await findTemplateDir("ssr"), "server.ts"), "utf8")),
        ),
      );
      const hydration =
        "if (root.hasChildNodes()) {\n  await hydrateSPA({ root, registry: pageRegistry });\n} else {\n  await createSPA({ root, registry: pageRegistry });\n}";
      await replace("src/main.tsx", (content) =>
        applyEdits("src/main.tsx", content, [
          ["import { createSPA }", "import { createSPA, hydrateSPA }"],
          template === "spa"
            ? [
                /await createSPA\(\{\s*root: document\.getElementById\(["']app["']\)!?,\s*registry: pageRegistry,?\s*\}\);/,
                `const root = document.getElementById("app");\nif (!root) throw new Error("Missing #app root element.");\n\n${hydration}`,
              ]
            : ["await createSPA({ root, registry: pageRegistry });", hydration],
        ]),
      );
      await replace("index.html", (content) =>
        applyEdits("index.html", content, [
          ["</head>", "  <!--askr-head-->\n  </head>"],
          ['<div id="app"></div>', '<div id="app"><!--askr-app--></div>'],
        ]),
      );
      await replace(
        "vite.config.ts",
        (content) =>
          'import { askrServer } from "@askrjs/vite/server";\n' +
          applyEdits("vite.config.ts", content, [
            [
              "plugins: [askr()]",
              'plugins: [askr(), askrServer({ entry: "./src/entry-server.tsx" })]',
            ],
            ["build: {", "build: {\n    manifest: true,"],
          ]),
      );
    }
    if (template === "ssr" || template === "full-stack") {
      await replace("server.ts", withProviderOrigin);
    }
    await replace("tsconfig.json", (content) => {
      const config = JSON.parse(content);
      if (config.compilerOptions.types.includes("node")) return content;
      config.compilerOptions.types.push("node");
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    await wireManifest(await readOwned(root, "package.json"), await original("package.json"));
  }
  const environmentFile = ".env.example";
  const environment = (await readOwned(root, environmentFile)) ?? "";
  const names = [
    "APP_ORIGIN",
    "AUTH_SESSION_SECRET",
    ...state.providers.flatMap((value) => environmentNames[value]),
  ];
  const missing = names.filter((name) => !new RegExp(`^${name}=`, "m").test(environment));
  if (missing.length > 0)
    await append(
      environmentFile,
      `${environment}${environment && !environment.endsWith("\n") ? "\n" : ""}${missing.map((name) => `${name}=`).join("\n")}\n`,
    );
  await append(".askr/auth.json", `${byteOrderMark(stateText)}${JSON.stringify(state, null, 2)}\n`);
  const name = providerNames[selected.provider];
  const identityScopes =
    selected.provider === "apple"
      ? "openid email name"
      : selected.provider === "google"
        ? "openid profile email"
        : "openid profile email offline_access";
  return {
    changes,
    messages: [
      `Added ${name} confidential Web application auth. Configure server-only environment values; the CLI never reads .env or copies keys.`,
      ...selected.origins.flatMap((origin) => [
        `Callback: ${origin}/auth/callback/${selected.provider}`,
        `Logout: ${origin}/auth/logout (local application POST endpoint)`,
        `Post-logout return: ${origin}/`,
      ]),
      `Identity scopes: ${identityScopes}. API resources/scopes require explicit application configuration.`,
      "Set APP_ORIGIN to the deployed origin and AUTH_SESSION_SECRET to a cryptographically random base64url key containing at least 32 bytes. Keep provider secrets server-only.",
      ...(selected.provider === "google"
        ? [
            "Google: configure the consent screen, authorized redirect URI, and exact hosted-domain policy when needed.",
          ]
        : []),
      ...(selected.provider === "microsoft"
        ? [
            "Microsoft: register a tenant-specific confidential Web application using its tenant GUID; configure Graph/API permissions explicitly.",
          ]
        : []),
      ...(selected.provider === "apple"
        ? [
            "Apple: use a Services ID, register the HTTPS callback domain/URL, and supply a server-only .p8 path. Apple does not support a localhost callback; use an HTTPS development origin.",
          ]
        : []),
      ...(selected.provider === "auth0"
        ? [
            "Auth0: register a confidential Regular Web Application; configure callback/logout URLs and explicit audience/organization policy when needed.",
          ]
        : []),
      "Provider qualification uses simulated providers; live provider-console compatibility remains pending. Review generated files before deployment.",
    ],
  };
}
