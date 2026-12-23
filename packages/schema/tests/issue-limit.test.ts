import { describe, expect, it, vi } from "vite-plus/test";
import { schema, type Schema } from "../src/index";

function issuesOf(result: ReturnType<Schema["safeParse"]>) {
  if (result.success) throw new Error("Expected a failed parse.");
  return result.issues;
}

/** A string schema that records how many values it was asked to parse. */
function counted() {
  const parse = vi.fn((value: unknown) => schema.string().safeParse(value));
  return { parse, value: schema.raw<string>({ type: "string" }, parse) };
}

describe("safeParse with maxIssues", () => {
  const numbers = Array.from({ length: 1_000 }, () => 0);

  it.each([
    ["array", (child: Schema) => schema.array(child), numbers],
    ["record", (child: Schema) => schema.record(child), { ...numbers }],
    [
      "additionalProperties",
      (child: Schema) => schema.object({}, { additionalProperties: child }),
      { ...numbers },
    ],
    [
      "nested",
      (child: Schema) => schema.object({ list: schema.nullable(schema.array(child)) }),
      { list: numbers },
    ],
  ] as const)("stops parsing a %s once it has enough issues", (_name, build, input) => {
    const { parse, value } = counted();
    const bounded = build(value);

    const issues = issuesOf(bounded.safeParse(input, { maxIssues: 3 }));

    expect(parse).toHaveBeenCalledTimes(3);
    expect(issues).toEqual(issuesOf(bounded.safeParse(input)).slice(0, 3));
    expect(issuesOf(bounded.safeParse(input))).toHaveLength(1_000);
  });

  it("limits unrecognized keys and missing properties", () => {
    const strict = schema.object({ a: schema.string(), b: schema.string() });
    const input = { x: 1, y: 2, z: 3 };

    expect(issuesOf(strict.safeParse(input, { maxIssues: 3 }))).toEqual(
      issuesOf(strict.safeParse(input)).slice(0, 3),
    );
    expect(issuesOf(strict.safeParse({}, { maxIssues: 1 }))).toHaveLength(1);
  });

  it("keeps an issue for each declared property after one that fills the limit", () => {
    const form = schema.object({
      tags: schema.array(schema.number()),
      name: schema.string(),
      age: schema.number(),
    });

    const issues = issuesOf(
      form.safeParse({ tags: Array(50).fill("x"), name: 1, age: "x" }, { maxIssues: 10 }),
    );

    expect(issues).toHaveLength(10);
    expect(issues.map((entry) => entry.path[0]).slice(-2)).toEqual(["name", "age"]);
  });

  it("limits the issues of a custom parser that ignores the option", () => {
    const issue = { path: [], code: "custom", message: "No." };
    const raw = schema.raw<string>({ type: "string" }, () => ({
      success: false,
      issues: [issue, issue, issue],
    }));

    expect(issuesOf(schema.array(raw).safeParse([1, 2], { maxIssues: 2 }))).toHaveLength(2);
    expect(issuesOf(raw.safeParse(1, { maxIssues: 2 }))).toHaveLength(2);
  });

  it("passes the option to a custom parser", () => {
    const parse = vi.fn((value: unknown) => ({ success: true as const, data: value }));
    schema.raw({ type: "string" }, parse).safeParse("a", { maxIssues: 5 });
    expect(parse).toHaveBeenCalledWith("a", { maxIssues: 5 });
  });

  it("tries every union member without collecting all of its issues", () => {
    const first = counted();
    const items = schema.array(first.value);
    const loose = schema.array(schema.number());
    const input = Array.from({ length: 1_000 }, () => 1);

    expect(schema.anyOf(items, loose).safeParse(input, { maxIssues: 3 })).toEqual({
      success: true,
      data: input,
    });
    expect(schema.oneOf(items, loose).safeParse(input)).toEqual({ success: true, data: input });
    expect(first.parse).toHaveBeenCalledTimes(2);
  });

  describe("allOf", () => {
    const keys = Array.from({ length: 300 }, (_, index) => `b${index}`);
    const left = schema.object({ a: schema.string() });
    const right = schema.object(
      Object.fromEntries(keys.map((key) => [key, schema.string()])),
    ) as Schema;
    const known = { a: "a", ...Object.fromEntries(keys.map((key) => [key, "b"])) };

    it.each([1, 100])("accepts keys other members recognize with a limit of %i", (maxIssues) => {
      expect(schema.allOf(left, right).safeParse(known, { maxIssues })).toEqual(
        schema.allOf(left, right).safeParse(known),
      );
    });

    it.each([1, 100])(
      "still rejects a key no member recognizes with a limit of %i",
      (maxIssues) => {
        const result = schema.allOf(left, right).safeParse({ ...known, extra: 1 }, { maxIssues });

        expect(issuesOf(result)).toMatchObject([{ path: ["extra"], code: "unrecognized_key" }]);
      },
    );

    it("limits its issues", () => {
      const strict = schema.object({ a: schema.string() });
      const input = Object.fromEntries(keys.map((key) => [key, 1]));

      expect(
        issuesOf(schema.allOf(strict, strict).safeParse(input, { maxIssues: 5 })),
      ).toHaveLength(5);
    });
  });
});
