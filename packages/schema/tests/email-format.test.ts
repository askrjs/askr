import { describe, expect, it } from "vite-plus/test";
import { schema } from "../src/index";

/** An address of exactly `length` characters with a conventional shape. */
function address(length: number): string {
  const domain = "@example.test";
  return `${"a".repeat(length - domain.length)}${domain}`;
}

describe("email format", () => {
  it.each([
    "ada@example.test",
    "ada.lovelace+notes@mail.eu.example.co.uk",
    "o'brien@example.test",
    "用户@例子.公司",
    "josé@bücher.example",
    "ada@xn--bcher-kva.example",
  ])("should accept %s", (value) => {
    expect(schema.email().safeParse(value)).toMatchObject({ success: true });
  });

  it.each([
    "",
    "ada",
    "@example.test",
    "ada@",
    "ada@localhost",
    "ada@.test",
    "ada@example.",
    "ada@@example.test",
    "ada@example@example.test",
    "ada lovelace@example.test",
    "ada@example .test",
    "ada@example.test\n",
    "ada\u00a0@example.test",
  ])("should reject %j", (value) => {
    expect(schema.email().safeParse(value)).toMatchObject({
      success: false,
      issues: [{ code: "invalid_string" }],
    });
  });

  it("should limit addresses to 254 characters by default", () => {
    const email = schema.email();

    expect(email.safeParse(address(254))).toMatchObject({ success: true });
    expect(email.safeParse(address(255))).toMatchObject({
      success: false,
      issues: [{ code: "too_big" }],
    });
    expect(email.jsonSchema).toMatchObject({ format: "email", maxLength: 254 });
    expect(schema.string({ format: "email" }).jsonSchema).toMatchObject({ maxLength: 254 });
    expect(schema.string().jsonSchema).not.toHaveProperty("maxLength");
  });

  it("should honor an author-set maximum length above or below the default", () => {
    const longer = schema.email({ maxLength: 320 });
    const shorter = schema.email({ maxLength: 20 });

    expect(longer.safeParse(address(320))).toMatchObject({ success: true });
    expect(longer.safeParse(address(321))).toMatchObject({ success: false });
    expect(longer.jsonSchema).toMatchObject({ maxLength: 320 });
    expect(shorter.safeParse(address(21))).toMatchObject({ success: false });
    expect(shorter.jsonSchema).toMatchObject({ maxLength: 20 });
  });

  it("should validate a large value under an author-set limit", () => {
    const email = schema.email({ maxLength: 1_000_000 });
    const value = `a@${".".repeat(200_000)} x`;
    const started = performance.now();

    expect(email.safeParse(value)).toMatchObject({ success: false });
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 120_000);
});

describe("string length limits", () => {
  it("should not put the default email limit below an author-set minimum", () => {
    const email = schema.email({ minLength: 300 });

    expect(email.safeParse(address(300))).toMatchObject({ success: true });
    expect(email.safeParse(address(400))).toMatchObject({ success: true });
    expect(email.safeParse(address(299))).toMatchObject({ issues: [{ code: "too_small" }] });
    expect(email.jsonSchema).not.toHaveProperty("maxLength");
    expect(schema.email({ minLength: 254 }).jsonSchema).toMatchObject({ maxLength: 254 });
  });

  it.each([
    ["ab", undefined],
    ["😀😀", undefined],
    ["abc", "too_big"],
    ["😀😀a", "too_big"],
    ["abcd", "too_big"],
    ["abcde", "too_big"],
    ["😀".repeat(50), "too_big"],
  ])("should count code points against maxLength for %j", (value, code) => {
    const result = schema.string({ maxLength: 2 }).safeParse(value);

    expect(result.success ? undefined : result.issues[0]?.code).toBe(code);
  });

  it("should report a value below a minimum that exceeds the maximum as too small", () => {
    expect(schema.string({ minLength: 10, maxLength: 2 }).safeParse("abcde")).toMatchObject({
      issues: [{ code: "too_small" }],
    });
  });
});

describe("large issue lists", () => {
  const items = Array.from({ length: 200_000 }, () => "x");
  const list = schema.array(schema.number());

  it.each([
    ["object property", schema.object({ items: list }), { items }],
    ["additional property", schema.record(list), { items }],
    ["array item", schema.array(list), [items]],
  ] as const)("should return every issue for a nested %s", (_name, value, input) => {
    const result = value.safeParse(input);

    expect(result.success ? 0 : result.issues.length).toBe(200_000);
  });

  it("should return every issue for a schema-valued additional property", () => {
    const value = schema.object({}, { additionalProperties: list });
    const result = value.safeParse({ items });

    expect(result.success ? 0 : result.issues.length).toBe(200_000);
  });
});

describe("unknown key suggestions", () => {
  it.each([
    ["nam", "name"],
    ["names", "name"],
    ["nmae", "name"],
    ["na😀me", "name"],
    ["na😀e", "name"],
    ["ic", "ic😀"],
    ["ic😀😀", "ic😀"],
  ])("should suggest the declared key for %s", (key, declared) => {
    const result = schema
      .object({ [declared]: schema.optional(schema.string()) })
      .safeParse({ [key]: "x" });

    expect(result.success ? "" : result.issues[0]?.message).toBe(
      `Unknown key. Did you mean ${JSON.stringify(declared)}?`,
    );
  });

  it("should check a very long unknown key against many declared fields", () => {
    const fields = Object.fromEntries(
      Array.from({ length: 2_000 }, (_, index) => [
        `field${index}`,
        schema.optional(schema.string()),
      ]),
    );
    const value = schema.object(fields);
    const input = { ["k".repeat(1_000_000)]: "x" };
    const started = performance.now();

    expect(value.safeParse(input)).toMatchObject({ issues: [{ message: "Unknown key." }] });
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 120_000);
});
