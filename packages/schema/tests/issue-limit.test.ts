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

describe("allOf of strict objects", () => {
  const fields = Array.from({ length: 200 }, (_, index) => `field${index}`);
  const left = schema.object({ a: schema.string() });
  const right = schema.object(
    Object.fromEntries(fields.map((key) => [key, schema.string()])),
  ) as Schema;
  const both = schema.allOf(left, right);
  const known = { a: "a", ...Object.fromEntries(fields.map((key) => [key, "b"])) };
  const extra = Object.fromEntries(
    Array.from({ length: 5_000 }, (_, index) => [`extra${index}`, 0]),
  );

  it("reports the same unknown keys in the same order with and without a limit", () => {
    const input = { ...known, ...extra };
    const full = issuesOf(both.safeParse(input));

    expect(full.map((entry) => entry.path[0])).toEqual(Object.keys(extra));
    expect(issuesOf(both.safeParse(input, { maxIssues: 100 }))).toEqual(full.slice(0, 100));
  });

  it("builds the unknown-key issues it reports, not one for every unknown key", () => {
    const input = { ...known, ...extra };
    const freeze = vi.spyOn(Object, "freeze");
    try {
      both.safeParse(input, { maxIssues: 100 });
      // Every issue and its path are frozen.
      expect(freeze.mock.calls.length).toBeLessThan(1_000);
    } finally {
      freeze.mockRestore();
    }
  });

  it("parses each property of a valid value once", () => {
    const { parse, value } = counted();
    const combined = schema.allOf(schema.object({ a: value }), schema.record(schema.string()));

    expect(combined.safeParse(known, { maxIssues: 1 }).success).toBe(true);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("lets a replaced safeParse run", () => {
    const refused = { path: [], code: "custom", message: "No." };
    const replaced = {
      ...schema.object({ a: schema.string() }),
      safeParse: () => ({ success: false as const, issues: [refused] }),
    };

    expect(issuesOf(schema.allOf(replaced).safeParse({ a: "a" }))).toEqual([refused]);
  });
});

describe("key suggestions for input with many unknown keys", () => {
  const user = schema.object({ email: schema.string() });
  const contact = schema.object({ email: schema.optional(schema.string()) });
  const suggestions = (result: ReturnType<Schema["safeParse"]>) =>
    issuesOf(result).filter((issue) => issue.message.includes("Did you mean")).length;
  const typos = Array.from({ length: 200 }, () => ({ emial: "a" }));
  const flat = {
    emial: "a",
    ...Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`k${index}`, 0])),
    emai: "b",
  };

  it.each([
    ["object", user],
    ["allOf", schema.allOf(schema.object({}), user)],
  ])("should suggest only for the first unknown keys of an %s", (_name, value) => {
    const issues = issuesOf(value.safeParse(flat));
    const messageFor = (key: string) => issues.find((issue) => issue.path[0] === key)?.message;

    expect(messageFor("emial")).toBe('Unknown key. Did you mean "email"?');
    expect(messageFor("emai")).toBe("Unknown key.");
    // Every unknown key is still reported.
    expect(issues.filter((issue) => issue.code === "unrecognized_key")).toHaveLength(202);
  });

  it.each([
    ["array", schema.array(contact), typos],
    ["record", schema.record(contact), { ...typos }],
    ["array of allOf", schema.array(schema.allOf(schema.object({}), contact)), typos],
    [
      "nullable in an object",
      schema.object({ list: schema.nullable(schema.array(contact)) }),
      {
        list: typos,
      },
    ],
  ])("should share 100 suggestions across an %s", (_name, value, input) => {
    expect(suggestions(value.safeParse(input))).toBe(100);
    // The next parse has its own.
    expect(suggestions(value.safeParse(input))).toBe(100);
    expect(issuesOf(value.safeParse(input))).toHaveLength(200);
  });

  it.each([
    ["anyOf", schema.anyOf(contact, schema.object({ name: schema.string() }))],
    ["oneOf", schema.oneOf(contact, schema.object({ name: schema.string() }))],
  ])("should keep suggestions that %s attempts do not report", (_name, union) => {
    const value = schema.object({ list: schema.array(union), user: contact });

    expect(suggestions(value.safeParse({ list: typos, user: { emial: "a" } }))).toBe(1);
  });

  it("should keep suggestions for keys that another allOf member knows", () => {
    const named = schema.object({ name: schema.string() });
    const item = schema.allOf(schema.allOf(contact, schema.object({})), named);
    const value = schema.object({ list: schema.array(item), user: contact });
    const list = Array.from({ length: 200 }, () => ({ name: "a" }));

    expect(suggestions(value.safeParse({ list, user: { emial: "a" } }))).toBe(1);
  });
});
