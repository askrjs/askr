import { describe, expect, it } from "vite-plus/test";
import { schema } from "../src/index";

const reference = schema.string({ format: "uri-reference" });

describe("uri-reference format", () => {
  it.each([
    "",
    "about:blank",
    "https://example.com/problems/out-of-stock?lang=en#detail",
    "https://user:secret@[2001:db8::1]:8080/a",
    "http://[v1.a:b]/",
    "urn:isbn:0451450523",
    "//example.com/path",
    "/problems/1",
    "../problem",
    "problem",
    "?page=2",
    "#section",
    "a/b:c",
    "%E2%9C%93",
  ])("should accept %j", (value) => {
    expect(reference.safeParse(value).success).toBe(true);
  });

  it.each([
    "a b",
    "line\nbreak",
    "caf\u00e9",
    "back\\slash",
    "{template}",
    "%zz",
    "%2",
    "a#b#c",
    "1:a",
    ":a",
    "a[0]",
    "http://[nope]/",
    "http://[::1/",
    "http://host:port/",
  ])("should reject %j", (value) => {
    const result = reference.safeParse(value);
    expect(result.success).toBe(false);
  });

  it("should project the format into JSON Schema", () => {
    expect(reference.jsonSchema).toMatchObject({ type: "string", format: "uri-reference" });
  });

  // A backtracking match needs tens of seconds for these; one pass needs none.
  it.each([
    ["a newline after a fragment", (a: string) => `//${a}#${a}\n`],
    ["a newline after a query", (a: string) => `//${a}?${a}\n`],
    ["a second number sign", (a: string) => `//${a}#${a}#`],
    ["a bad escape at the end", (a: string) => `${a}?${a}#${a}%`],
    ["many user info separators", (a: string) => `//${a}${"@".repeat(a.length)} `],
    ["many port separators", (a: string) => `//${a}${":".repeat(a.length)}x`],
    ["many brackets", (a: string) => `//${"[".repeat(a.length)}${a}`],
    ["many scheme separators", (a: string) => `${a}${":".repeat(a.length)}[`],
  ])(
    "should reject %s in linear time",
    (_name, build) => {
      const value = build("a".repeat(100_000));
      const started = performance.now();

      expect(reference.safeParse(value).success).toBe(false);
      expect(performance.now() - started).toBeLessThan(1_000);
    },
    120_000,
  );
});
