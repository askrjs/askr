import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tsImport } from "tsx/esm/api";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { runCreateCli } from "../../src/bin/create";
import { runGenerateCli } from "../../src/bin/generate";
import { runOpenApiCli } from "../../src/bin/openapi";
import { expectClientToTypecheck, loadClient, type Files } from "../helpers/openapi-client";

// `askr openapi` writes what `askr generate` reads. These tests run both.
const cli = fileURLToPath(new URL("../../", import.meta.url));
const repository = join(cli, "../../");
const examples = join(repository, "examples");
const templates = join(cli, "templates");

// Every example and template that depends on `@askrjs/server` is covered. One
// without `src/api.ts` needs an entry below, or a place in this list.
const withoutDocument = new Set(["example mcp-server", "example ssr-only", "template ssr"]);

/** A module that exports the application of a project that has no `src/api.ts`. */
const applicationEntries: Record<string, (project: string) => string> = {
  "template full-stack": (project) => `
    import { createApp } from "${project}/src/server/app";
    import { createDependencies } from "${project}/src/server/dependencies";
    export default createApp(createDependencies());
  `,
  "example destroyer": (project) => `
    import { generateKeyPairSync } from "node:crypto";
    import { createJwtIssuer } from "@askrjs/auth/jwt";
    import { createApp } from "${project}/src/server/app";
    import { createDependencies } from "${project}/src/server/dependencies";
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const issuer = createJwtIssuer({
      privateKey: privateKey.export({ format: "jwk" }),
      kid: "openapi",
      issuer: "destroyer",
      audience: "destroyer-browser",
      ttlSeconds: 60,
    });
    export default createApp(createDependencies({ path: ":memory:" }), issuer);
  `,
  "example provider-auth": (project) => `
    import { randomBytes } from "node:crypto";
    import { createExampleApp } from "${project}/src/server/app";
    import { readProviderEnvironment } from "${project}/src/server/environment";
    const secret = () => randomBytes(32).toString("base64url");
    const environment = readProviderEnvironment({
      ASKR_PROVIDER: "google",
      ASKR_ORIGIN: "https://localhost",
      ASKR_SESSION_SECRETS: secret(),
      ASKR_ACTION_CSRF_SECRET: secret(),
      ASKR_TLS_CERT_PATH: "unused",
      ASKR_TLS_KEY_PATH: "unused",
      GOOGLE_CLIENT_ID: "unused",
      GOOGLE_CLIENT_SECRET: "unused",
    });
    export default (await createExampleApp(environment)).app;
  `,
};

type Manifest = { dependencies?: Record<string, string> };
async function serverProjects(kind: "example" | "template", parent: string) {
  const projects: { label: string; directory: string }[] = [];
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    const manifest = join(parent, entry.name, "package.json");
    if (!entry.isDirectory() || !existsSync(manifest)) continue;
    const { dependencies } = JSON.parse(await readFile(manifest, "utf8")) as Manifest;
    const label = `${kind} ${entry.name}`;
    if (dependencies?.["@askrjs/server"] && !withoutDocument.has(label))
      projects.push({ label, directory: join(parent, entry.name) });
  }
  return projects.sort((a, b) => a.label.localeCompare(b.label));
}

const projects = [
  ...(await serverProjects("example", examples)),
  ...(await serverProjects("template", templates)),
];

let root: string;
beforeAll(async () => {
  // Inside the package, so that a new project resolves the workspace packages.
  root = await mkdtemp(join(cli, ".openapi-generate-"));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function capture() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      log: (message: string) => void stdout.push(message),
      error: (message: string) => void stderr.push(message),
    },
  };
}

/** Runs both commands as a user would, and returns the client. */
async function clientFor(name: string, entry: string): Promise<Files> {
  const document = join(root, name, "openapi.yml");
  const output = join(root, name, "client");
  const openapi = capture();
  const exported = await runOpenApiCli(["--entry", entry, "--output", document], openapi.io);
  expect(openapi.stderr).toEqual([]);
  expect(exported).toBe(0);
  const generate = capture();
  const generated = await runGenerateCli([document, "-o", output, "--json"], generate.io);
  expect(generate.stderr).toEqual([]);
  expect(generated).toBe(0);
  // The one message allowed: sign-in and similar routes are not client calls.
  const { warnings = [] } = JSON.parse(generate.stdout[0]!);
  expect(warnings.length).toBeLessThanOrEqual(1);
  for (const warning of warnings) expect(warning).toMatch(/^Left out of the client[^\n]*redirect/);
  const files: Record<string, string> = {};
  for (const file of await readdir(output, { recursive: true }))
    if (file.endsWith(".ts") || file.endsWith(".json"))
      files[file] = await readFile(join(output, file), "utf8");
  return files as Files;
}

/** The module `askr openapi` reads, in an example or in a new project from a template. */
async function entryOf({ label, directory }: (typeof projects)[number]): Promise<string> {
  let project = directory;
  if (label.startsWith("template ")) {
    const template = label.slice("template ".length);
    project = join(root, `new-${template}`);
    const created = capture();
    const code = await runCreateCli(
      [template, "fixture", "--dir", project, "--no-install"],
      created.io,
    );
    expect(created.stderr).toEqual([]);
    expect(code).toBe(0);
  }
  if (existsSync(join(project, "src/api.ts"))) return join(project, "src/api.ts");
  const source = applicationEntries[label];
  if (!source)
    throw new Error(
      `The ${label} depends on @askrjs/server. Export its document from src/api.ts, ` +
        "or add an entry for it, or list it as one without a document.",
    );
  const entry = join(root, `${label.replace(" ", "-")}.entry.ts`);
  await writeFile(entry, source(project.replaceAll("\\", "/")));
  return entry;
}

const everyKeyword = `
import { schema as s } from "@askrjs/schema";
import { createApi } from "@askrjs/server/openapi";

const api = createApi({ info: { title: "Every keyword", version: "1" } });
const notes = {
  title: "Title",
  description: "Description",
  examples: ["example"],
  default: "default",
  deprecated: true,
};
const open = (name) => s.object({ [name]: s.string() }, { additionalProperties: true });
const formats = [
  "uuid",
  "email",
  "uri",
  "uri-reference",
  "date",
  "date-time",
  "byte",
  "binary",
] as const;
const bounds = { minimum: 0, maximum: 10, exclusiveMinimum: -1, exclusiveMaximum: 11 };
const Every = api.schema(
  "Every",
  s.object(
    {
      ...Object.fromEntries(formats.map((format) => [format, s.string({ format })])),
      text: s.string({ ...notes, minLength: 1, maxLength: 9, pattern: "^a\\\\-?" }),
      written: s.string({ writeOnly: true }),
      read: s.string({ readOnly: true }),
      number: s.number({ ...bounds, multipleOf: 0.5 }),
      integer: s.integer(bounds),
      boolean: s.boolean(),
      nothing: s.null(),
      array: s.array(s.string(), { minItems: 1, maxItems: 2, uniqueItems: true }),
      closed: s.object({ a: s.optional(s.string()) }, { minProperties: 0, maxProperties: 1 }),
      values: s.object({ a: s.string() }, { additionalProperties: s.integer() }),
      record: s.record(s.boolean()),
      enumeration: s.enum(["a", 1, true]),
      literal: s.literal("a"),
      nullLiteral: s.literal(null),
      nullable: s.nullable(s.string({ format: "date" })),
      one: s.oneOf(s.string(), s.integer()),
      any: s.anyOf(s.string(), s.boolean()),
      all: s.allOf(open("a"), open("b")),
      optional: s.optional(s.string()),
    },
    { description: "Every keyword" },
  ),
);

api
  .post("/every/{id}", (ctx) => ctx.ok({}))
  .operationId("every")
  .pathParam("id", s.string({ format: "uuid" }))
  .queryParam("at", s.string({ format: "date-time" }))
  .headerParam("X-From", s.string({ format: "uri-reference" }))
  .jsonBody(Every)
  .ok(Every)
  .badRequest();

const Base = api.schema("Base", s.object({ a: s.string() }));
const accept = (data) => ({ success: true as const, data });
api
  .get("/composed", (ctx) => ctx.ok({ all: { a: "a", b: "b" }, anything: [1], text: null }))
  .operationId("composed.get-all")
  .ok(
    s.object({
      all: s.allOf(Base, s.object({ b: s.string() })),
      anything: s.raw({}, accept),
      text: s.raw({ type: ["string", "null"], minLength: 1 }, accept),
    }),
  );

export default api;
`;

const relativeProblems = `
import { schema as s } from "@askrjs/schema";
import { createServerApp } from "@askrjs/server";
import { createApi } from "@askrjs/server/openapi";

const api = createApi({ info: { title: "Relative problems", version: "1" } });
api
  .get("/order", (ctx) =>
    ctx.problem(422, "Out of stock", {
      type: "../problems/stock",
      instance: ctx.query.get("reference") ?? undefined,
      extensions: { available: 3 },
    }),
  )
  .operationId("order")
  .queryParam("reference", s.string())
  .ok(s.object({}))
  .unprocessableEntity();

export const app = createServerApp({ router: api.createRouter() });
export default api;
`;

describe("askr openapi then askr generate", () => {
  it("should find the examples and templates that serve an API", () => {
    expect(projects.map(({ label }) => label)).toEqual(
      expect.arrayContaining(["example api-only", "example api-ssr", "template full-stack"]),
    );
  });

  it.each(projects)(
    "should write a client that type-checks for the $label",
    async (project) => {
      const name = project.label.replace(" ", "-");
      const files = await clientFor(name, await entryOf(project));

      expect(files["api.ts"]).toContain("createApiClient");
      await expectClientToTypecheck(files);
    },
    120_000,
  );

  it("should accept every keyword and format of the schema builders", async () => {
    const entry = join(root, "every-keyword.ts");
    await writeFile(entry, everyKeyword);

    const files = await clientFor("every-keyword", entry);

    await expectClientToTypecheck(files);
    const createApiClient = await loadClient(files);
    const call = (body: unknown) =>
      createApiClient({
        baseUrl: "http://example.test",
        fetch: async () => Response.json(body),
      }).composedGetAll();
    const body = { all: { a: "a", b: "b" }, anything: [1], text: null };
    expect(await call(body)).toMatchObject({ ok: true, data: body });
    expect(await call({ ...body, all: { ...body.all, c: 1 } })).toMatchObject({ kind: "decode" });
    expect(await call({ ...body, text: "" })).toMatchObject({ kind: "decode" });
  }, 120_000);

  it("should decode the problem responses that the server sends", async () => {
    const example = join(examples, "api-only");
    const files = await clientFor("problems", join(example, "src/api.ts"));
    const createApiClient = await loadClient(files);
    const source = (path: string) => import(pathToFileURL(join(example, path)).href);
    const { createApp } = await source("src/app.ts");
    const { createDependencies } = await source("src/boot/dependencies.ts");
    const app = createApp(createDependencies());
    const client = createApiClient({
      baseUrl: "http://example.test",
      fetch: (request: Request) => app.fetch(request),
    });

    const missing = await client.getUser({ params: { id: "nobody" } });

    expect(missing).toMatchObject({
      ok: false,
      kind: "http",
      status: 404,
      error: { type: "about:blank", status: 404 },
    });
  }, 120_000);

  it("should decode relative problem references and extra members", async () => {
    const entry = join(root, "relative-problems.ts");
    await writeFile(entry, relativeProblems);
    const createApiClient = await loadClient(await clientFor("relative", entry));
    const { app } = await tsImport(pathToFileURL(entry).href, import.meta.url);
    const call = (reference: string) =>
      createApiClient({
        baseUrl: "http://example.test",
        fetch: (request: Request) => app.fetch(request),
      }).order({ query: { reference } });

    expect(await call("orders/1")).toMatchObject({
      kind: "http",
      status: 422,
      error: { type: "../problems/stock", instance: "orders/1", available: 3 },
    });
    // The client does check the format: this is not a URI reference.
    expect(await call("not a reference")).toMatchObject({ kind: "decode" });
  }, 120_000);
});
