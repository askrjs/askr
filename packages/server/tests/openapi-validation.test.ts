import { describe, expect, it } from "vite-plus/test";
import { createApi, security } from "../src/openapi/index";
import { schema } from "@askrjs/schema";

function validRoute(api: ReturnType<typeof createApi>, path = "/items", id = "listItems") {
  return api
    .get(path, (ctx) => ctx.ok())
    .operationId(id)
    .summary("List items")
    .ok();
}

describe("OpenAPI strict validation", () => {
  it.each([
    [
      "missing operationId",
      (api: ReturnType<typeof createApi>) =>
        api
          .get("/x", (ctx) => ctx.ok())
          .summary("X")
          .ok(),
      /operationId is required/,
    ],
    [
      "invalid operationId",
      (api: ReturnType<typeof createApi>) =>
        api
          .get("/x", (ctx) => ctx.ok())
          .operationId("not valid")
          .summary("X")
          .ok(),
      /invalid operationId/,
    ],
    [
      "missing summary",
      (api: ReturnType<typeof createApi>) =>
        api
          .get("/x", (ctx) => ctx.ok())
          .operationId("x")
          .ok(),
      /summary is required/,
    ],
    [
      "missing response",
      (api: ReturnType<typeof createApi>) =>
        api
          .get("/x", (ctx) => ctx.ok())
          .operationId("x")
          .summary("X"),
      /at least one response/,
    ],
    [
      "wildcard",
      (api: ReturnType<typeof createApi>) => validRoute(api, "/x/*", "x"),
      /wildcard paths/,
    ],
    [
      "path mismatch",
      (api: ReturnType<typeof createApi>) => validRoute(api, "/x/{id}", "x"),
      /path parameters must exactly match/,
    ],
    [
      "extra path parameter",
      (api: ReturnType<typeof createApi>) =>
        validRoute(api, "/x", "x").pathParam("id", schema.string()),
      /path parameters must exactly match/,
    ],
    [
      "invalid status",
      (api: ReturnType<typeof createApi>) => validRoute(api).response(99),
      /invalid response status/,
    ],
    [
      "unresolved reference",
      (api: ReturnType<typeof createApi>) =>
        validRoute(api).ok(
          schema.raw({ $ref: "#/components/schemas/Missing" }, (value) => ({
            success: true,
            data: value,
          })),
        ),
      /unresolved schema reference/,
    ],
    [
      "unresolved security",
      (api: ReturnType<typeof createApi>) =>
        validRoute(api).access(() => ({ allowed: true }), security.require("missing")),
      /unresolved security scheme/,
    ],
    [
      "invalid component",
      (api: ReturnType<typeof createApi>) => {
        api.schema("bad name", schema.string());
        validRoute(api);
      },
      /invalid component name/,
    ],
    [
      "duplicate response",
      (api: ReturnType<typeof createApi>) => validRoute(api).ok(),
      /duplicate explicit response/,
    ],
    [
      "blank response description",
      (api: ReturnType<typeof createApi>) =>
        api
          .get("/x", (context) => context.ok())
          .operationId("x")
          .summary("X")
          .ok(undefined, { description: " " }),
      /response 200 description must not be blank/,
    ],
    [
      "blank response media type",
      (api: ReturnType<typeof createApi>) =>
        api
          .get("/x", (context) => context.ok())
          .operationId("x")
          .summary("X")
          .ok(schema.object({}), { mediaType: " " }),
      /response 200 media type must not be empty/,
    ],
  ])("should reject %s", (_name, define, expected) => {
    const api = createApi({ info: { title: "Invalid", version: "1" }, metadata: "authored" });
    define(api);
    expect(() => api.toOpenApiDocument()).toThrow(expected);
    expect(() => api.createRouter(undefined)).toThrow(expected);
  });

  it("should reject duplicate operation IDs and method/path pairs", () => {
    const ids = createApi({ info: { title: "Invalid", version: "1" } });
    validRoute(ids, "/a", "same");
    validRoute(ids, "/b", "same");
    expect(() => ids.toOpenApiDocument()).toThrow(/duplicate operationId/);

    const paths = createApi({ info: { title: "Invalid", version: "1" } });
    validRoute(paths, "/a", "one");
    validRoute(paths, "/a", "two");
    expect(() => paths.toOpenApiDocument()).toThrow(/duplicate method\/path pair/);
  });

  it("should derive deterministic registration metadata without inventing prose", () => {
    const api = createApi({ info: { title: "Inferred", version: "1" } });
    api.get("/users/{id}", (context) => context.ok()).pathParam("id", schema.string());
    api.get("/", (context) => context.ok());
    const first = api.toOpenApiDocument();
    const second = api.toOpenApiDocument();
    expect(first).toEqual(second);
    expect(first.paths["/users/{id}"].get).toMatchObject({
      operationId: "getUsersById",
      responses: { default: { description: "Undocumented response" } },
    });
    expect(first.paths["/users/{id}"].get).not.toHaveProperty("summary");
    expect(first.paths["/"].get?.operationId).toBe("getRoot");
  });

  it("should report derived operation ID collisions with both routes", () => {
    const api = createApi({ info: { title: "Collision", version: "1" } });
    api.get("/user-id", (context) => context.ok());
    api.get("/user/id", (context) => context.ok());
    expect(() => api.toOpenApiDocument()).toThrow(
      /operationId getUserId collides between GET \/user-id and GET \/user\/id/,
    );

    const resolved = createApi({ info: { title: "Resolved", version: "1" } });
    resolved.get("/user-id", (context) => context.ok());
    resolved.get("/user/id", (context) => context.ok()).operationId("getNestedUserId");
    expect(() => resolved.toOpenApiDocument()).not.toThrow();
  });

  it("should not count automatic access responses as authored responses", () => {
    const api = createApi({
      info: { title: "Authored", version: "1" },
      metadata: "authored",
      securitySchemes: { bearer: security.httpBearer() },
    });
    api
      .get("/private", (context) => context.ok())
      .operationId("getPrivate")
      .summary("Get private")
      .access(() => ({ allowed: false, reason: "unauthenticated" }), security.require("bearer"));
    expect(() => api.toOpenApiDocument()).toThrow(/at least one response is required/);
  });

  it("should reject duplicate definitions and parameters at finalization", () => {
    const api = createApi({ info: { title: "Invalid", version: "1" } });
    api.schema("Thing", schema.string());
    api.schema("Thing", schema.number());
    validRoute(api).queryParam("q", schema.string()).queryParam("q", schema.string());
    expect(() => api.toOpenApiDocument()).toThrow(/duplicate schema component Thing/);
  });
});

describe("OpenAPI path templates", () => {
  function itemApi(...routes: readonly (readonly ["get" | "delete", string, string])[]) {
    const api = createApi({ info: { title: "t", version: "1" } });
    for (const [method, path, name] of routes) {
      api[method](path, (ctx) => ctx.ok()).pathParam(name, schema.string());
    }
    return api;
  }

  it.each(["get", "delete"] as const)(
    "should reject a %s path that differs from another only in parameter names",
    (method) => {
      const api = itemApi(["get", "/a/{id}", "id"], [method, "/a/{name}", "name"]);
      expect(() => api.toOpenApiDocument()).toThrow(
        /\/a\/\{name\} and \/a\/\{id\} differ only in parameter names/,
      );
    },
  );

  it("should accept one template with several methods beside a static sibling", () => {
    const api = itemApi(["get", "/a/{id}", "id"], ["delete", "/a/{id}", "id"]);
    api.get("/a/new", (ctx) => ctx.ok());
    expect(Object.keys(api.toOpenApiDocument().paths).sort()).toEqual(["/a/new", "/a/{id}"]);
  });
});
