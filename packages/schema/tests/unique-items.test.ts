import { describe, expect, it } from "vite-plus/test";
import { schema } from "../src/index";

const anyValue = schema.raw<unknown>({}, (data) => ({ success: true, data }));
const uniqueValues = schema.array(anyValue, { uniqueItems: true });

describe("uniqueItems with strings that look like the values around them", () => {
  it.each([
    ["arrays", [["a,string:b"], ["a", "b"]]],
    ["objects", [{ a: 'x,"b":string:y' }, { a: "x", b: "y" }]],
    ["a string and a number", [["1,number:2"], ["1", 2]]],
  ])("should accept distinct %s", (_name, value) => {
    expect(uniqueValues.safeParse(value)).toMatchObject({ success: true });
  });

  it("should let allOf report values that only look equal", () => {
    const list = (value: readonly string[]) =>
      schema.object({
        list: schema.raw<unknown>({}, () => ({ success: true, data: value })),
      });

    expect(
      schema.allOf(list(["a,string:b"]), list(["a", "b"])).safeParse({ list: 0 }),
    ).toMatchObject({ success: false, issues: [{ path: ["list"], code: "conflicting_value" }] });
  });
});

describe("uniqueItems work under maxIssues", () => {
  const items = (reads: number[]) =>
    [1, 1, 2].map((value, index) => ({
      get value() {
        reads.push(index);
        return value;
      },
    }));

  it("should not compare items once another issue fills the limit", () => {
    const reads: number[] = [];
    const list = schema.array(anyValue, { uniqueItems: true, minItems: 5 });

    expect(list.safeParse(items(reads), { maxIssues: 1 })).toMatchObject({
      success: false,
      issues: [{ code: "too_small" }],
    });
    expect(reads).toEqual([]);
  });

  it("should stop comparing at the first repeated item", () => {
    const reads: number[] = [];

    expect(uniqueValues.safeParse(items(reads), { maxIssues: 1 })).toMatchObject({
      success: false,
      issues: [{ code: "not_unique" }],
    });
    expect(reads).toEqual([0, 1]);
  });
});

describe("uniqueItems with dates and sparse arrays", () => {
  const parses = (value: unknown) => uniqueValues.safeParse(value).success;

  it("should tell dates apart by their time", () => {
    expect(parses([new Date(0), new Date(1)])).toBe(true);
    expect(parses([new Date(0), new Date(0)])).toBe(false);
    expect(parses([{ at: new Date(0) }, { at: new Date(1) }])).toBe(true);
    expect(parses([new Date(0), {}])).toBe(true);
    expect(parses([new Date(0), "1970-01-01T00:00:00.000Z"])).toBe(true);
  });

  it("should treat a hole as the undefined that reading it gives", () => {
    // oxlint-disable-next-line no-sparse-arrays
    expect(parses([, undefined])).toBe(false);
    // oxlint-disable-next-line no-sparse-arrays
    expect(parses([[,], [undefined]])).toBe(false);
    // oxlint-disable-next-line no-sparse-arrays
    expect(parses([[,], []])).toBe(true);
    // oxlint-disable-next-line no-sparse-arrays
    expect(
      parses([
        [1, , 3],
        [1, 3],
      ]),
    ).toBe(true);
  });

  it("should let allOf report dates that differ", () => {
    const at = (time: number) =>
      schema.object({
        at: schema.raw<Date>({}, () => ({ success: true, data: new Date(time) })),
      });

    expect(schema.allOf(at(0), at(1)).safeParse({ at: 0 })).toMatchObject({
      success: false,
      issues: [{ path: ["at"], code: "conflicting_value" }],
    });
  });
});
