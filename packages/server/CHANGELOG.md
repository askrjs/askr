# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

### Breaking

- `cors` lets the application's own same-origin requests through when their
  origin is not configured, instead of answering 403. A request is same-origin
  when the browser sends `Sec-Fetch-Site: same-origin`, or, without that header,
  when `Origin` matches the request URL. Do not use `cors` to block your own
  pages from a route; use `csrf` or authorization.
- Because of this, `cors` with an allowlist no longer happens to stop writes
  from a DNS-rebound host, which the browser treats as same-origin. To stop
  them, accept only your own `Host` values: set `allowedHosts` in
  `@askrjs/node`, or check the `Host` header in a middleware.
- `cors` adds `Vary: Origin` to responses for requests without `Origin`, so a
  shared cache does not serve them to cross-origin callers.
- `createAskrApp` answers 404 to every method on an unknown path under the API
  prefix. Methods other than `GET` and `HEAD` got 405 or, for `OPTIONS`, 204. A
  known path now answers 405 to `GET` when it has no `GET` route, and its `Allow`
  header no longer lists a `GET` that does not exist.
- Answer MCP `-32601 Method not found` for a `resources/*` or `prompts/*` method
  that the server does not have, such as `resources/subscribe`. It ran the
  resource or prompt handler. Call `resources/read` or `prompts/get` instead.
- OpenAPI definitions reject two paths that differ only in parameter names, such
  as `/a/{id}` and `/a/{name}`, which OpenAPI forbids. `createRouter()` and
  `toOpenApiDocument()` throw. Give the parameter the same name in both.

### Added

- `WebSocketLike` has `bufferedAmount` and `drain()`, so a handler can stop sending to a slow
  reader instead of queuing without limit. Your own implementations of `WebSocketLike`, such as
  test doubles, must add both.

### Fixed

- Match route paths that contain spaces, non-ASCII or other characters that a
  URL percent-encodes, such as `/café` and `/a b`. They answered 404 before.
- Keep the memory rate-limit store fast when it is full. Every new key searched
  all entries.
- Keep one MCP change listener for each session. A repeated
  `notifications/initialized` added another one, which used memory and sent every
  list-changed notification again.
- Apply `registerMcpRoutes({ maxRequestBytes })` above the application limit.
  Larger requests answered 413.
- Without `maxRequestBytes` on `registerMcpRoutes`, a request body sent without
  `Content-Length` now keeps a lower application limit.
- `csrf()` answers 400, not 500, to a `multipart/form-data` body that cannot be
  parsed.
- `createAskrApp` passes `actions.randomSecret` on to the action registry. It was
  ignored.
- Answer an `AuthRouteError` thrown by `issuer.issue` or `redirect` with its
  status, as one thrown by `register` or `authenticate` is. It answered 500.
- `app.fetch` answers a failed `HEAD` request without a body.
- MCP `tools/list` sends each tool schema once. It repeated them under `input`
  and `output`, which are not part of the protocol. Read `inputSchema` and
  `outputSchema`.
- Convert the text fields of url-encoded and multipart bodies to the types a
  declared body schema advertises, by the rules that apply to query parameters,
  for API operations and for action forms. They were rejected with 422. Repeated
  fields fill declared arrays, and a single field or file becomes a one-item
  array. JSON bodies are unchanged. A schema that converts text itself still
  receives the text first. An action converts the fields of an input that is
  itself a named component; a component used inside an action's input is not
  converted.

## 0.8.0 - 2026-12-23

### Breaking

- Limit registration and sign-in email addresses to 254 characters. Accounts with
  longer addresses now get 422 at sign-in. The limit on these routes is fixed.
  Their OpenAPI request schema gains `maxLength: 254`, so committed OpenAPI files
  and generated clients change.
- Response validation with `schema.email()` from this release of
  `@askrjs/schema` also fails for longer addresses; set `maxLength` to allow them.
- Return one issue for a registration or sign-in body that is not an object, and
  list at most 10 unexpected fields.
- Send at most 100 schema issues to a client: for invalid request input, MCP
  tool arguments, tool output and prompt arguments, page actions (including
  their field errors), and development response validation.
- A page action redirect whose normalized pathname starts with `//` now fails
  with `500 Action returned an invalid route redirect.`
- `safeRedirect` now returns the fallback for a path whose normalized pathname
  starts with `//`, including the provider login `returnTo`.
- With `@askrjs/auth` from this release, `context.auth.scopes` comes only from
  the token's `scope` claim. See that package's changelog before upgrading.

### Fixed

- The OpenAPI document for `schema.allOf` no longer makes standard validators
  refuse data that the server accepts. A component that rejects unknown keys is
  written inline and open where it is a member of the `allOf`, which then has
  `unevaluatedProperties: false`; the component itself stays closed. Only
  documents with such a member change. Needs the matching `@askrjs/schema`.
- Accept declared integer, number, boolean and single-value array params, query
  and headers. They previously answered 422 to every request. Schemas that already
  accepted the text receive it unchanged.
- Answer 422 when a declared input fails without issues, instead of running the
  handler without it.
- Ignore undeclared headers for a strict `headers` input instead of rejecting every
  request that carries `Host`.
- Stop parsing request input, MCP arguments and output, action values and
  validated responses once 100 schema issues are found, instead of building them
  all first. This needs `@askrjs/schema` with `safeParse(value, { maxIssues })`;
  older versions behave as before. Path segments longer than 256 characters are
  shortened in issues sent to clients, and a long action field no longer hides
  the errors of later fields.
- Match MCP resource templates faster. What matches, and the variables a handler
  receives, are unchanged.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

## 0.5.1 - 2026-11-28

### Fixed

- Preserve the core render status in page responses.

## 0.5.0 - 2026-10-10

### Breaking

- Give every Server contract one canonical import path. Review all 214 baseline
  name/path pairs and retain 87 deliberate contracts. Root exports now cover the
  application and adapter contracts; routing, HTTP, middleware, auth, OpenAPI,
  MCP, Askr integration, and adapter testing use their dedicated entry points.
- Remove standalone status shortcuts, `defineRoutes`, public body readers,
  media parsing utilities, schema re-exports, and redundant supporting types.
  Use context status methods, `createRouter`, `ctx.bind`, direct Schema imports,
  and types derived from their supported owners. Rename context `bad` to
  `badRequest` and `serverError` to `internalServerError`.
- See [the complete API decisions and migration guide](docs/0.5.0-api.md).

### Fixed

- Enforce a stricter request-size limit on cached body reads. Abort stalled reads
  promptly, preserve their cause through model binding, and release reader locks
  without waiting for application cancellation hooks.
- Cancel suppressed HEAD bodies and downstream responses discarded by middleware,
  including responses that arrive after a middleware failure. Preserve transferred
  bodies and delivered clones.
- Retire middleware continuations after completion, including synchronous returns
  followed by queued microtasks.
- Reject invalid route, fallback, access-denial, and error-handler response values.
  Invalid access-denial values no longer fall through to the protected handler.
  Propagate a failing error handler once per request instead of invoking it again
  at enclosing middleware boundaries.
- Report invalid health-probe return values as unavailable.
- Make benchmark fixtures dispatch actual registered routes and check their types.

### Added

- Add exclusive provider-session configuration to `createAskrApp`, with reserved
  login/callback/session/logout routes, same-origin mutation protection, safe
  interaction problems and request-bound server token access. SSR and session
  JSON share a minimal identity projection. See
  [provider-session wiring](docs/provider-sessions.md).
- Coverage floors for request dispatch/body ownership and the broader unit suite;
  normal packed-install runtime and strict declaration checks. See
  [0.5 hardening evidence](docs/0.5.0-hardening.md) for the exercised scenarios,
  observed costs, and qualification still pending.

### Development

- First-party development workflows use Vite+; specialized compiler, runtime,
  browser, and package checks remain part of validation.

## 0.4.1 - 2026-09-30

### Fixed

- Encode non-Latin-1 route metadata before placing it in the `x-askr-head`
  response header, preventing HTTP 500 responses for Unicode titles and
  descriptions.
- Percent-encode Unicode redirect locations while preserving existing percent
  escapes, so internationalized paths produce valid `Location` headers.
