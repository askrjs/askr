import { describe, expect, it } from "vite-plus/test";
import { generationWarnings } from "../src/generate/formats";
import {
  expectClientsToTypecheck,
  expectClientToTypecheck,
  generateFrom,
  jsonContent,
  loadClient,
  ref,
  responseChecker,
  returns,
  spec,
  type Json,
} from "./helpers/openapi-client";

const string = { type: "string" };
/** A member as `schema.allOf` writes it: without `additionalProperties: false`. */
const member = (name: string, type: Json = string) => ({
  type: "object",
  properties: { [name]: type },
  required: [name],
});
const strict = (name: string) => ({ ...member(name), additionalProperties: false });
/** What `schema.allOf` writes for objects that reject unknown keys. */
const composed = (...allOf: Json[]) => ({ type: "object", allOf, unevaluatedProperties: false });

async function check(schemas: Json, cases: Record<string, [Json, unknown[], unknown[]]>) {
  const paths: Json = {};
  for (const [name, [schema]] of Object.entries(cases)) paths[`/${name}`] = returns(name, schema);
  const files = await generateFrom(spec(schemas, paths));
  const accepts = await responseChecker(files);
  for (const [name, [, valid, invalid]] of Object.entries(cases)) {
    for (const value of valid)
      expect(await accepts(name, value), `${name} ${JSON.stringify(value)}`).toBe(true);
    for (const value of invalid)
      expect(await accepts(name, value), `${name} ${JSON.stringify(value)}`).toBe(false);
  }
  return files;
}

describe("allOf with unevaluatedProperties: false", { timeout: 60_000 }, () => {
  const ab = { a: "a", b: "b" };
  const abc = { ...ab, c: "c" };

  it("rejects keys that no member declares, whatever the members are", async () => {
    const invalid = [{ ...ab, x: 1 }, { a: "a" }, { b: "b" }, { a: 1, b: "b" }, "a", null, []];
    const files = await check(
      {
        Strict: strict("a"),
        // As a document from another tool writes it.
        Silent: member("a"),
        Pair: composed(ref("Strict"), member("b")),
        Alias: ref("Silent"),
      },
      {
        inline: [composed(member("a"), member("b")), [ab], invalid],
        strictReference: [composed(ref("Strict"), member("b")), [ab], invalid],
        silentReference: [composed(ref("Silent"), member("b")), [ab], invalid],
        aliasReference: [composed(ref("Alias"), member("b")), [ab], invalid],
        composedReference: [composed(ref("Pair"), member("c")), [abc], [ab, { ...abc, x: 1 }]],
        component: [ref("Pair"), [ab], invalid],
        nested: [composed(composed(member("a"), member("b")), member("c")), [abc], [ab]],
        nestedUnknown: [composed(composed(member("a")), member("b")), [ab], [{ ...ab, x: 1 }]],
        nestedPlain: [{ allOf: [composed(ref("Silent")), member("b")] }, [ab], [{ a: "a" }]],
        plainInside: [composed({ allOf: [ref("Silent")] }, member("b")), [ab], [{ ...ab, x: 1 }]],
        single: [composed(ref("Silent")), [{ a: "a" }], [ab, {}]],
        empty: [composed({}, member("a")), [{ a: "a" }], [ab, "a"]],
        onlyEmpty: [composed({}), [{}], [{ a: 1 }, 1, null]],
        // The component keeps accepting other keys where it is used by itself.
        alone: [ref("Silent"), [ab], [{ b: "b" }]],
      },
    );

    await expectClientToTypecheck(files);
  });

  it("keeps the unknown keys that a member's additionalProperties accepts", async () => {
    const open = { ...member("b"), additionalProperties: true };
    const numbers = { type: "object", additionalProperties: { type: "integer" } };
    const files = await check(
      { Open: open, Numbers: numbers },
      {
        open: [composed(member("a"), open), [{ ...ab, x: 1 }], [{ a: "a" }]],
        openReference: [composed(member("a"), ref("Open")), [{ ...ab, x: 1 }], [{ a: "a" }]],
        typed: [composed({}, numbers), [{}, { x: 1 }], [{ x: "x" }]],
        typedReference: [composed({}, ref("Numbers")), [{ x: 1 }], [{ x: "x" }]],
      },
    );

    await expectClientToTypecheck(files);
  });

  it("accepts a union member whose objects say what they do with other keys", async () => {
    const union = { anyOf: [{ ...member("b"), additionalProperties: true }, strict("c")] };
    const files = await check(
      { Union: union },
      {
        inlineUnion: [
          composed(member("a"), union),
          [
            { ...ab, x: 1 },
            { a: "a", b: "b" },
          ],
          [{ a: "a" }, { b: "b" }, { a: "a", c: "c" }],
        ],
        unionReference: [composed(member("a"), ref("Union")), [ab], [{ a: "a", c: "c" }]],
        orNull: [
          composed(member("a"), {
            anyOf: [{ ...member("b"), additionalProperties: true }, { type: "null" }],
          }),
          [ab],
          [{ a: "a" }, null],
        ],
        closingBranch: [
          composed({}, { anyOf: [composed(member("a"), member("b")), strict("c")] }),
          [ab, { c: "c" }],
          [{ a: "a" }, { ...ab, x: 1 }],
        ],
        oneOfStrict: [
          composed({}, { oneOf: [strict("a"), ref("Union")] }),
          [{ a: "a" }, { c: "c" }],
          [{ a: "a", x: 1 }],
        ],
      },
    );

    await expectClientToTypecheck(files);
  });

  it("rejects null when every member would accept it", async () => {
    const orNull = (name: string) => ({
      anyOf: [{ ...member(name), additionalProperties: true }, { type: "null" }],
    });
    const files = await check(
      { OrNull: orNull("a"), Both: composed(ref("OrNull"), orNull("b")) },
      {
        one: [composed(orNull("a")), [{ a: "a" }, { a: "a", x: 1 }], [null, {}, 1]],
        two: [composed(ref("OrNull"), orNull("b")), [ab], [null, { a: "a" }]],
        nested: [composed(composed(orNull("a"))), [{ a: "a" }], [null]],
        component: [ref("Both"), [ab], [null]],
        branch: [{ anyOf: [composed(orNull("a")), string] }, [{ a: "a" }, "s"], [null]],
      },
    );

    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type * as T from "./operations";
// @ts-expect-error The schema says it is an object.
export const one: T.OneResponse200 = null;
// @ts-expect-error The schema says it is an object.
export const two: T.TwoResponse200 = null;
`,
      },
    ]);
  });

  it("validates request bodies and leaves read-only properties out of them", async () => {
    const id = { type: "string", readOnly: true };
    const files = await generateFrom(
      spec(
        { Id: member("id", id), Named: composed(ref("Id"), member("name")) },
        {
          "/users": {
            post: {
              operationId: "createUser",
              requestBody: jsonContent(ref("Named")),
              responses: { "200": jsonContent(ref("Named")) },
            },
          },
        },
      ),
    );
    const createApiClient = await loadClient(files);
    const client = createApiClient({
      baseUrl: "https://example.test",
      fetch: async () => Response.json({ id: "1", name: "n" }),
    });

    expect((await client.createUser({ body: { name: "n" } })).ok).toBe(true);
    for (const body of [{ name: "n", x: 1 }, { name: "n", id: "1" }, {}])
      expect((await client.createUser({ body })).ok, JSON.stringify(body)).toBe(false);
    await expectClientToTypecheck(files);
  });

  it.each([
    ["a oneOf member", composed({ oneOf: [member("a"), member("b")] })],
    ["a nullable member", composed({ ...member("a"), nullable: true })],
    ["a string member", composed(string)],
    ["a member that refers to a union", composed(ref("Union"))],
    ["sibling properties", { ...composed(member("a")), properties: { b: string } }],
    ["no type", { allOf: [member("a")], unevaluatedProperties: false }],
    ["a plain object", { ...member("a"), unevaluatedProperties: false }],
    ["a schema for them", { ...composed(member("a")), unevaluatedProperties: string }],
  ])("is still rejected with %s", async (_name, schema) => {
    const union = { anyOf: [member("a"), member("b")] };
    await expect(
      generateFrom(spec({ Union: union }, { "/a": returns("a", schema) })),
    ).rejects.toThrow(/unevaluatedProperties|Unsupported JSON validation keyword/);
  });
});

describe("a schema that says nothing", { timeout: 60_000 }, () => {
  const anything = [null, true, 0, "", [], [1, {}], {}, { a: { b: 1 } }];

  it("is unknown and accepts every value, wherever it is", async () => {
    const files = await check(
      {
        Anything: {},
        Described: { description: "d", "x-note": 1, format: "custom" },
        Holder: {
          type: "object",
          properties: { required: {}, optional: {}, ref: ref("Anything") },
          required: ["required"],
          additionalProperties: false,
        },
      },
      {
        root: [{}, anything, []],
        component: [ref("Anything"), anything, []],
        described: [ref("Described"), anything, []],
        holder: [
          ref("Holder"),
          [{ required: null }, { required: 1, optional: [], ref: {} }],
          [{}, { required: 1, x: 1 }],
        ],
        items: [{ type: "array", items: {} }, [[], anything], [{}, null]],
        values: [{ type: "object", additionalProperties: {} }, [{}, { a: [1] }], [1, []]],
        described_values: [
          { type: "object", additionalProperties: { description: "d" } },
          [{ a: null }],
          [1],
        ],
        choice: [{ anyOf: [{}, string] }, anything, []],
        both: [{ allOf: [{}, string] }, ["a"], [1]],
        nullable: [{ nullable: true }, anything, []],
      },
    );

    expect(files["schemas.ts"]).toContain("export type Anything = unknown;");
    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type { Holder } from "./schemas";
export const holder: Holder = { required: 1, optional: "a", ref: null };
// @ts-expect-error The required property may hold anything but must be there.
export const missing: Holder = {};
`,
      },
    ]);
  });

  it("warns about a format that it cannot check without a type", () => {
    const document = spec({ Id: { format: "uuid" } });

    expect(generationWarnings(document)).toEqual([
      'format "uuid" without a type is not checked; first found at #/components/schemas/Id/format',
    ]);
  });

  it("can be a request body, a parameter and a property beside an index signature", async () => {
    const files = await generateFrom(
      spec(
        {},
        {
          "/a": {
            post: {
              operationId: "send",
              parameters: [{ name: "q", in: "query", schema: {} }],
              requestBody: jsonContent({
                type: "object",
                properties: { a: {} },
                additionalProperties: string,
              }),
              responses: { "200": jsonContent({}) },
            },
          },
        },
      ),
    );

    await expectClientToTypecheck(files);
  });

  it.each([
    ["required", { required: ["a"] }],
    ["minLength", { minLength: 1 }],
    ["not", { not: {} }],
  ])("is not one with %s", async (_name, schema) => {
    await expect(generateFrom(spec({}, { "/a": returns("a", schema) }))).rejects.toThrow(
      /without a type/,
    );
  });
});

describe("a type array with null", { timeout: 60_000 }, () => {
  it("applies the other keywords to the part that is not null", async () => {
    const files = await check(
      {},
      {
        text: [
          { type: ["string", "null"], minLength: 2, pattern: "^a" },
          ["ab", null],
          ["a", "bb", 1],
        ],
        count: [{ type: ["null", "integer"], minimum: 1 }, [1, null], [0, 1.5, "1"]],
        list: [{ type: ["array", "null"], items: string, minItems: 1 }, [["a"], null], [[], [1]]],
        object: [
          { ...strict("a"), type: ["object", "null"] },
          [{ a: "a" }, null],
          [{}, { a: "a", b: 1 }],
        ],
      },
    );

    await expectClientToTypecheck(files);
  });

  it.each([
    ["a keyword of another type", { type: ["string", "null"], minimum: 1 }],
    ["null alone", { type: ["null"], minLength: 1 }],
  ])("still rejects %s", async (_name, schema) => {
    await expect(generateFrom(spec({}, { "/a": returns("a", schema) }))).rejects.toThrow(
      /Unsupported JSON validation keyword/,
    );
  });
});

describe("an operationId that is not a JavaScript name", { timeout: 60_000 }, () => {
  const get = (operationId: string, extra: Json = {}) => ({
    get: { operationId, ...extra, responses: { "200": jsonContent(string) } },
  });
  const names = {
    "users.list": "usersList",
    "get-user": "getUser",
    "a b/c:d": "aBCD",
    ".hidden.": "hidden",
    "2fa.enable": "_2faEnable",
    "café.crème": "caféCrème",
    valid_$1: "valid_$1",
  };

  it("names the client method and keeps the types apart", async () => {
    const paths = Object.fromEntries(Object.keys(names).map((id, at) => [`/${at}`, get(id)]));
    const files = await generateFrom(spec({ UsersListResponse200: string }, paths));
    const client = (await loadClient(files))({
      baseUrl: "https://example.test",
      fetch: async () => Response.json("ok"),
    });

    for (const name of Object.values(names)) expect((await client[name]()).ok, name).toBe(true);
    expect(files["operations.ts"]).toContain("type UsersListResponse200_2 = string;");
    await expectClientToTypecheck(files);
  });

  it("names the builder of a grouped operation the same way", async () => {
    const paths = { "/a": get("users.get", { "x-adapter-group": "users" }) };

    const files = await generateFrom(spec({}, paths));

    expect(files["api.ts"]).toContain("group0.usersGet()");
    await expectClientToTypecheck(files);
  });

  it("gives the same client whatever the order of the document", async () => {
    const paths = { "/a": get("users.list"), "/b": get("Users.list") };
    const reversed = { "/b": paths["/b"], "/a": paths["/a"] };

    expect(await generateFrom(spec({}, reversed))).toEqual(await generateFrom(spec({}, paths)));
  });

  it.each([
    ["users.list", "usersList"],
    ["users.list", "users-list"],
  ])("rejects %s beside %s, naming both", async (first, second) => {
    const paths = { "/a": get(first), "/b": get(second) };

    await expect(generateFrom(spec({}, paths))).rejects.toThrow(
      `"${first}" and "${second}" both name the client method usersList`,
    );
  });

  it.each(["...", "__proto__."])("rejects %s, which gives no name", async (id) => {
    await expect(generateFrom(spec({}, { "/a": get(id) }))).rejects.toThrow(/client method/);
  });

  it("accepts it on an operation that is left out of the client", async () => {
    const redirect = { get: { operationId: "my-providerProviderLogin", responses: { "302": {} } } };

    const files = await generateFrom(spec({}, { "/a": get("a"), "/b": redirect }));

    expect(files["api.ts"]).not.toContain("ProviderLogin");
  });
});

describe("a list of schemas that is empty", { timeout: 60_000 }, () => {
  it.each([
    ["allOf", { allOf: [] }],
    ["allOf", { type: "object", allOf: [], unevaluatedProperties: false }],
    ["oneOf", { oneOf: [] }],
    ["anyOf", { anyOf: [] }],
  ])("is rejected where it is: %s", async (keyword, schema) => {
    await expect(generateFrom(spec({ Empty: schema }))).rejects.toThrow(
      `${keyword} needs at least one schema at #/components/schemas/Empty/${keyword}`,
    );
  });
});

describe("an enum or const beside a type array", { timeout: 60_000 }, () => {
  it("accepts null only when they list it", async () => {
    const type = ["string", "null"];
    const files = await check(
      {},
      {
        listed: [{ type, enum: ["a", null] }, ["a", null], ["b"]],
        unlisted: [{ type, enum: ["a"] }, ["a"], [null, "b"]],
        constant: [{ type, const: "a" }, ["a"], [null, "b"]],
        onlyNull: [{ type, enum: [null] }, [null], ["a"]],
      },
    );

    await expectClientsToTypecheck([
      {
        files,
        consumer: `import type * as T from "./operations";
export const listed: T.ListedResponse200 = null;
// @ts-expect-error null is not in the enum.
export const unlisted: T.UnlistedResponse200 = null;
// @ts-expect-error null is not the const.
export const constant: T.ConstantResponse200 = null;
`,
      },
    ]);
  });
});

describe("types that only the validators of a client use", { timeout: 60_000 }, () => {
  const mixed = (properties: Json) => ({
    type: "object",
    properties,
    additionalProperties: string,
  });
  const flags = { flag: { type: "boolean" }, count: { type: "integer" } };

  it("do not count as unused", async () => {
    let long: Json = mixed(flags);
    for (let depth = 0; depth < 3; depth++) long = mixed({ [`level${depth}`]: long });
    const nested = { type: "object", properties: { a: mixed(flags) } };
    const grouped = { get: { ...returns("grouped", nested).get, "x-adapter-group": "g" } };

    const clients = [
      await generateFrom(spec({}, { "/nested": returns("nested", nested) })),
      await generateFrom(spec({}, { "/long": returns("long", long), "/group": grouped })),
    ];

    expect(clients[1]!["api.ts"]).toContain("Shared$");
    // The helper compiler has `noUnusedLocals` on.
    await expectClientsToTypecheck(clients.map((files) => ({ files })));
  });
});
