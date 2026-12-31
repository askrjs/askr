# Changelog

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Align the package version with the coordinated Askr release.

## 0.9.0 - 2026-12-24

### Added

- `bufferedAmount` and `drain()` on WebSocket connections, for backpressure towards slow readers.
- `ETag` and `Last-Modified` on static files served by `serve()`. A matching `If-None-Match` or
  `If-Modified-Since` is answered 304, so unchanged `no-cache` files are no longer sent again.

### Fixed

- Serve no dotfiles from the static asset root. Files and directories whose name starts with a
  dot now answer 404, apart from `.well-known`. Rename a file that a page needs. Links inside the
  root are still followed.
- Answer 404 when the requested path is spelled differently from the file on disk, as a file system
  that ignores case allows. Such a path passed an `assets.exclude` that named the directory. A Mac
  now also answers 404, as Linux does, for a composed (NFC) request of a decomposed (NFD) name.
- Give `assets.exclude` the resolved path of the requested file, so that one predicate covers every
  way of writing the path. A file path ending in `/` is no longer served.
- Answer a request that offers another protocol, such as `Upgrade: h2c`, as an ordinary HTTP
  request when `websocket` is enabled. It was rejected with 403 and lost its body.
- Send the headers of a `text/event-stream` response at once, so `EventSource` opens before the
  first event.
- Pause the input of a closed `connectMcpStdio()` connection when nothing else reads it, so a
  process whose stdin pipe is still open can exit. Adding a `data` listener reads it again.
- Serve HTTP/2 requests, which name their host in `:authority`. They were answered 400 or 500.
- Give a request received over TLS an `https` URL when `baseUrl` is not set. A handler behind
  `node:https` saw `http` URLs; set `baseUrl` if you want another origin.
- Answer 404 for a path spelled differently from the files on disk also when it goes through a
  symbolic link inside the asset root. Links are still followed.

## 0.8.0 - 2026-12-23

### Added

- The `shutdownTimeout` option for `serve()` and `listen()`.

### Fixed

- Give a POST, PUT, PATCH or DELETE that carries no body a `null` request body, as
  `app.fetch` does. Optional declared bodies and body-less provider logout no longer answer 400.
- Finish `server.close()`, `serve().close()` and SIGTERM while an event stream is open. The
  signal of a `text/event-stream` answer to a GET now aborts as soon as shutdown starts. Other
  in-flight requests, including streamed answers to a POST, have `shutdownTimeout` milliseconds (default 5 000) before their signals
  abort, and are then cut off; connections still open one second after an abort are destroyed.
- Keep draining when the first OS signal arrives during a programmatic `close()`.
- Deliver WebSocket messages and close events that arrive before the handler subscribes. A
  socket that sends more than 256 messages or 1 MiB (or `maxPayload`, if larger) before
  `onMessage` is subscribed now closes with code 1008.
  A close is delivered after the held messages, and waits for them at most 30 seconds. Once a
  handler has returned without subscribing to messages, they are discarded instead.
- Close the socket with 1011 when an asynchronous WebSocket listener rejects. The unhandled rejection previously ended the process.

### Changed

- Refresh the `ws` dependency to 8.23.4.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.
- Include Node declarations when importing `@askrjs/node/mcp` on its own, including with TypeScript 7.

## 0.5.1 - 2026-11-28

### Tests

- Verify pending Node response writes wait for drain.

## 0.5.0 - 2026-10-10

### Breaking changes

- Name the supported root exports explicitly. Remove `normalizeClientAddress`,
  `ConnectNext` and `NodeWebSocketOptions`; use the peer header or derive nested
  types from `NodeHandler` and `ListenOptions` as described in
  [the complete API inventory](docs/0.5.0-api.md).

### Fixed

- Dispose startup abort hooks and WebSocket ownership when native `listen` throws.
- Release failed response writers and bounded WebSocket rejections without waiting
  for application cancellation promises; cancel stalled or late upgrade bodies.
- Cancel late HTTP responses and bodies rejected by Node's header validation;
  clear partial application headers before writing the minimal error response.
- Allocate the bounded MCP line buffer before installing abort hooks, so a setup allocation error leaves no hooks behind.
- Prevent MCP dispatch after shutdown or cancellation while authentication waits.
- Contain asynchronous diagnostic and protocol-output stream failures, including writes pending when
  the MCP connection closes.
- Correct the documented default WebSocket origin policy and the README router example.

### Validation

- Add real-socket ownership regressions, MCP framing/recovery cases, V8 source
  coverage and strict installed-package checks with TypeScript 6 and 7.
- Ship migration and hardening evidence with the package. Align qualification
  types to Node 24 and update compatible development tooling advisories.

### Development

- First-party development workflows use Vite+; specialized compiler, runtime,
  browser, and package checks remain part of validation.
