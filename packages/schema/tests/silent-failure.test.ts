import { describe, expect, it } from "vite-plus/test";
import { schema } from "../src/schema";

const silent = schema.raw<string>({}, () => ({ success: false, issues: [] }));

describe("a child that fails without issues", () => {
  it.each([
    ["object property", schema.object({ a: silent }), { a: "x" }, ["a"]],
    ["optional property", schema.object({ a: schema.optional(silent) }), { a: "x" }, ["a"]],
    ["additional property", schema.object({}, { additionalProperties: silent }), { a: "x" }, ["a"]],
    ["array item", schema.array(silent), ["x"], [0]],
    ["record value", schema.record(silent), { a: "x" }, ["a"]],
    ["allOf member", schema.allOf(silent), "x", []],
  ])("should reject the %s", (_name, value, input, path) => {
    const result = value.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.success ? [] : result.issues).toEqual([
      expect.objectContaining({ path, code: "invalid_value" }),
    ]);
  });
});
