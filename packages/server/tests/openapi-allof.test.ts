import { schema } from "@askrjs/schema";
import { describe, expect, it } from "vite-plus/test";
import { createApi } from "../src/openapi";

type Json = Record<string, any>;

function published(build: (api: ReturnType<typeof createApi>) => ReturnType<typeof schema.allOf>) {
  const api = createApi({ info: { title: "t", version: "1" } });
  const value = build(api);
  api.post("/a", { handler: () => new Response() }).response(200, value);
  const document = api.toOpenApiDocument() as unknown as Json;
  return {
    value,
    schema: document.paths["/a"].post.responses["200"].content["application/json"].schema as Json,
    components: document.components.schemas as Json,
  };
}

const user = () => schema.object({ id: schema.integer() });
const role = () => schema.object({ role: schema.string() });
const openObject = (name: string, type: string) => ({
  type: "object",
  properties: { [name]: { type } },
  required: [name],
});

describe("allOf with a closed component as a member", () => {
  it("writes the member open and closes the whole, leaving the component closed", () => {
    const result = published((api) => schema.allOf(api.schema("User", user()), role()));

    expect(result.schema).toEqual({
      type: "object",
      allOf: [openObject("id", "integer"), openObject("role", "string")],
      unevaluatedProperties: false,
    });
    expect(result.components.User.additionalProperties).toBe(false);
    expect(result.value.safeParse({ id: 1, role: "x" }).success).toBe(true);
  });

  it("closes the whole when every member is a component", () => {
    const result = published((api) =>
      schema.allOf(api.schema("User", user()), api.schema("Role", role())),
    );

    expect(result.schema).toEqual({
      type: "object",
      allOf: [openObject("id", "integer"), openObject("role", "string")],
      unevaluatedProperties: false,
    });
  });

  it("opens a component that names another and one that is itself an allOf", () => {
    const result = published((api) => {
      const alias = api.schema("Alias", api.schema("User", user()));
      const pair = api.schema("Pair", schema.allOf(alias, role()));
      return schema.allOf(pair, schema.object({ x: schema.string() }));
    });

    expect(result.schema).toEqual({
      type: "object",
      allOf: [
        { allOf: [openObject("id", "integer"), openObject("role", "string")] },
        openObject("x", "string"),
      ],
      unevaluatedProperties: false,
    });
    expect(result.components.Pair.unevaluatedProperties).toBe(false);
  });

  it("writes an optional component member open", () => {
    const result = published((api) =>
      schema.allOf(schema.optional(api.schema("User", user())), role()),
    );

    expect(result.schema).toEqual({
      type: "object",
      allOf: [openObject("id", "integer"), openObject("role", "string")],
      unevaluatedProperties: false,
    });
  });

  it("keeps readOnly and writeOnly on the members it writes open", () => {
    const result = published((api) => {
      const secret = schema.object({
        id: schema.string({ readOnly: true }),
        password: schema.string({ writeOnly: true }),
      });
      return schema.allOf(api.schema("Secret", secret), role());
    });

    const written = result.schema.allOf.find((item: Json) => item.properties.id);
    expect(written.properties.id.readOnly).toBe(true);
    expect(written.properties.password.writeOnly).toBe(true);
  });

  it("accepts a component that refers to itself through an allOf", () => {
    const result = published((api) => {
      const next = schema.raw({ $ref: "#/components/schemas/Node" }, (input) => ({
        success: true,
        data: input,
      }));
      const node = api.schema(
        "Node",
        schema.allOf(user(), schema.object({ next: schema.optional(next) })),
      );
      return schema.allOf(node, role());
    });

    expect(result.schema.unevaluatedProperties).toBe(false);
    expect(result.schema.allOf[0].allOf[1].properties.next).toEqual({
      $ref: "#/components/schemas/Node",
    });
    expect(result.value.safeParse({ id: 1, role: "x", next: {} }).success).toBe(true);
  });

  it("keeps the reference to a component that is open or closed only inside a union", () => {
    const result = published((api) =>
      schema.allOf(
        api.schema("Scores", schema.record(schema.integer())),
        schema.nullable(api.schema("User", user())),
      ),
    );

    expect(result.schema).toEqual({
      allOf: [
        { $ref: "#/components/schemas/Scores" },
        { anyOf: [{ $ref: "#/components/schemas/User" }, { type: "null" }] },
      ],
    });
  });
});
