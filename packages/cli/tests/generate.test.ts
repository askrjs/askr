import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { build } from "vite-plus";
import { describe, expect, it } from "vite-plus/test";
import ts from "typescript";
import { runGenerateCli } from "../src/bin/generate";
import { generate, generateFiles, loadOpenApi, writeGenerated } from "../src/generate/generator";

const document = {
  openapi: "3.1.0",
  info: { title: "Users", version: "1" },
  servers: [{ url: "https://api.example.test" }],
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    schemas: {
      User: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "string" }, parent: { $ref: "#/components/schemas/User" } },
      },
      Unused: { type: "string" },
    },
  },
  paths: {
    "/users/{id}": {
      get: {
        operationId: "getUser",
        security: [{ bearer: [] }],
        parameters: [
          { in: "path", name: "id", required: true, schema: { type: "string" } },
          {
            in: "query",
            name: "include",
            style: "form",
            explode: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { $ref: "#/components/schemas/User" } } },
          },
          "404": {
            description: "missing",
            content: {
              "application/problem+json": {
                schema: { type: "object", properties: { title: { type: "string" } } },
              },
            },
          },
        },
      },
    },
  },
};

async function compileGenerated(files: ReturnType<typeof generateFiles>, consumer = "") {
  const root = await mkdtemp(join(tmpdir(), "askr-generated-types-"));
  const output = join(root, "generated");
  try {
    await writeGenerated(output, files, false);
    await writeFile(join(output, "consumer.ts"), consumer);
    await symlink(join(process.cwd(), "../../node_modules"), join(root, "node_modules"), "dir");
    const program = ts.createProgram({
      rootNames: [...Object.keys(files).filter((file) => file.endsWith(".ts")), "consumer.ts"].map(
        (file) => join(output, file),
      ),
      options: {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2022,
        strict: true,
        skipLibCheck: true,
        noUnusedLocals: true,
        noEmit: true,
      },
    });
    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));

    expect(errors).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const groupedFixture = join(process.cwd(), "tests/fixtures/adapter-groups.yaml");

describe("adapter groups", () => {
  it("type-checks direct group and full-client imports", async () => {
    await compileGenerated(
      generateFiles(await loadOpenApi(groupedFixture)),
      `
      import { createApiClient as createTreeClient } from "./groups/tree-v2";
      import { api, createApiClient } from "./index";
      const tree = createTreeClient({ baseUrl: "https://override.example.test" });
      void tree.saveTree({ params: { id: "root" }, body: { selectedTreeId: "root" } });
      void tree.getTreeStatus();
      // @ts-expect-error sibling endpoint
      void tree.getUnused();
      // @ts-expect-error ungrouped endpoint
      void tree.getStatus();
      void createApiClient().getUnused();
      void createApiClient().getStatus();
      void api.endpoints.saveTree;
    `,
    );
  }, 15_000);

  it("bundles only the imported group and runs its recursive JSON validators", async () => {
    const root = await mkdtemp(join(process.cwd(), ".grouped-consumer-"));
    try {
      await generate(groupedFixture, join(root, "generated"));
      await writeFile(
        join(root, "entry.ts"),
        'export { createApiClient } from "./generated/groups/tree-v2";',
      );
      // A library entry keeps the client available for the runtime assertions.
      await build({
        root,
        configFile: false,
        logLevel: "silent",
        build: {
          lib: { entry: join(root, "entry.ts"), formats: ["es"], fileName: () => "entry.mjs" },
        },
      });
      const dist = join(root, "dist");
      const chunks = (await readdir(dist, { recursive: true })).filter((path) =>
        /\.[cm]?js$/.test(path),
      );
      const code = await Promise.all(chunks.map((name) => readFile(join(dist, name), "utf8")));
      for (const marker of ["/a-selected/", "/d-selected", "selectedTreeId", "selectedBranchTree"])
        expect(code.join("\n")).toContain(marker);
      for (const chunk of code) {
        expect(chunk).not.toContain("/b-ungrouped");
        expect(chunk).not.toContain("/c-unused");
        expect(chunk).not.toContain("unusedValidatorMarker");
      }

      const { createApiClient } = await import(pathToFileURL(join(dist, "entry.mjs")).href);
      const body = {
        selectedTreeId: "root",
        branch: { selectedBranchTree: { selectedTreeId: "leaf" } },
      };
      const invalid = { ...body, branch: { selectedBranchTree: { selectedTreeId: 42 } } };
      const requests: Request[] = [];
      const client = createApiClient({
        baseUrl: "https://override.example.test",
        headers: { "x-client": "grouped" },
        fetch: async (request: Request) => {
          requests.push(request);
          return Response.json(requests.length === 1 ? body : invalid);
        },
      });
      expect(Object.keys(client)).toEqual(["saveTree", "getTreeStatus"]);
      const params = { id: "root/node" };
      expect(await client.saveTree({ params, body: invalid })).toMatchObject({
        ok: false,
        kind: "request",
      });
      expect(requests).toHaveLength(0);
      for (const id of ["", ".", ".."])
        expect(await client.saveTree({ params: { id }, body })).toMatchObject({
          ok: false,
          kind: "request",
        });
      expect(requests).toHaveLength(0);
      expect(await client.saveTree({ params, body })).toMatchObject({ ok: true, data: body });
      expect(requests[0]!.url).toBe("https://override.example.test/a-selected/root%2Fnode");
      expect(requests[0]!.headers.get("x-client")).toBe("grouped");
      expect(await requests[0]!.json()).toEqual(body);
      expect(await client.saveTree({ params, body })).toMatchObject({
        ok: false,
        kind: "decode",
        status: 200,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);

  it.each([
    null,
    ["stats"],
    "",
    "Stats",
    "a--b",
    "a/b",
    "../outside",
    "a.ts",
    "a\n",
    "a".repeat(253),
    "con",
    "lpt9",
    "com1",
  ])("rejects invalid group name %j at the operation pointer", (name) => {
    const spec = structuredClone(document);
    Object.assign(spec.paths["/users/{id}"].get, { "x-adapter-group": name });
    expect(() => generateFiles(spec)).toThrow(
      /getUser: .*#\/paths\/~1users~1\{id\}\/get\/x-adapter-group/,
    );
  });

  it("rejects a YAML group value shaped like a resolvable reference", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-invalid-adapter-group-"));
    try {
      const input = join(root, "openapi.yaml");
      await writeFile(
        input,
        `openapi: 3.1.0
info:
  title: tree
  version: "1"
paths:
  /trees:
    get:
      operationId: getTrees
      x-adapter-group: { $ref: "#/info/title" }
      responses:
        "204":
          description: OK
`,
      );
      const output = join(root, "generated");
      await expect(generate(input, output)).rejects.toThrow(
        /getTrees: .*#\/paths\/~1trees\/get\/x-adapter-group/,
      );
      expect(await readdir(root)).toEqual(["openapi.yaml"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("checks nested files and removes renamed and deleted groups on regeneration", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-group-publication-"));
    try {
      const output = join(root, "api");
      const missingOutput = join(root, "missing", "api");
      await expect(generate(groupedFixture, missingOutput, true)).rejects.toThrow(/missing/);
      expect(await readdir(root)).toEqual([]);

      await generate(groupedFixture, output);
      const original = generateFiles(await loadOpenApi(groupedFixture));
      expect(JSON.parse(original[".askr-generated.json"]).files).toContain("groups/tree-v2.ts");
      expect(original["api.ts"].match(/\["\w+"\]:/g)).toEqual([
        '["saveTree"]:',
        '["getStatus"]:',
        '["getUnused"]:',
        '["getTreeStatus"]:',
      ]);
      await generate(groupedFixture, output);
      await expect(generate(groupedFixture, output, true)).resolves.toBeUndefined();

      const selected = join(output, "groups/tree-v2.ts");
      await writeFile(selected, "stale");
      await expect(generate(groupedFixture, output, true)).rejects.toThrow(
        /stale: groups\/tree-v2.ts/,
      );
      expect(await readFile(selected, "utf8")).toBe("stale");
      await rm(selected);
      await expect(generate(groupedFixture, output, true)).rejects.toThrow(
        /missing groups\/tree-v2.ts/,
      );
      await writeFile(selected, original["groups/tree-v2.ts"]);
      const extra = join(output, "groups/extra.ts");
      await writeFile(extra, "extra");
      await expect(generate(groupedFixture, output, true)).rejects.toThrow(
        /unexpected groups\/extra.ts/,
      );
      expect(await readFile(extra, "utf8")).toBe("extra");
      await expect(generate(groupedFixture, output)).rejects.toThrow(/groups\/extra.ts/);
      expect(await readFile(extra, "utf8")).toBe("extra");
      await rm(extra);

      const renamed = join(root, "renamed.yaml");
      const spec = await readFile(groupedFixture, "utf8");
      await writeFile(
        renamed,
        spec.replaceAll("x-adapter-group: tree-v2", "x-adapter-group: tree"),
      );
      await generate(renamed, output);
      expect((await readdir(join(output, "groups"))).sort()).toEqual(["tree.ts", "unused.ts"]);
      await expect(generate(renamed, output, true)).resolves.toBeUndefined();

      await writeFile(renamed, spec.replace(/^      x-adapter-group:.+\n/gm, ""));
      await generate(renamed, output);
      expect(await readdir(output)).not.toContain("groups");
      await expect(generate(renamed, output, true)).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("askr generate", () => {
  it.each(["inline", "reference"])(
    "generates distinct recursive request and response shapes for %s",
    async (mode) => {
      const model = {
        type: "object",
        required: ["name", "id", "secret"],
        properties: {
          name: { type: "string" },
          id: { type: "integer", readOnly: true },
          secret: { type: "string", writeOnly: true },
          child: { $ref: "#/components/schemas/User" },
        },
      };
      const content = {
        "application/json": {
          schema: mode === "inline" ? model : { $ref: "#/components/schemas/User" },
        },
      };
      const files = generateFiles({
        openapi: "3.1.0",
        components: { schemas: { User: model } },
        paths: {
          "/": {
            post: {
              operationId: "save",
              requestBody: { content },
              responses: { "200": { content } },
            },
          },
        },
      });
      if (mode === "reference") {
        expect(files["operations.ts"]).toContain("export type SaveBody = UserRequest;");
        expect(files["operations.ts"]).toContain("export type SaveResponse200 = User;");
      }
      await compileGenerated(
        files,
        `
      import { createApiClient } from "./api";
      const client = createApiClient();
      const response = await client.save({body:{name:"a",secret:"b",child:{name:"c",secret:"d"}}});
      if(response.ok) {
        const id: number = response.data.id;
        void id;
        // @ts-expect-error write-only field
        response.data.secret;
      }
      // @ts-expect-error missing required write-only property
      await client.save({body:{name:"a"}});
      // @ts-expect-error read-only field
      await client.save({body:{id:1,name:"a",secret:"b"}});
    `,
      );
      expect(files["schemas.ts"]).toContain('"child"?: UserRequest;');
    },
    15_000,
  );

  it("should generate deterministic files given recursive OpenAPI 3.1 when rendering", () => {
    const first = generateFiles(document);
    const second = generateFiles(structuredClone(document));
    expect(second).toEqual(first);
    expect(first["schemas.ts"]).toContain('"parent"?: User');
    expect(first["api.ts"]).toContain('getUser: get("/users/{id}")');
    expect(first["api.ts"]).toContain(
      'params<GetUserPath>({ "id": { style: "simple", explode: false } })',
    );
    expect(first["api.ts"]).toContain(
      'query<GetUserQuery>({ "include": { style: "form", explode: true } })',
    );
    expect(first["api.ts"]).toContain("securitySchemes");
  });
  it(
    "should type-check schema references given a generated client",
    { timeout: 15_000 },
    async () => {
      await compileGenerated(generateFiles(document));
    },
  );
  it("validates generated JSON calls before transport and after a success response", async () => {
    const root = await mkdtemp(join(process.cwd(), ".generated-consumer-"));
    try {
      const content = {
        "application/json": {
          schema: { type: "object", required: ["id"], properties: { id: { type: "integer" } } },
        },
      };
      const files = generateFiles({
        openapi: "3.1.0",
        paths: {
          "/items": {
            post: {
              operationId: "save",
              requestBody: { content },
              responses: { "200": { content }, "400": { content } },
            },
          },
        },
      });
      const modulePath = join(root, "api.mjs");
      await writeFile(
        modulePath,
        ts.transpileModule(files["api.ts"], {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      );
      const { createApiClient } = await import(pathToFileURL(modulePath).href);
      let calls = 0;
      const client = createApiClient({
        baseUrl: "https://example.test",
        fetch: async () => {
          calls++;
          return Response.json({ id: "wrong type" }, { status: calls === 1 ? 200 : 400 });
        },
      });
      expect(await client.save({ body: { id: 1 } })).toMatchObject({
        ok: false,
        kind: "decode",
        status: 200,
      });
      expect(await client.save({ body: { id: "wrong" } })).toMatchObject({
        ok: false,
        kind: "request",
      });
      expect(calls).toBe(1);
      expect(await client.save({ body: { id: 1 } })).toMatchObject({
        ok: false,
        kind: "decode",
        status: 400,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves the generated tree when a validation keyword is unsupported", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-invalid-schema-"));
    try {
      const input = join(root, "input.json");
      const output = join(root, "generated");
      await writeFile(input, JSON.stringify(document));
      await writeGenerated(output, generateFiles(document), false);
      const readOutput = async () =>
        Promise.all(
          (await readdir(output)).sort().map((name) => readFile(join(output, name), "utf8")),
        );
      const original = await readOutput();
      const invalid = structuredClone(document);
      Object.assign(invalid.components.schemas.User.properties.id, { not: { const: "bad" } });
      await writeFile(input, JSON.stringify(invalid));
      await expect(
        (async () => writeGenerated(output, generateFiles(await loadOpenApi(input)), false))(),
      ).rejects.toThrow("#/components/schemas/User/properties/id/not");
      expect(await readOutput()).toEqual(original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("should include an exact pointer given an unsupported operation when rendering", () => {
    const invalid: any = structuredClone(document);
    invalid.paths["/users/{id}"].get.callbacks = {};
    expect(() => generateFiles(invalid)).toThrow(
      /getUser: Callbacks are unsupported at #\/paths\/.*\/get\/callbacks/,
    );
  });
  it("should render OpenAPI 3.1 type arrays given nullable schemas", () => {
    const nullable: any = structuredClone(document);
    nullable.components.schemas.Maybe = { type: ["string", "null"] };
    nullable.components.schemas.Numeric = { type: ["integer", "number", "null"] };
    const files = generateFiles(nullable);
    expect(files["schemas.ts"]).toContain("export type Maybe = string | null;");
    expect(files["schemas.ts"]).toContain("export type Numeric = number | null;");
  });
  it("should let operation parameters override path parameters by name and location", () => {
    const overridden: any = structuredClone(document);
    overridden.paths["/users/{id}"].parameters = [
      { in: "path", name: "id", required: true, schema: { type: "number" } },
      { in: "query", name: "include", schema: { type: "number" } },
    ];
    overridden.paths["/users/{id}"].get.parameters = [
      { in: "path", name: "id", required: true, schema: { type: "string" } },
      { in: "query", name: "include", schema: { type: "boolean" } },
    ];
    const operations = generateFiles(overridden)["operations.ts"];
    expect(operations).toContain('"id": string;');
    expect(operations).not.toContain('"id": number;');
    expect(operations).toContain('"include"?: boolean;');
    expect(operations.match(/"include"\?/g)).toHaveLength(1);
  });
  it.each([
    ["missing declaration", [], /is not declared/],
    [
      "optional declaration",
      [{ in: "path", name: "id", required: false, schema: { type: "string" } }],
      /must be required/,
    ],
    [
      "extraneous declaration",
      [
        { in: "path", name: "id", required: true, schema: { type: "string" } },
        { in: "path", name: "other", required: true, schema: { type: "string" } },
      ],
      /not present in the path template/,
    ],
  ])("should reject %s given invalid path parameters", (_label, parameters, expected) => {
    const invalid: any = structuredClone(document);
    invalid.paths["/users/{id}"].get.parameters = parameters;
    expect(() => generateFiles(invalid)).toThrow(expected);
  });
  it("should require operation ids given an operation when rendering", () => {
    const invalid: any = structuredClone(document);
    delete invalid.paths["/users/{id}"].get.operationId;
    expect(() => generateFiles(invalid)).toThrow(/operationId is required/);
  });
  it("should refuse unowned output given a nonempty directory when writing", async () => {
    const output = await mkdtemp(join(tmpdir(), "askr-unowned-"));
    await writeFile(join(output, "mine.txt"), "keep");
    await expect(writeGenerated(output, generateFiles(document), false)).rejects.toThrow(
      /Refusing to overwrite/,
    );
    expect(await readFile(join(output, "mine.txt"), "utf8")).toBe("keep");
  });
  it("should preserve a file mistakenly supplied as the output directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-output-file-"));
    const output = join(root, "contract.json");
    await writeFile(output, "keep");
    await expect(writeGenerated(output, generateFiles(document), false)).rejects.toThrow(
      /must be a directory/,
    );
    expect(await readFile(output, "utf8")).toBe("keep");
  });
  it("should preserve an unrelated stale backup while replacing owned generated output", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-stale-backup-"));
    const output = join(root, "generated");
    const backup = `${output}.backup-${process.pid}`;
    await mkdir(output);
    await writeFile(join(output, ".askr-generated.json"), "original manifest\n");
    await writeFile(join(output, "schemas.ts"), "original schema\n");
    await mkdir(backup);
    await writeFile(join(backup, "stale.txt"), "stale backup\n");

    const files = generateFiles(document);
    await expect(writeGenerated(output, files, false)).resolves.toBeUndefined();

    expect(await readFile(join(output, ".askr-generated.json"), "utf8")).toBe(
      files[".askr-generated.json"],
    );
    expect(await readFile(join(output, "schemas.ts"), "utf8")).toBe(files["schemas.ts"]);
    expect(await readFile(join(backup, "stale.txt"), "utf8")).toBe("stale backup\n");
  });
  it("should leave one complete result under concurrent generation", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-concurrent-generate-"));
    const output = join(root, "generated");
    const first = generateFiles(document);
    const second = { ...first, "schemas.ts": `${first["schemas.ts"]}// second\n` };
    const results = await Promise.allSettled([
      writeGenerated(output, first, false),
      writeGenerated(output, second, false),
    ]);
    expect(results).toEqual([
      { status: "fulfilled", value: undefined },
      { status: "fulfilled", value: undefined },
    ]);
    const schema = await readFile(join(output, "schemas.ts"), "utf8");
    expect([first["schemas.ts"], second["schemas.ts"]]).toContain(schema);
    expect((await readdir(output)).sort()).toEqual(Object.keys(first).sort());
  });
  it("should serialize repeated publication without rejecting contenders during handoff", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-repeated-concurrent-generate-"));
    const output = join(root, "generated");
    const files = generateFiles(document);
    try {
      for (let batch = 0; batch < 50; batch += 1) {
        const schemas = Array.from(
          { length: 4 },
          (_, index) => `${files["schemas.ts"]}// batch ${batch}, writer ${index}\n`,
        );
        const results = await Promise.allSettled(
          schemas.map((schema) =>
            writeGenerated(output, { ...files, "schemas.ts": schema }, false),
          ),
        );
        // Keep rejection reasons visible in hosted output instead of reporting
        // only the number of completed writers.
        expect(results).toEqual(schemas.map(() => ({ status: "fulfilled", value: undefined })));
        expect(schemas).toContain(await readFile(join(output, "schemas.ts"), "utf8"));
        expect((await readdir(output)).sort()).toEqual(Object.keys(files).sort());
        expect(await readdir(root)).toEqual(["generated"]);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
  it("should generate safely in a path containing spaces and Unicode", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr hostile 路径 "));
    const output = join(root, "generated client ✓");
    await expect(writeGenerated(output, generateFiles(document), false)).resolves.toBeUndefined();
    await expect(readFile(join(output, "api.ts"), "utf8")).resolves.toContain("defineApi");
  });
  it("should detect stale and extra files without writes given check mode when checking", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-check-"));
    const output = join(root, "client");
    const files = generateFiles(document);
    await writeGenerated(output, files, false);
    await writeFile(join(output, "extra.ts"), "x");
    await expect(writeGenerated(output, files, true)).rejects.toThrow(/ownership differs/);
    expect((await readdir(output)).sort()).toContain("extra.ts");
  });
  it("should load JSON and route output given valid CLI arguments when generating", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-cli-generate-"));
    const input = join(root, "openapi.json");
    const output = join(root, "generated");
    await writeFile(input, JSON.stringify(document));
    const messages: string[] = [];
    expect(
      await runGenerateCli([input, "--output", output], {
        log: (m) => messages.push(m),
        error: (m) => messages.push(m),
      }),
    ).toBe(0);
    expect(await readdir(output)).toEqual(expect.arrayContaining(["api.ts", "schemas.ts"]));
    expect(await runGenerateCli([input, "-o", output, "--check"], { log() {}, error() {} })).toBe(
      0,
    );
  });
  it("should reject output that contains the input document without mutating it", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-contained-input-"));
    const input = join(root, "openapi.json");
    await writeFile(input, JSON.stringify(document));
    expect(await runGenerateCli([input, "--output", root], { log() {}, error() {} })).toBe(1);
    expect(JSON.parse(await readFile(input, "utf8"))).toMatchObject({ openapi: "3.1.0" });
  });
  it("should print machine-readable output given json mode", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-cli-generate-json-"));
    const input = join(root, "openapi.json");
    const output = join(root, "generated");
    await writeFile(input, JSON.stringify(document));
    const logs: string[] = [];
    expect(
      await runGenerateCli([input, "--output", output, "--json"], {
        log: (message) => logs.push(message),
        error: (message) => logs.push(message),
      }),
    ).toBe(0);
    expect(JSON.parse(logs[0])).toEqual({ status: "ok", action: "generated", output });
  });
  it("should bundle repeated and recursive external schemas given a file reference", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-external-openapi-"));
    await writeFile(
      join(root, "models.yaml"),
      [
        "components:",
        "  schemas:",
        "    User:",
        "      type: object",
        "      required: [id]",
        "      properties:",
        "        id: { type: string }",
        "        parent: { $ref: '#/components/schemas/User' }",
      ].join("\n"),
    );
    await writeFile(
      join(root, "openapi.yaml"),
      [
        "openapi: 3.1.0",
        "info: { title: External, version: '1' }",
        "paths:",
        "  /first:",
        "    get:",
        "      operationId: first",
        "      responses:",
        "        '200': { description: ok, content: { application/json: { schema: { $ref: './models.yaml#/components/schemas/User' } } } }",
        "  /second:",
        "    get:",
        "      operationId: second",
        "      responses:",
        "        '200': { description: ok, content: { application/json: { schema: { $ref: './models.yaml#/components/schemas/User' } } } }",
      ].join("\n"),
    );
    const bundled = await loadOpenApi(join(root, "openapi.yaml"));
    expect(bundled.paths["/first"].get.responses["200"].content["application/json"].schema).toEqual(
      { $ref: "#/components/schemas/User" },
    );
    expect(
      bundled.paths["/second"].get.responses["200"].content["application/json"].schema,
    ).toEqual({ $ref: "#/components/schemas/User" });
    expect(bundled.components.schemas.User.properties.parent).toEqual({
      $ref: "#/components/schemas/User",
    });
  });
  it("should reject local references escaping the specification directory", async () => {
    const parent = await mkdtemp(join(tmpdir(), "askr-openapi-boundary-"));
    const root = join(parent, "spec");
    await mkdir(root);
    await writeFile(join(parent, "outside.yaml"), "type: string");
    await writeFile(
      join(root, "openapi.yaml"),
      [
        "openapi: 3.1.0",
        "info: { title: Boundary, version: '1' }",
        "paths: {}",
        "components:",
        "  schemas:",
        "    Escape: { $ref: '../outside.yaml' }",
      ].join("\n"),
    );
    await expect(loadOpenApi(join(root, "openapi.yaml"))).rejects.toThrow(
      "escapes the specification directory",
    );
  });
  it("should reject symlink and remote-to-file reference pivots", async () => {
    const parent = await mkdtemp(join(tmpdir(), "askr-openapi-pivot-"));
    const root = join(parent, "spec");
    await mkdir(root);
    await writeFile(join(parent, "outside.yaml"), "type: string");
    await symlink(join(parent, "outside.yaml"), join(root, "linked.yaml"));
    const writeRoot = async (ref: string) =>
      writeFile(
        join(root, "openapi.yaml"),
        [
          "openapi: 3.1.0",
          "info: { title: Pivot, version: '1' }",
          "paths: {}",
          "components:",
          "  schemas:",
          `    Escape: { $ref: '${ref}' }`,
        ].join("\n"),
      );
    await writeRoot("./linked.yaml");
    await expect(loadOpenApi(join(root, "openapi.yaml"))).rejects.toThrow(
      "escapes the specification directory",
    );
    await writeRoot(pathToFileURL(join(parent, "outside.yaml")).href);
    await expect(loadOpenApi(join(root, "openapi.yaml"))).rejects.toThrow(
      "escapes the specification directory",
    );
  });
  it("should enforce bounded reference depth and response size", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-openapi-limits-"));
    await writeFile(
      join(root, "deep.yaml"),
      [
        "openapi: 3.1.0",
        "info: { title: Deep, version: '1' }",
        "paths: {}",
        "components:",
        "  schemas:",
        "    A: { $ref: './b.yaml' }",
      ].join("\n"),
    );
    await writeFile(join(root, "b.yaml"), "{ $ref: './c.yaml' }");
    await writeFile(join(root, "c.yaml"), "type: string");
    await expect(loadOpenApi(join(root, "deep.yaml"), { maxDepth: 1 })).rejects.toThrow(
      "reference depth exceeds",
    );
    await expect(loadOpenApi(join(root, "deep.yaml"), { maxBytes: 10 })).rejects.toThrow(
      "exceeds 10 bytes",
    );
  });
  it("should strictly validate remote reference origins and numeric limits", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-openapi-options-"));
    const input = join(root, "openapi.yaml");
    await writeFile(input, "openapi: 3.1.0\ninfo: { title: Options, version: '1' }\npaths: {}\n");
    for (const origin of [
      "http://example.com",
      "https://user@example.com",
      "https://example.com/path",
      "https://example.com/?query=1",
      "https://example.com/#fragment",
    ]) {
      await expect(loadOpenApi(input, { allowedReferenceOrigins: [origin] })).rejects.toThrow(
        "must be an HTTPS origin",
      );
    }
    for (const options of [
      { timeoutMs: 0 },
      { maxBytes: -1 },
      { maxDepth: Number.MAX_SAFE_INTEGER + 1 },
      { maxRedirects: 1.5 },
    ]) {
      await expect(loadOpenApi(input, options)).rejects.toThrow("positive safe integer");
    }
  });
  it("should accept and validate all bounded-reference CLI flags", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-openapi-cli-limits-"));
    const input = join(root, "openapi.yaml");
    const output = join(root, "generated");
    await writeFile(input, "openapi: 3.1.0\ninfo: { title: Options, version: '1' }\npaths: {}\n");
    const io = { log() {}, error() {} };
    expect(
      await runGenerateCli(
        [
          input,
          "-o",
          output,
          "--ref-timeout-ms",
          "1000",
          "--ref-max-bytes",
          "10000",
          "--ref-max-depth",
          "8",
          "--ref-max-redirects",
          "2",
        ],
        io,
      ),
    ).toBe(0);
    expect(await runGenerateCli([input, "-o", output, "--ref-max-bytes", "0"], io)).toBe(1);
  });
  it("should reject unknown and missing options given invalid CLI arguments when parsing", async () => {
    const io = { log() {}, error() {} };
    expect(await runGenerateCli(["x", "--wat", "-o", "y"], io)).toBe(1);
    expect(await runGenerateCli(["x"], io)).toBe(1);
    expect(await runGenerateCli(["x", "y", "-o", "z"], io)).toBe(1);
  });
});

describe("an external file that refers to itself", () => {
  it("names the file and the pointer and says what to change", async () => {
    const root = await mkdtemp(join(tmpdir(), "askr-self-reference-"));
    try {
      const rootDocument = (node: string) =>
        JSON.stringify({
          openapi: "3.1.0",
          info: { title: "Tree", version: "1" },
          paths: {
            "/tree": {
              get: {
                operationId: "tree",
                responses: {
                  "200": {
                    description: "Tree",
                    content: { "application/json": { schema: { $ref: node } } },
                  },
                },
              },
            },
          },
        });
      const node = (self: string) => ({ type: "object", properties: { child: { $ref: self } } });
      const input = join(root, "openapi.json");
      await writeFile(join(root, "node.json"), JSON.stringify(node("#")));
      await writeFile(input, rootDocument("./node.json"));

      const failure = loadOpenApi(input);
      await expect(failure).rejects.toThrow(/node\.json# /);
      // The reference into the file has to change too.
      await expect(failure).rejects.toThrow("node.json#/components/schemas/<name>");

      // What the message asks for.
      await writeFile(
        join(root, "node.json"),
        JSON.stringify({ components: { schemas: { Node: node("#/components/schemas/Node") } } }),
      );
      await writeFile(input, rootDocument("./node.json#/components/schemas/Node"));
      expect(generateFiles(await loadOpenApi(input))["schemas.ts"]).toContain("Node");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
