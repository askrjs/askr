# @askrjs/node

[![CI](https://github.com/askrjs/askr/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/askrjs/askr/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40askrjs%2Fnode.svg)](https://www.npmjs.com/package/@askrjs/node)

Run an `@askrjs/server` application on Node.js. The adapter translates Node HTTP messages at the
boundary while the application continues to use Web `Request` and `Response` objects.

## Install

```sh
npm install @askrjs/server @askrjs/node
```

## Create a Node handler

```ts
import { createServer } from "node:http";
import { createServerApp } from "@askrjs/server";
import { createRouter } from "@askrjs/server/router";
import { json } from "@askrjs/server/http";
import { createNodeHandler } from "@askrjs/node";

const app = createServerApp({
  router: createRouter().get("/health", () => json({ status: "ok" })),
});

createServer(createNodeHandler(app, { baseUrl: "http://localhost:3000" })).listen(3000);
```

`createNodeHandler` also works as Connect middleware because it accepts an optional `next`
callback. It preserves streaming bodies, repeated `Set-Cookie` headers, aborts, backpressure,
status text, and HEAD responses. `next` receives adapter failures; application responses, including
`404`, remain owned by the `ServerApp` and do not fall through.

`router.trace` and `router.connect` routes, and OpenAPI `trace` operations, are never reached on
Node. A Web `Request` cannot carry `TRACE` or `CONNECT`, so the adapter answers `TRACE` with `400`,
and Node does not pass `CONNECT` to request handlers.

Every dispatched request includes `CLIENT_ADDRESS_HEADER` (`x-askr-client-address`) set from the
TCP socket peer. The adapter overwrites a client-supplied value and does not interpret
`X-Forwarded-For`, so applications can use this header for direct-listener IP controls without
trusting attacker-controlled forwarding metadata. Deployments behind a reverse proxy see the
proxy peer by default. Supporting original client addresses requires an explicit trusted-proxy
boundary; do not read `X-Forwarded-For` directly in application code.

Every handler must have a trusted URL boundary. Pass `baseUrl` when the external origin is fixed,
or `allowedHosts` when the request `Host` determines the origin. Host names are canonicalized and
compared case-insensitively; entries without a port allow that host on any port, while entries with
a port require that exact authority. Absolute-form request targets must retain the trusted origin,
and ambiguous network-path targets are rejected.

The handler also serves `node:http2` and TLS servers. An HTTP/2 request is named by `:authority`,
which follows the same host rules and reaches the application as the `host` header; a `Host` header
that disagrees with it is rejected. Without `baseUrl`, a request received over TLS has an `https`
URL.

## Listen directly

```ts
import { listen } from "@askrjs/node";

const server = await listen(app, {
  port: 3000,
  requestTimeout: 120_000,
  headersTimeout: 60_000,
  keepAliveTimeout: 5_000,
});
server.close();
```

`listen()` and `serve()` apply timeout options during `http.Server` construction and configure
Node's incomplete-connection check interval no slower than the smallest finite request/header
timeout (capped at one second). This makes the authored values enforceable for stalled headers and
bodies instead of relying on Node's much slower default checking interval. Use explicit finite
`requestTimeout` and `headersTimeout` values in production; `0` retains Node's disable semantics.

Pass an `AbortSignal` to integrate shutdown with your process lifecycle.

### Shutdown

`server.close()`, `serve().close()`, an aborted `signal` and the OS signals handled by `serve`
all shut down the same way. The server stops accepting connections, closes idle ones, and closes
each remaining connection after its response.

An event stream answering a `GET` is an open-ended subscription, which `EventSource` reconnects,
so its `request.signal` aborts as soon as shutdown starts. This includes `context.sse()` on a
`GET` route and the MCP notification stream. All other in-flight requests, including a
`text/event-stream` answer to a `POST` such as a streamed reply, have `shutdownTimeout`
milliseconds (default 5 000) to finish before their signals abort. Either way, a connection still
open one second after the abort is destroyed.

So `close()` settles within `shutdownTimeout` plus one second (six seconds by default), or
`websocket.closeTimeout` if that is longer, plus the time your application's own `close()` takes.
With only `GET` event streams open it does not wait for `shutdownTimeout`. A second delivery of the
same OS signal exits immediately.

Enable the built-in `ws` transport with `websocket: true`. It defaults to a
1 MiB maximum message payload with compression disabled; pass
`websocket: { closeTimeout, maxPayload, maxRejectionBodyBytes, perMessageDeflate }` to override
those settings. Rejected upgrade bodies are capped at 64 KiB by default. Shutdown gives clients five
seconds to complete the close handshake by default, then terminates any remaining connections.
A request offering another protocol, such as `Upgrade: h2c`, is answered over HTTP/1.1 unless you
add your own `upgrade` listener to the server.

`send` queues without blocking. A handler that can produce data faster than a client reads it
should wait, or memory grows with the backlog:

```ts
router.ws("/feed", async (socket, context) => {
  for await (const update of updates(context.signal)) {
    socket.send(update);
    if (socket.bufferedAmount > 1_048_576) await socket.drain();
  }
});
```

`drain()` resolves once everything sent so far has been written, and also when the connection
closes, so stop on `context.signal`.

Upgrades require an `Origin`. The request origin is allowed by default; set
`websocket.allowedOrigins` to a canonical allowlist when trusted browser origins differ from the
application origin.

A handler may await before it subscribes. Messages received before the first `onMessage` are held
and then delivered in order, and a close that happened meanwhile is delivered after them, whichever
listener was subscribed first. Up to 256 messages and 1 MiB (or `maxPayload`, if larger) are held;
past either limit the socket closes with code 1008 and the held messages are dropped.

Once the handler has returned or failed without subscribing to messages, they are no longer held:
they are discarded, the socket stays open, and a later `onMessage` receives only what arrives
after it. A handler that subscribes from a timer or callback should return a promise that resolves
after it has subscribed. A close waits at most 30 seconds behind held messages; after that they are
dropped and the close is delivered.

```ts
router.ws("/echo", (socket) => {
  socket.onMessage((message) => socket.send(message));
});

const server = await listen(createServerApp({ router }), { websocket: true });
```

A handler or listener that throws or rejects closes its socket with code 1011.

Route matching, authentication, and middleware complete before the handshake.
Rejected upgrades preserve the application response, and shutdown closes active
sockets.

## Serve a production application

```ts
import { serve } from "@askrjs/node";

const running = await serve(app, {
  port: 3000,
  assets: {
    root: "./dist/client",
    exclude: (pathname) => pathname.startsWith("/files/"),
  },
});

await running.close();
```

`serve` handles static assets and closes both the HTTP server and the application during shutdown.
When an asset root is configured, extension-bearing `GET` and `HEAD` paths are reserved for static
files: missing files return `404` without falling through to application routing, source maps are not
served, and resolved files must remain inside the configured root. Use `assets.exclude(pathname)` to
bypass static interception for dotted application routes; the predicate receives the decoded URL
pathname with `.`, `..` and repeated slashes resolved, such as `/files/report.json`. Dotfiles and
files in dot directories, at any depth, are treated as missing, apart from those under
`/.well-known/`. The rule reads the requested path: a link you put in the root may lead into a dot
directory, as pnpm's `node_modules` links do, but not out of the root. A path spelled differently
from the file on disk (another case, Unicode form or Windows short name) is missing too, so
`/FILES/report.json` does not pass an `exclude` for `/files/`; a path through a link is not checked. Fingerprinted files under
`/assets/` receive immutable caching; other files receive `no-cache`.
Files carry a weak `ETag` and `Last-Modified`, so a request with a matching `If-None-Match` or
`If-Modified-Since` is answered 304. A file changed within the current second has no
`Last-Modified` yet. Servers that hold separate copies of a file send different tags, which costs
a full response, never a stale one. Range requests receive the whole file.
Both `listen` and `serve` bind to `127.0.0.1` by default. A non-loopback
`host` also requires `allowPublicBind: true` so public exposure is explicit. Public listeners should
declare every external host name through `allowedHosts`; the bind host and `localhost` remain allowed
automatically:

```ts
await serve(app, {
  host: "0.0.0.0",
  allowPublicBind: true,
  allowedHosts: ["app.example.com"],
});
```

`listen` and `serve` fail before binding when their `AbortSignal` is already aborted. Later aborts
start shutdown. `serve().close()` is idempotent, waits for HTTP and WebSocket closure, and then closes
the application exactly once.

## MCP over stdio

```ts
import { connectMcpStdio } from "@askrjs/node/mcp";

const connection = connectMcpStdio(mcp, { dependencies });
await connection.closed;
```

Protocol messages use stdin/stdout; diagnostics remain isolated on stderr. Authentication may be
provided directly or resolved from the process environment for each message. Closing stdin, calling
`connection.close()`, or aborting its signal detaches the transport, cancels active requests,
terminates the MCP session, and prevents late protocol output.

## 0.5.0 package contract and hardening evidence

See [API decisions and migration](docs/0.5.0-api.md) and
[transport hardening evidence](docs/0.5.0-hardening.md).
