import { describe, expect, it } from "vite-plus/test";
import { repairIndexSignatures } from "../src/generate/index-signatures";
import {
  expectClientsToTypecheck,
  generateFrom,
  jsonContent,
  ref,
  returns,
  spec,
  type Json,
} from "./helpers/openapi-client";

const map = (of: Json) => ({ type: "object", additionalProperties: of });
const node = (properties: Json, index: Json) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: index,
});
const consumer = `import type * as T from "./schemas";
declare const child: T.Node;
export const built: T.Node = { child };
export const keyed: T.Node = { child, more: { a: child } };
// @ts-expect-error Other keys hold maps of nodes.
export const wrong: T.Node = { child, more: 1 };
`;

describe("recursive schemas with additionalProperties", { timeout: 60_000 }, () => {
  it("type-check and accept what the schema does", async () => {
    const schemas = { Node: node({ child: ref("Node") }, map(ref("Node"))) };
    const grouped = {
      get: { ...returns("grouped", ref("Node")).get, "x-adapter-group": "g" },
    };
    const inline = node({ child: ref("Node") }, map(ref("Node")));
    const files = await generateFrom(
      spec(schemas, {
        "/a": {
          post: {
            operationId: "send",
            requestBody: jsonContent(ref("Node")),
            responses: { "200": jsonContent(inline) },
          },
        },
        "/b": grouped,
        "/c": returns("list", { type: "array", items: inline }),
      }),
    );

    await expectClientsToTypecheck([{ files, consumer }]);
  });

  it("type-check where a property is a map or a list that leads back", async () => {
    const files = await generateFrom(
      spec({
        Mapped: node({ child: map(ref("Mapped")) }, map({ type: "integer" })),
        Listed: node({ child: { type: "array", items: ref("Listed") } }, map({ type: "integer" })),
        Either: node({ child: ref("Either") }, { anyOf: [map({ type: "integer" }), string] }),
      }),
    );

    await expectClientsToTypecheck([{ files }]);
  });

  it("writes names and literals with a dollar sign as they are", async () => {
    const literals = ["$$", "$&", "$'", "$`"];
    const files = await generateFrom(
      spec({
        Node: node(
          { child: ref("Node") },
          {
            anyOf: [
              map(ref("Node")),
              { type: "string", enum: literals },
              { type: "object", properties: { $$typeof: string }, required: ["$$typeof"] },
            ],
          },
        ),
      }),
    );
    const uses = literals.map(
      (value, at) => `export const v${at}: T.Node = { child, more: ${JSON.stringify(value)} };`,
    );

    await expectClientsToTypecheck(
      [
        {
          files,
          consumer: `import type * as T from "./schemas";
declare const child: T.Node;
export const typed: T.Node = { child, more: { $$typeof: "a" } };
${uses.join("\n")}
`,
        },
      ],
      [false],
    );
  });

  it("changes no signature that compiles beside one that does not", async () => {
    const files = await generateFrom(
      spec({
        D: { type: "object", properties: { p0: {} }, required: ["p0"] },
        F: {
          type: "object",
          properties: { p0: { allOf: [ref("D"), { type: "object", properties: { p0: string } }] } },
          additionalProperties: { anyOf: [map(string), map(ref("F"))] },
        },
        Menu: {
          type: "object",
          properties: { title: string },
          required: ["title"],
          additionalProperties: ref("Menu"),
        },
      }),
    );

    await expectClientsToTypecheck(
      [
        {
          files,
          consumer: `import type * as T from "./schemas";
declare const menu: T.Menu;
export const deep: T.Menu = menu["more"]!.more!;
`,
        },
      ],
      [false],
    );
  });

  it("names the types that no union can repair", () => {
    const source = `export type Bad = {
  "a": string;
  [key: string]: number;
};

export type Other = With$Properties<string, number>;

type With$Properties<P, T> = T | P;
`;

    expect(repairIndexSignatures({ "schemas.ts": source })).toEqual({
      files: { "schemas.ts": source },
      broken: ["Bad"],
    });
  });

  it("leaves the conditional type where it compiles", async () => {
    const files = await generateFrom(
      spec({
        Menu: {
          type: "object",
          properties: { title: string },
          additionalProperties: ref("Menu"),
        },
      }),
    );

    expect(files["schemas.ts"]).not.toContain("Union$Properties");
    await expectClientsToTypecheck([{ files }]);
  });
});

const string = { type: "string" };
