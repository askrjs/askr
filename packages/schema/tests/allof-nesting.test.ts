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
