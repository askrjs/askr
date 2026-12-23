import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { runGenerateCli } from "../src/bin/generate";
import {
  expectClientsToTypecheck,
  generateFrom,
  jsonContent,
  ref,
  responseChecker,
  returns,
  spec,
  type Json,
} from "./helpers/generated-client";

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
      "openapi.json": {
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
      },
    });

    await expectClientsToTypecheck([{ files }]);
    const accepts = await responseChecker(files);
    expect(await accepts("getValue", { host: "not a host", count: 2 ** 40 })).toBe(true);
    expect(await accepts("getValue", { host: 1, count: 1 })).toBe(false);
    expect(await accepts("getValue", { host: "a", count: 1.5 })).toBe(false);
  }, 120_000);

  it("should accept a pattern that the schema runtime accepts", async () => {
    const value = { type: "string", pattern: "^\\d{3}\\-\\d{4}$" };
    const files = await generateFrom({
      "openapi.json": spec({ Value: value }, { "/v": returns("getValue", ref("Value")) }),
    });

    const accepts = await responseChecker(files);
    expect(await accepts("getValue", "555-0100")).toBe(true);
    expect(await accepts("getValue", "5550100")).toBe(false);
  });

  it("should accept an operation that only redirects", async () => {
    const operation = (status: string) => ({
      post: { operationId: "signIn", responses: { [status]: { description: "" } } },
    });
    const files = await generateFrom({
      "openapi.json": spec({}, { "/session": operation("303") }),
    });

    await expectClientsToTypecheck([{ files }]);
    await expect(
      generateFrom({ "openapi.json": spec({}, { "/session": operation("400") }) }),
    ).rejects.toThrow("#/paths/~1session/post/responses");
  }, 120_000);
});
