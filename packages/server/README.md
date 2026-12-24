# @askrjs/server

[![CI](https://github.com/askrjs/askr/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/askrjs/askr/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40askrjs%2Fserver.svg)](https://www.npmjs.com/package/@askrjs/server)

Build HTTP applications with Web `Request` and `Response` objects. `@askrjs/server` owns routing,
middleware, request binding, response helpers, OpenAPI contracts, probes, and server-side Askr
integration without depending on a particular runtime.

Use `@askrjs/node` to run an application on Node.js, or provide another adapter for a different
runtime.

The 0.5 release candidate uses one canonical import path per contract. See
[the complete API inventory and migration guide](docs/0.5.0-api.md).

## Install

```sh
npm install @askrjs/server
```

## Writing transport adapters

The core only sees Web `Request` and `Response` objects. A transport adapter
must cancel a streaming response body when its client socket closes and must
configure finite header/request timeouts for incomplete input. Neither guard
can be reconstructed safely after the adapter discards its socket lifecycle.

Adapter integration tests can import the dependency-free shared runner from
`@askrjs/server/testing`. Each callback must exercise the actual listening
adapter and client transport, honor the cleanup signal, and resolve only after
it observes the required transport event:

```ts
import { runAdapterConformance } from "@askrjs/server/testing";

await runAdapterConformance({
  async abortStreamingResponse(response, cleanup) {
    const server = await startAdapter({ fetch: async () => response });
    cleanup.addEventListener("abort", () => server.close(), { once: true });
    await abortClientAfterFirstResponseChunk(server.origin);
    await server.close();
  },
  async enforceRequestTimeout(app, cleanup) {
    const server = await startAdapter(app, {
      headersTimeout: 100,
      requestTimeout: 100,
    });
    cleanup.addEventListener("abort", () => server.close(), { once: true });
    await sendIncompleteRequestAndWaitForDisconnect(server.origin);
    await server.close();
  },
});
```

The runner supplies an infinite streaming response and a body-reading app,
observes `ReadableStream.cancel()` directly, bounds each exercise with a
deadline, and returns a frozen success report. A failure rejects with
`AdapterConformanceError` and a stable `code`; invalid exercises or deadlines
throw synchronously. Adapter-owned sockets and servers still belong in each
callback's `finally`/cleanup path.

## Create an application

```ts
import { createServerApp } from "@askrjs/server";
import { createRouter } from "@askrjs/server/router";
import { json } from "@askrjs/server/http";

const router = createRouter().get("/health", () => json({ status: "ok" }));
const app = createServerApp(router);

const response = await app.fetch(new Request("https://example.test/health"));
```

An application is a fetch-shaped object, so it can be tested directly and passed to any compatible
runtime adapter.

## Strict CSP nonces

`createCspNonce()` returns a request-memoized provider. Give the same provider
to `createAskrApp()` and a callback-based CSP policy so the header, page
renderer, deferred scripts, and runtime styles share one request nonce:

```ts
import { createAskrApp } from "@askrjs/server/askr";
import { createCspNonce, securityHeaders } from "@askrjs/server/middleware";

const nonce = createCspNonce();

const app = createAskrApp({
  // other application options
  cspNonce: nonce,
  middleware: [
    securityHeaders({
      contentSecurityPolicy: (ctx) => `default-src 'self'; style-src 'self' 'nonce-${nonce(ctx)}'`,
    }),
  ],
});
```

## Routing

Literal route paths infer their parameters for HTTP, WebSocket, and OpenAPI
handlers. Named wildcards capture the remaining path:

```ts
router.get("/objects/{*key}", (ctx) => {
  return ctx.ok({ key: ctx.params.key });
});
```

Route paths are absolute. Parameters must occupy an entire segment, parameter
names must be unique, and wildcards must be the final segment. Invalid patterns
are rejected during registration instead of being partially matched at runtime.
Exact and consuming matches take precedence over a trailing named wildcard that
would capture an empty string. A named wildcard can still capture the empty
remainder when no exact or consuming alternative matches.

## Explicit dependencies

Create application dependencies at the composition root and pass them into
route registration functions. Dependencies do not belong on request context
and there is no runtime service locator.

```ts
type AppDependencies = {
  db: Database;
  audit: AuditLog;
};

function registerUserRoutes(router: Router, deps: Pick<AppDependencies, "db" | "audit">) {
  router.get("/users/{id}", async (ctx) => {
    const user = await deps.db.users.find(ctx.params.id);
    if (!user) return ctx.notFound("User not found");

    await deps.audit.record("user.read", { id: user.id });
    return ctx.ok(user);
  });
}

const deps = createDependencies();
const router = createRouter();
registerUserRoutes(router, deps);
const app = createServerApp(router);
```

This keeps dependency ownership visible, makes route modules easy to test
with fakes, and reserves `ctx` for request-scoped capabilities.

## Model binding

`ctx.bind()` creates one flat model from the request. It reads each supported
body at most once and caches the resulting object for the rest of the request.

Sources are applied in this order; a later source replaces an earlier value
when both contain the exact same key:

| Priority | Source            | Bound values                                           |
| -------- | ----------------- | ------------------------------------------------------ |
| 1        | JSON or form body | JSON values, form strings, and uploaded `File` objects |
| 2        | Query string      | Strings; repeated keys become `string[]`               |
| 3        | Route parameters  | Decoded strings; these are authoritative               |

```ts
interface UpdateUserModel {
  id: string;
  name?: string;
  tag?: string | string[];
}

router.patch("/users/{id}", async (ctx) => {
  const model = await ctx.bind<UpdateUserModel>();
  // /users/42?tag=admin&tag=editor binds:
  // { ...body, tag: ["admin", "editor"], id: "42" }
  return ctx.ok(await users.update(model));
});
```

Supported bodies are:

- `application/json` and media types ending in `+json`; the value must be an
  object. Nested JSON values are preserved.
- `application/x-www-form-urlencoded`; repeated fields become arrays.
- `multipart/form-data`; text fields are strings and file fields are `File`
  objects. Repeated fields become arrays in their original order.

Body binding applies to any body-capable method; `GET` and `HEAD` never read a
body. Empty bodies contribute no values. Unsupported or missing media types
also contribute no body values and are left unread. Invalid JSON, a non-object
JSON root, malformed multipart data, or an already-consumed supported body
produces a `400 application/problem+json` response.

Framework-owned parsing is bounded to 1 MiB by default. Set
`createServerApp({ maxRequestBytes })` for the application or
`{ maxRequestBytes }` on a route; the route value wins. OpenAPI routes expose
the same override as `.maxRequestBytes(bytes)`. Oversized declared or streamed
bodies return an RFC 7807 `413 Payload Too Large`. Direct reads from
`ctx.request` remain application-owned.

Binding is intentionally shallow. It does not parse dotted keys, deep-merge
objects, coerce strings into numbers or booleans, or validate a schema. The
generic argument supplies only a TypeScript view of the result. Use explicit
validation after binding when values cross a trust boundary.

Request headers are deliberately excluded from the model. Read a required
header explicitly through `ctx.headers`, for example
`ctx.headers.get("if-match")`. Body, query, and route keys retain their original
casing, so collision precedence is case-sensitive.

## WebSocket upgrades

WebSocket routes are first-class routes, while the host runtime supplies the
transport-specific upgrade operation:

```ts
const router = createRouter();

router.ws("/rooms/{room}", (socket, ctx) => {
  socket.send(`joined:${ctx.params.room}`);
  const stop = socket.onMessage((message) => socket.send(message));
  socket.onClose(() => stop());
});

const app = createServerApp({
  router,
  websocket: {
    upgrade(request, handler, context) {
      return hostWebSocketUpgrade(request, (socket) => handler(socket, context));
    },
  },
});
```

The router owns path matching, params, middleware, and cancellation. The
`WebSocketAdapter` owns the runtime-specific handshake and socket lifecycle,
so Node, Bun, Deno, and edge adapters can each use their native upgrade API.
Without an adapter, a WebSocket route returns `501 Not Implemented`.

## Server-sent events

`createEventStream()` returns a streaming response plus ordered `send()` and
`comment()` methods. Always await or otherwise handle each write promise. The
configured `highWaterMark` bounds both the underlying stream queue and the
number of unresolved writes admitted at once; a producer that outruns that
limit receives a `DOMException` named `QuotaExceededError` and can stop, retry,
or wait for earlier writes to drain. Payload formatting is deferred until the
accepted write reaches stream capacity, and heartbeats are skipped while the
pending queue is full.

```ts
const events = createEventStream({ highWaterMark: 16 });

for (const item of updates) {
  await events.send({ event: "update", data: item });
}

return events.response;
```

## Authentication and cookies

Resolve one `AuthContext` per request and use shared requirement factories on
routes. Middleware and handlers receive the same context object through
`ctx.auth`:

```ts
import { requirePermission } from "@askrjs/auth";

router.get("/reports", (ctx) => ctx.ok({ subject: ctx.auth.principal?.id }), {
  auth: requirePermission("reports:read"),
});
```

Session establishment and revocation belong to the selected auth runtime. The
server retains low-level response primitives for challenges and cookies:

```ts
router.post("/login", async (ctx) => {
  const credentials = await ctx.bind();
  const token = await sessions.establish(credentials);
  if (!token) return ctx.challenge({ realm: "api" });

  return ctx.setCookie(ctx.noContent(), "sid", token, {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
  });
});
```

`registerAuthRoutes()` can add conventional JSON registration and session
routes to a `createApi()` definition. Credentials are read only from the
declared JSON body, never merged from the query string. The email is trimmed and
lowercased, and addresses that are malformed or longer than 254 characters are
rejected. Schema issues sent to clients, including those from request input, MCP
and page actions, are limited to 100. Successful mutations
return `{ authenticated, principal, session, tenant }`; an optional `revoke`
callback invalidates server-side state before the DELETE route clears its
cookie.

`challenge()` emits `WWW-Authenticate`. `setCookie()` and `clearCookie()` only
modify a response; they do not validate credentials or own session storage.

Applications can map every API access denial into their own complete response
envelope. The custom handler owns all headers, including authentication
challenges, and runs before route middleware and handlers:

```ts
const app = createServerApp({
  router,
  onAccessDenied(decision, ctx) {
    return ctx.problem(decision.reason === "unauthenticated" ? 401 : 403, "Access denied", {
      extensions: { code: decision.reason, violations: [] },
    });
  },
});
```

This produces an RFC 7807-compatible `application/problem+json` response while
retaining the application-owned `code` and `violations` extensions. Without a
custom handler, unauthenticated denials remain `401` with
`WWW-Authenticate: Bearer`; other denials remain `403`.

## Kubernetes-style probes

The server exposes these probe paths automatically:

- `/livez` — process liveness
- `/readyz` — dependency/readiness state
- `/startupz` — startup completion
- `/targetz` — an additional application-target check

Readiness, startup, and target checks can be supplied at boot:

```ts
const app = createServerApp({
  probes: {
    readyz: async () => ((await database.ping()) ? undefined : false),
    startupz: () => dependencies.initialized,
    targetz: () => dependencies.upstream.isHealthy(),
  },
});
```

Returning `false` or throwing produces `503`; returning nothing or `true`
produces `200`. A probe may also return its own `Response`. Explicit API routes
take precedence over the built-in paths.

## OpenAPI route definitions

Import the strict API registry from `@askrjs/server/openapi` when an HTTP route
belongs in the published contract. One fluent definition owns the handler,
dependency injection, and OpenAPI metadata:

```ts
import { requireUser } from "@askrjs/auth";
import { createApi, security } from "@askrjs/server/openapi";
import { schema } from "@askrjs/schema";

const api = createApi<AppDependencies>({
  info: { title: "Users API", version: "1.0.0" },
  securitySchemes: { bearer: security.httpBearer({ bearerFormat: "JWT" }) },
});

const User = api.schema(
  "User",
  schema.object({
    id: schema.uuid({ description: "User ID" }),
    name: schema.string(),
  }),
);

api
  .group("/api/users")
  .tags("Users")
  .get("/{id}", async (ctx, { users }) => {
    const user = await users.find(ctx.params.id);
    return user ? ctx.ok(user) : ctx.notFound("User not found");
  })
  .operationId("getUser")
  .summary("Get a user")
  .pathParam("id", schema.uuid())
  .access(requireUser(), security.require("bearer"))
  .ok(User)
  .notFound();

const router = api.createRouter(createDependencies());
const document = api.toOpenApiDocument();
```

The default `metadata: "inferred"` mode is a registration and migration
baseline. Missing operation IDs are derived from the method and path (`GET
/users/{id}` becomes `getUsersById`, and `/` becomes `getRoot`), an unauthored
summary is omitted, and a route without an explicit response receives
`default: { description: "Undocumented response" }`. Explicit metadata always
wins, and derived-ID collisions fail with both conflicting routes.

Finished public APIs should continue to author operation IDs, summaries, and
responses explicitly, as above. CI can enforce that contract with authored
mode:

```ts
const api = createApi({
  info: { title: "Users API", version: "1.0.0" },
  metadata: "authored",
});
```

Authored mode requires all three metadata elements; automatic `401` and `403`
access responses do not count as an authored response. Both modes reject blank
summaries, invalid or duplicate operation IDs, invalid responses, mismatched
path parameters, wildcards, and unresolved schema or security references.
Document generation does not execute handlers or construct dependencies. The
returned OpenAPI 3.1.2 object is deterministic and deeply frozen; YAML
serialization belongs to the CLI or another outer adapter.

Keep WebSockets, `CONNECT`, wildcard fallbacks, probes, and intentionally
undocumented routes on the generic router. Executable operations declare each
transport source independently:

```ts
api
  .post("/api/users/{id}", {
    input: {
      params: schema.object({ id: schema.uuid() }),
      query: schema.object({ notify: schema.optional(schema.string()) }),
      headers: schema.object({ "if-match": schema.string() }, { additionalProperties: true }),
      body: {
        schema: schema.object({ name: schema.string({ minLength: 1 }) }),
        mediaTypes: ["application/json"],
      },
    },
    documentation: {
      params: { id: {} },
      query: { notify: {} },
      headers: { "if-match": { description: "Quoted user version" } },
      body: { required: true },
    },
    handler: async (ctx, input, deps) => {
      return ctx.ok(await deps.users.update(input.params.id, input.body));
    },
  })
  .operationId("updateUser")
  .summary("Update a user")
  .ok(User);
```

Path parameters, query parameters, headers and the fields of url-encoded and
multipart bodies (declared request bodies and action forms) arrive as text. The
schema is offered that text first, so a parser that reads text itself receives it
unchanged. Only the values it rejects are converted, to the types their JSON
Schema advertises, and parsed again:

| Declared type       | Accepted text                                                               |
| ------------------- | --------------------------------------------------------------------------- |
| `integer`           | `0`, `-12`; no sign `+`, leading zeros, decimals, exponents or unsafe sizes |
| `number`            | JSON number syntax, such as `-1.5e2`, with a finite value                   |
| `boolean`           | exactly `true` or `false`                                                   |
| `array`             | repeated query keys or form fields, or comma-separated headers and paths    |
| `string` or a union | unchanged whenever a string is allowed                                      |

Numeric and boolean `enum` and `literal` values follow the same spellings, and
`optional`, `nullable`, unions, `additionalProperties` and named schema
components are supported. A single query value or form field becomes a one-item
array, and so does a single uploaded file where an array is declared; files are
otherwise untouched. A checkbox sends `on` unless it sets `value="true"`, and
sends nothing when unchecked. Anything else is left for the schema to reject with `422`, including `""`,
surrounding spaces and a repeated scalar query parameter; no text converts to
`null`. A strict `headers` object reads only the headers it declares. A request
that needs conversion runs the schema more than once, so parsers and transforms
must not have side effects. JSON bodies are never converted, and neither are
`ctx.bind()`, `ctx.params` or `ctx.query`.

Malformed declared transport input returns `400`. A body marked
`documentation.body.required: true` is also required at runtime.
Executable-schema rejection returns `422` with paths prefixed by `params`,
`query`, `headers`, or `body`.
A declared body is never derived from the flat `ctx.bind()` model. Response
parameters and request bodies are generated directly from these executable
schemas; optional `documentation` may add descriptions, examples, and parameter
metadata but cannot replace a schema. Schema-bearing route-builder methods are
reserved for intentionally unvalidated raw handlers. Response
validation is disabled by default; `validateResponses: true` enables it only
outside production.

## Page actions and request protection

`defineServerActions({ dependencies }, ...entries)` captures server dependencies
once and returns a frozen structural registry. Pair descriptors and handlers
with `handleAction(descriptor, handler)`; registries have no mutation phase. A page
route authorizes its browser-safe descriptors with `actions: [descriptor]`,
and `createAskrPageHandler({ registry, actions })` dispatches only descriptors
authorized by the matched page. Handlers receive route params, auth, policies,
the abort signal, validated input, and the captured dependencies.

Page actions use session-bound HMAC CSRF by default. The page render hydrates a
token which `<ActionForm>` posts as `_csrf` and enhanced `action()` calls send
as `x-askr-csrf-token`. Native success is a `303` to a same-origin matched
route. Native validation failure rerenders at `422` with submitted values and
field errors; enhanced requests receive the versioned JSON envelope and query
prefix invalidations. Successful handlers may return ordered `cookies`
instructions to set or clear cookies. Redirects are validated before cookies
are attached. Enhanced redirects are returned in the envelope so the browser
can perform full-document navigation after updating action state and
invalidations.

A redirect target counts as a matched route when core `matchRoute` matches it.
That includes paths that only a `fallback()` handles, such as
`/l/en/missing` under `page("/l/{lang}")` with a scoped fallback. These
redirects are accepted, and the response is the same as for any other
redirect. They render that section's not-found view, so outside production
(`NODE_ENV !== "production"`) the page handler logs one `console.warn` per
action and target path, in case the target is a typo:

```text
[Askr] Action "save-item" redirected to "/l/en/missing", which matches only a fallback route, not a page. It will render that section's not-found view; the redirect target may be a typo.
```

Production neither logs nor checks for these. A redirect that matches no route,
fallback included, still fails with `500 Action returned an invalid route redirect.`
So does a target whose normalized pathname starts with `//`.

`ActionForm` is the native, server-driven primitive. `action().submit()` is the
explicit client-driven primitive; forms are never intercepted automatically.
Both paths use the same descriptor, handler, validation, cookie, and redirect
contract. The default `csrf.sessionId` is `context.auth.session?.id`. Therefore,
an anonymous page receives no CSRF token and any action submission from it is
rejected with `403 A session is required for this action.`

Login, signup, and password-reset pages should establish an opaque, random
pre-authentication session in middleware before rendering, persist it in a
browser cookie, and expose its stable identifier through request state:

```ts
const actions = defineServerActions(
  {
    dependencies,
    csrf: {
      secret: process.env.ACTION_CSRF_SECRET,
      sessionId: (context) =>
        typeof context.state.preAuthSessionId === "string"
          ? context.state.preAuthSessionId
          : context.auth.session?.id,
    },
  },
  handleAction(login, loginHandler),
);
```

The resolver only selects an identity; it does not create or persist the guest
session. Do not use a fixed global value, and do not disable CSRF merely because
a form is pre-authentication. Protocol callbacks such as a SAML ACS remain
protocol routes rather than page actions.

`cors()` adds CORS headers for the origins you configure and answers preflight
requests. The application's own same-origin requests pass without those headers,
and other unlisted origins get `403`. It is not a defense against DNS rebinding:
a host name that an attacker points at your server is same-origin to the
browser. Accept only your own `Host` values, with `allowedHosts` in
`@askrjs/node` or a middleware that checks the `Host` header.

Generic API routes can opt into `csrf({ secret })` and
`rateLimit({ limit, windowMs })` middleware, which creates a private in-memory
fixed-window store capped at 10,000 active keys. The store prunes expired keys
before evicting the least recently used key at capacity; eviction forgets that
key's current quota. Size `maxEntries` for the trusted key cardinality, or pass a
custom `RateLimitStore` for adversarial, unbounded, shared, or distributed state.
Configure the single-process bound with
`createMemoryRateLimitStore({ now, maxEntries })`.
Form bodies read by `csrf()` remain available to `ctx.bind()` and declared
OpenAPI body parsing through the bounded framework body cache.
Rate-limit rejection emits
`429`, `Retry-After`, and `RateLimit-Limit`, `RateLimit-Remaining`, and
`RateLimit-Reset` headers.

## MCP servers

Import MCP primitives from `@askrjs/server/mcp`. Registration rejects duplicate
tools, resources, resource templates, and prompts so accidental replacement is
not order-dependent:

```ts
import { createMcpServer, registerMcpRoutes } from "@askrjs/server/mcp";
import { schema } from "@askrjs/schema";

const dependencies = { items: { find: async (id: string) => `item:${id}` } };
const mcp = createMcpServer<typeof dependencies>({
  name: "inventory",
  version: "1.0.0",
});

mcp.tool("find_item", { input: schema.object({ id: schema.string() }) }, async (ctx, input) => ({
  content: [{ type: "text", text: await ctx.dependencies.items.find(input.id) }],
}));

registerMcpRoutes(router, "/mcp", mcp, {
  dependencies,
  stateful: true,
  allowedOrigins: ["https://client.example"],
  allowedHosts: ["api.example"],
});
```

The HTTP adapter validates `Origin` and `Host`, requires JSON POST bodies, and
requires clients to advertise both JSON and server-sent events in `Accept`.
Request bodies are limited to 1 MiB, or to a lower application
`maxRequestBytes`. The `maxRequestBytes` option of `registerMcpRoutes` replaces
both limits for the MCP endpoint.

Stateful mode issues bounded, expiring session IDs and exposes an optional GET
event stream. Initialization negotiates the newest supported revision when a
client proposes a different revision; subsequent unsupported protocol headers
receive `400`. Session state is process-local, so stateful deployments require
request affinity even when a custom ID store is supplied.

## Optional telemetry

Applications may create one telemetry service with `@askrjs/otel` and pass it
at the composition root. The server does not install a telemetry backend or
import the optional package at runtime:

```ts
import { createTelemetry } from "@askrjs/otel";
import { createServerApp } from "@askrjs/server";

const telemetry = createTelemetry();
const app = createServerApp({ router, fallback: pages, telemetry });
```

The service receives nested request, route-match, API-operation, action,
query-prefetch, loader, and SSR spans. Trace context is extracted from request
headers when the service supports propagation. Structured server fields are
limited to request and trace IDs, route/action/operation identities, status,
and duration; request bodies, cookies, authorization values, CSRF tokens,
submitted fields, and auth principals are never forwarded.
