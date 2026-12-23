import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vite-plus/test";
import { schema, type Schema } from "../src/index";

const a = () => schema.object({ a: schema.string() });
const b = () => schema.object({ b: schema.string() });
const c = () => schema.object({ c: schema.string() });
const inputs = [
  {},
  { a: "a", b: "b", c: "c" },
  { a: "a", b: "b", c: "c", x: 1 },
  { a: "a", b: "b" },
  { a: "a" },
];

// A reference as `createApi().schema()` makes one.
const reference = (name: string, target: Schema): Schema => ({
  jsonSchema: { $ref: `#/components/schemas/${name}` },
  safeParse: (value) => target.safeParse(value),
  target,
});

describe("allOf members that name their target", () => {
  const open = schema.allOf(a()).jsonSchema.allOf;

  it("are written open, through further references", () => {
    const value = schema.allOf(reference("B", reference("A", a())));

    expect(value.jsonSchema.allOf).toEqual(open);
    expect(value.jsonSchema.unevaluatedProperties).toBe(false);
  });

  it("are written open when they are optional", () => {
    const value = schema.allOf(schema.optional(schema.optional(reference("A", a()))));

    expect(value.jsonSchema.allOf).toEqual(open);
    expect(value.jsonSchema.unevaluatedProperties).toBe(false);
  });

  it("stay a reference when they are nullable or name no closed schema", () => {
    const named = reference("A", a());

    expect(schema.nullable(named).target).toBeUndefined();
    expect(
      schema.allOf(reference("R", schema.record(schema.string()))).jsonSchema,
    ).not.toHaveProperty("unevaluatedProperties");
  });

  it("do not make it run forever when references name each other", () => {
    const first = { ...reference("A", a()) };
    const second = reference("B", first);
    Object.assign(first, { target: second });

    expect(schema.allOf(second).jsonSchema.allOf).toEqual([second.jsonSchema]);
  });
});

describe("allOf members that are closed only on their own", () => {
  const cases: [string, Schema][] = [
    ["a nested allOf", schema.allOf(schema.allOf(a(), b()), c())],
    ["a twice nested allOf", schema.allOf(schema.allOf(schema.allOf(a()), b()), c())],
    ["an optional object", schema.allOf(schema.optional(a()), schema.allOf(b(), c()))],
  ];

  it.each(cases)("accepts the same values as its JSON Schema with %s", (_name, value) => {
    const validate = new Ajv2020({ strict: false }).compile(value.jsonSchema);
    for (const input of inputs)
      expect(validate(input), JSON.stringify(input)).toBe(value.safeParse(input).success);
  });
});
