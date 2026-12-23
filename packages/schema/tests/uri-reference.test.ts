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
});
