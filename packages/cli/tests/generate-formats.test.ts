import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { runGenerateCli } from "../src/bin/generate";
import { relaxUncheckedOneOf } from "../src/generate/formats";
import {
  expectClientToTypecheck,
  generateFrom,
  jsonContent,
  ref,
  responseChecker,
  returns,
  spec,
  type Json,
} from "./helpers/openapi-client";

async function run(document: Json, ...flags: string[]) {
  const root = await mkdtemp(join(tmpdir(), "askr-openapi-formats-"));
  try {
    const input = join(root, "openapi.json");
    await writeFile(input, JSON.stringify(document));
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runGenerateCli([input, "-o", join(root, "client"), ...flags], {
      log: (message: string) => void stdout.push(message),
      error: (message: string) => void stderr.push(message),
    });
    const api = code === 0 ? await readFile(join(root, "client", "api.ts"), "utf8") : "";
    return { code, stdout, stderr, api };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const unknownFormats = () =>
  spec(
    {
      Host: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", format: "hostname" },
          alias: { type: "string", format: "hostname" },
          weight: { type: "number", format: "decimal128" },
          ttl: { type: ["string", "null"], format: "duration" },
          key: { type: "string", contentEncoding: "base64url", contentMediaType: "text/plain" },
        },
      },
    },
    { "/host": returns("getHost", ref("Host")) },
  );

describe("formats the generator does not check", () => {
  it("should generate plain types and warn once for each on standard error", async () => {
    const { code, stdout, stderr } = await run(unknownFormats());

    expect(code).toBe(0);
    expect(stdout).toHaveLength(1);
    expect(stderr).toHaveLength(5);
    const at = (property: string) => `#/components/schemas/Host/properties/${property}`;
    for (const [value, property] of [
      ["hostname", "name"],
      ["decimal128", "weight"],
      ["duration", "ttl"],
      ["base64url", "key"],
      ["text/plain", "key"],
    ]) {
      const matching = stderr.filter((line) => line.includes(JSON.stringify(value)));
      expect(matching).toHaveLength(1);
      expect(matching[0]).toContain(at(property!));
    }
  });

  it("should keep standard output one JSON value with --json", async () => {
    const { code, stdout, stderr } = await run(unknownFormats(), "--json");

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout).toHaveLength(1);
    const report = JSON.parse(stdout[0]!);
    expect(report).toMatchObject({ status: "ok", action: "generated" });
    expect(report.warnings).toHaveLength(5);
  });

  it("should report the first place for parameters, bodies and responses", async () => {
    const at = (format: string) => ({ type: "string", format });
    const { code, stderr } = await run(
      spec(
        {},
        {
          "/a/{id}": {
            post: {
              operationId: "create",
              parameters: [{ name: "id", in: "path", required: true, schema: at("p") }],
              requestBody: jsonContent({ type: "array", items: at("b") }),
              responses: {
                "200": jsonContent({ type: "object", additionalProperties: at("r") }),
                "400": jsonContent({ anyOf: [at("e"), at("p")] }),
              },
            },
          },
        },
      ),
    );

    expect(code).toBe(0);
    const operation = "#/paths/~1a~1{id}/post";
    const content = "content/application~1json/schema";
    for (const [format, place] of [
      ["p", `${operation}/parameters/0/schema`],
      ["b", `${operation}/requestBody/${content}/items`],
      ["r", `${operation}/responses/200/${content}/additionalProperties`],
      ["e", `${operation}/responses/400/${content}/anyOf/0`],
    ]) {
      expect(stderr.filter((line) => line.includes(`"${format}"`))).toEqual([
        expect.stringContaining(place!),
      ]);
    }
  });

  it.each([
    { type: "integer", format: "int32" },
    { type: "integer", format: "int64" },
    { type: "number", format: "float" },
    { type: "number", format: "double" },
    { type: "string", format: "int64" },
    { type: "string", format: "uri-reference" },
    { type: "string", format: "date-time" },
    { type: ["string", "null"], format: "uuid" },
    { type: "string", format: "uuid", enum: ["00000000-0000-0000-0000-000000000000"] },
    { type: "boolean", format: "uuid" },
  ])("should accept %j without a warning", async (value) => {
    const { code, stderr } = await run(
      spec({ Value: value }, { "/v": returns("getValue", ref("Value")) }),
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
  });

  it("should reject a format that is not a string", async () => {
    const value = { type: "integer", format: 32 };
    const { code, stderr } = await run(
      spec({ Value: value }, { "/v": returns("getValue", ref("Value")) }),
    );

    expect(code).toBe(1);
    expect(stderr.join("\n")).toContain("#/components/schemas/Value/format");
  });

  it("should not check the values of unknown and numeric formats", async () => {
    const files = await generateFrom({
      ...spec({}, { "/v": returns("getValue", ref("Value")) }),
      components: {
        schemas: {
          Value: {
            type: "object",
            required: ["host", "count"],
            properties: {
              host: { type: "string", format: "hostname" },
              count: { type: "integer", format: "int32" },
            },
          },
        },
      },
    });

    await expectClientToTypecheck(files);
    const accepts = await responseChecker(files);
    expect(await accepts("getValue", { host: "not a host", count: 2 ** 40 })).toBe(true);
    expect(await accepts("getValue", { host: 1, count: 1 })).toBe(false);
    expect(await accepts("getValue", { host: "a", count: 1.5 })).toBe(false);
  }, 120_000);

  it("should compile a pattern with the u flag, as the schema runtime does", async () => {
    const value = { type: "string", pattern: "^\\p{L}+$" };
    const files = await generateFrom(
      spec({ Value: value }, { "/v": returns("getValue", ref("Value")) }),
    );

    const accepts = await responseChecker(files);
    expect(await accepts("getValue", "abc")).toBe(true);
    expect(await accepts("getValue", "p{L}")).toBe(false);
  }, 120_000);

  it("should refuse a pattern that the u flag rejects and name where it is", async () => {
    const value = { type: "string", pattern: "^\\d{3}\\-\\d{4}$" };
    const { code, stderr } = await run(
      spec({ Value: value }, { "/v": returns("getValue", ref("Value")) }),
    );

    expect(code).not.toBe(0);
    expect(stderr.join("\n")).toContain("Invalid regular expression with the u flag");
    expect(stderr.join("\n")).toContain("/pattern");
  });

  it.each(["$ref", "anyOf", "oneOf", "allOf"])(
    "should warn about a checked format beside %s",
    async (keyword) => {
      const beside =
        keyword === "$ref" ? ref("Id") : { [keyword]: [{ type: "string", minLength: 1 }] };
      const { code, stderr } = await run(
        spec(
          { Id: { type: "string" }, Value: { ...beside, format: "uuid" } },
          { "/v": returns("getValue", ref("Value")) },
        ),
      );

      expect(code).toBe(0);
      expect(stderr).toHaveLength(1);
      expect(stderr[0]).toContain(keyword);
      expect(stderr[0]).toContain('"uuid"');
      expect(stderr[0]).toContain("#/components/schemas/Value/format");
    },
  );

  it("should print names and values without control or direction characters", async () => {
    const hostile = "\u001b[2J\u009b\u202e\u2066\u200f\n\u2028";
    const long = "n".repeat(5_000);
    const { code, stderr } = await run(
      spec(
        {
          [`Value${hostile}`]: {
            type: "object",
            properties: {
              [hostile + long]: { type: "string", format: hostile + long },
              other: { type: "string", contentEncoding: hostile },
            },
          },
        },
        {},
      ),
    );

    expect(code).toBe(0);
    expect(stderr).toHaveLength(2);
    for (const line of stderr) {
      expect(line).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
      expect(line.length).toBeLessThan(600);
      expect(line).toContain("\\u202e");
    }
  });
});

describe("oneOf branches that differ only in what is not checked", () => {
  const text = (format?: string) => ({ type: "string", ...(format ? { format } : {}) });
  const holder = (format: string) => ({
    type: "object",
    required: ["address"],
    properties: { address: text(format) },
  });

  async function checker(value: Json, schemas: Json = {}) {
    const files = await generateFrom(
      spec({ ...schemas, Value: value }, { "/v": returns("getValue", ref("Value")) }),
    );
    await expectClientToTypecheck(files);
    return responseChecker(files);
  }

  it.each<[string, Json[], unknown, unknown, Json?]>([
    ["two string formats", [text("ipv4"), text("ipv6")], "::1", 1],
    [
      "two integer formats",
      [
        { type: "integer", format: "int32" },
        { type: "integer", format: "int64" },
      ],
      5,
      1.5,
    ],
    [
      "a checked and an unknown format",
      [text("uuid"), text("hostname")],
      "00000000-0000-0000-0000-000000000000",
      1,
    ],
    ["a format and none", [text("int64"), text()], "1", 1],
    [
      "content encodings",
      [
        { type: "string", contentEncoding: "base64" },
        { type: "string", contentEncoding: "base64url" },
      ],
      "aGk",
      1,
    ],
    ["properties of objects", [holder("ipv4"), holder("ipv6")], { address: "::1" }, {}],
    ["components", [ref("Four"), ref("Six")], "::1", 1, { Four: text("ipv4"), Six: text("ipv6") }],
  ])(
    "should accept a value of %s",
    async (_name, oneOf, valid, invalid, schemas) => {
      const accepts = await checker({ oneOf }, schemas);

      expect(await accepts("getValue", valid)).toBe(true);
      expect(await accepts("getValue", invalid)).toBe(false);
    },
    120_000,
  );

  it("should compare recursive components", async () => {
    const tree = (name: string, format: string) => ({
      type: "object",
      required: ["address"],
      properties: { address: text(format), next: ref(name) },
    });
    const accepts = await checker(
      { oneOf: [ref("Four"), ref("Six")] },
      { Four: tree("Four", "ipv4"), Six: tree("Six", "ipv6") },
    );

    expect(await accepts("getValue", { address: "a", next: { address: "b" } })).toBe(true);
    expect(await accepts("getValue", { address: "a", next: {} })).toBe(false);
  }, 120_000);

  it("should still require exactly one of the branches that do differ", async () => {
    const accepts = await checker({
      oneOf: [text("ipv4"), text("ipv6"), { type: "integer" }, { type: "number" }],
    });

    expect(await accepts("getValue", "::1")).toBe(true);
    expect(await accepts("getValue", 1.5)).toBe(true);
    // Both an integer and a number.
    expect(await accepts("getValue", 1)).toBe(false);
  }, 120_000);
});

// Counted as reads of the document, so that the speed of the machine does not matter.
describe("the work of comparing oneOf branches", () => {
  function counted(document: Json) {
    const work = { reads: 0, size: 0 };
    const wrap = (value: any): any => {
      if (!value || typeof value !== "object") return value;
      const target: any = Array.isArray(value) ? [] : {};
      for (const [key, child] of Object.entries(value)) {
        const wrapped = wrap(child);
        work.size++;
        Object.defineProperty(target, key, {
          enumerable: true,
          get: () => (work.reads++, wrapped),
        });
      }
      return target;
    };
    return { document: wrap(document) as Json, work };
  }
  const nullable = (name: string) => ({ oneOf: [ref(name), { type: "null" }] });
  const object = (properties: Json) => ({ type: "object", properties });
  /** Each component has two properties that refer to the one before it. */
  const chain = (prefix: string, length: number, leaf: Json) =>
    Object.fromEntries(
      Array.from({ length: length + 1 }, (_, i) => [
        `${prefix}${i}`,
        i ? object({ a: ref(`${prefix}${i - 1}`), b: ref(`${prefix}${i - 1}`) }) : leaf,
      ]),
    );
  /** Ten components that all refer to each other. */
  const knot = (prefix: string, leaf: Json) => {
    const names = Array.from({ length: 10 }, (_, i) => `${prefix}${i}`);
    const properties = Object.fromEntries(names.map((name) => [name, ref(name)]));
    return Object.fromEntries(names.map((name) => [name, object({ ...properties, leaf })]));
  };
  const host = (format: string) => ({ type: "string", format });
  const many = (branches: (i: number) => Json[]) =>
    object(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [i, { oneOf: branches(i) }])));

  it.each<[string, Json]>([
    ["a long chain", { ...chain("C", 16, { type: "string" }), Value: nullable("C16") }],
    ["a long chain with a format", { ...chain("C", 16, host("a")), Value: nullable("C16") }],
    [
      "two long chains",
      {
        ...chain("A", 16, host("a")),
        ...chain("B", 16, host("b")),
        Value: { oneOf: [ref("A16"), ref("B16")] },
      },
    ],
    ["components that refer to each other", { ...knot("C", host("a")), Value: nullable("C0") }],
    [
      "two sets of components that refer to each other",
      {
        ...knot("A", host("a")),
        ...knot("B", host("b")),
        Value: { oneOf: [ref("A0"), ref("B0")] },
      },
    ],
    [
      "many oneOfs over the same components",
      {
        ...chain("A", 100, host("a")),
        ...chain("B", 100, host("b")),
        Value: many((i) => [ref(`A${i + 1}`), ref(`B${i + 1}`)]),
      },
    ],
  ])(
    "should grow with the size of the document for %s",
    (_name, schemas) => {
      const { document, work } = counted(spec(schemas));

      relaxUncheckedOneOf(document);

      expect(work.reads).toBeLessThan(10 * work.size);
    },
    120_000,
  );
});

describe("oneOf over a very long chain of components", () => {
  it("should be read without running out of stack", () => {
    const length = 20_000;
    const schemas: Json = {};
    for (const [side, format] of [
      ["A", "a"],
      ["B", "b"],
    ]) {
      for (let i = 0; i < length; i++)
        schemas[`${side}${i}`] = {
          type: "object",
          properties: { next: { $ref: `#/components/schemas/${side}${i + 1}` } },
        };
      schemas[`${side}${length}`] = { type: "string", format };
    }
    schemas.Value = {
      oneOf: [{ $ref: "#/components/schemas/A0" }, { $ref: "#/components/schemas/B0" }],
    };

    const { components } = relaxUncheckedOneOf({ components: { schemas } });

    // The two differ only in the unchecked format at the end of the chains.
    expect(components.schemas.Value).toEqual({ anyOf: schemas.Value.oneOf });
  }, 60_000);
});

describe("operations that only redirect", () => {
  const redirect = (operationId: string, status = "303") => ({
    operationId,
    responses: { [status]: { description: "" }, "400": { description: "" } },
  });

  it("should leave them out and name them in one line", async () => {
    const document = spec(
      {},
      {
        "/login": { get: redirect("startLogin", "302"), post: redirect("signIn") },
        "/session": { get: returns("getSession", { type: "string" }).get },
      },
    );
    const text = await run(document);
    const json = await run(document, "--json");

    expect(text.code).toBe(0);
    expect(text.stderr).toHaveLength(1);
    expect(text.stderr[0]).toContain("startLogin");
    expect(text.stderr[0]).toContain("signIn");
    expect(text.stderr[0]).not.toContain("getSession");
    expect(text.api).toContain("getSession");
    expect(text.api).not.toContain("signIn");
    expect(json.code).toBe(0);
    expect(json.stderr).toEqual([]);
    expect(JSON.parse(json.stdout[0]!).warnings).toEqual([
      text.stderr[0]!.replace(/^Warning: /, ""),
    ]);
  });

  it("should write no group for a group that only redirects", async () => {
    const files = await generateFrom(
      spec(
        { Session: { type: "string" } },
        {
          "/login": { post: { ...redirect("signIn"), "x-adapter-group": "auth" } },
          "/session": returns("getSession", ref("Session")),
        },
      ),
    );

    expect(Object.keys(files).filter((name) => name.startsWith("groups/"))).toEqual([]);
    await expectClientToTypecheck(files);
  }, 120_000);

  it("should type-check a client whose operations all only redirect", async () => {
    const files = await generateFrom(
      spec(
        {},
        {
          "/login": { get: redirect("startLogin", "302"), post: redirect("signIn") },
          "/logout": { post: { ...redirect("signOut"), "x-adapter-group": "auth" } },
        },
      ),
    );

    await expectClientToTypecheck(files);
  }, 120_000);

  it("should still require a 2xx response from any other operation", async () => {
    await expect(
      generateFrom(spec({}, { "/session": { post: redirect("signIn", "401") } })),
    ).rejects.toThrow("#/paths/~1session/post/responses");
  });
});
