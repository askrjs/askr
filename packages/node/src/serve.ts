import { addAbortListener } from "node:events";
import { createReadStream } from "node:fs";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { extname, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream";
import type { ServerApp } from "@askrjs/server";
import type { ServeOptions, ServedApplication } from "./contracts.js";
import { formatHostForUrl, handlerOptionsForHost, resolveBindHost } from "./bind.js";
import { trackedNodeHandler } from "./handler.js";
import { prepareNodeHandlerOptions, resolveNodeRequestUrl } from "./request.js";
import { applyServerTimeouts, resolveServerOptions } from "./server-options.js";
import { installGracefulClose } from "./shutdown.js";
import { installWebSockets } from "./websocket.js";

const mimeTypes: Readonly<Record<string, string>> = {
  ".avif": "image/avif",
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webm": "video/webm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function parseContentType(value: string | null): string | undefined {
  if (!value) return undefined;
  const separator = value.indexOf(";");
  const type = (separator === -1 ? value : value.slice(0, separator)).trim();
  return type ? type.toLowerCase() : undefined;
}

function isAssetPath(pathname: string): boolean {
  return extname(pathname) !== "";
}

function isWithinRoot(root: string, candidate: string): boolean {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate === root || candidate.startsWith(prefix);
}

/** Dotfiles and dot directories are private; `.well-known` is published by convention. */
function isHidden(segment: string): boolean {
  return segment.startsWith(".") && segment !== ".well-known";
}

/**
 * Whether the file system found a file under another spelling than its own (another case, Unicode
 * form or short name), which `exclude` would not recognize. A link leads elsewhere by design, so
 * only its own name has to match, and the path is followed on from its target.
 */
async function foundUnderAnotherSpelling(
  root: string,
  segments: readonly string[],
  resolved: string,
): Promise<boolean> {
  if (relative(root, resolved) === segments.join(sep)) return false;
  let directory = root;
  for (const segment of segments) {
    const path = resolve(directory, segment);
    const link = (await lstat(path)).isSymbolicLink();
    // Resolving a link gives its target, so its own name is looked up where it is listed.
    if (link && !(await readdir(directory)).includes(segment)) return true;
    directory = await realpath(path);
    if (!link && directory !== path) return true;
  }
  return false;
}

/**
 * Validators for a static file. The change time counts because builds that normalize timestamps
 * give every revision of a file the same modification time, often with the same size.
 */
function validators(size: number, mtimeMs: number, ctimeMs: number) {
  const tag = [size, mtimeMs, ctimeMs].map((part) => Math.trunc(part).toString(16)).join("-");
  // HTTP dates have whole seconds, so a later write in the current second would share its date.
  // Such a file, or one dated in the future, gets no date until that second has passed.
  const seconds = Math.floor(Math.max(mtimeMs, ctimeMs) / 1_000);
  const modified = seconds < Math.floor(Date.now() / 1_000) ? seconds * 1_000 : undefined;
  return { etag: `W/"${tag}"`, modified };
}

/** Whether the request's conditions show that the client already holds this file. */
function isNotModified(
  headers: IncomingHttpHeaders,
  etag: string,
  modified: number | undefined,
): boolean {
  const tags = headers["if-none-match"];
  // A date is only consulted when no entity tag was sent. Tags compare weakly.
  if (tags === undefined)
    return modified !== undefined && modified <= Date.parse(headers["if-modified-since"] ?? "");
  return tags.split(",").some((value) => {
    const candidate = value.trim();
    return candidate === "*" || candidate.replace(/^W\//, "") === etag.slice(2);
  });
}

/**
 * Serves an `@askrjs/server` application over Node HTTP, with optional static
 * asset serving, WebSocket support, and graceful shutdown on OS signals or an
 * abort signal.
 *
 * Closing stops new connections, aborts event streams answering a GET and gives other in-flight
 * requests `options.shutdownTimeout` milliseconds to finish. Then their signals abort, and connections
 * still open one second later are destroyed. The application's `close()` runs after that.
 *
 * Requests for paths with a file extension are first checked against
 * `options.assets.root` (path-traversal safe, following symlinks) and served
 * directly with appropriate `content-type`/`cache-control` headers and `ETag`/`Last-Modified`
 * validators (a matching conditional request is answered 304) before
 * falling back to the application handler. Dotfiles and files in dot directories, apart from
 * `.well-known`, are not served. HTML responses from the
 * application get a `no-cache` header when they don't already set
 * `cache-control`.
 *
 * @param app - The application to serve; may expose an optional `close()` for cleanup.
 * @param options - Serve options such as port, host, static assets, and shutdown signals.
 * @returns The served application, including its bound `url` and a `close()` for shutdown.
 * @example
 * const app = await serve(myApp, { port: 3000, assets: { root: "./public" } });
 * // ...
 * await app.close();
 */
export async function serve(
  app: ServerApp & { close?: () => void | Promise<void> },
  options: ServeOptions = {},
): Promise<ServedApplication> {
  options.signal?.throwIfAborted();
  const host = resolveBindHost(options);
  const root = options.assets ? await realpath(resolve(options.assets.root)) : undefined;
  const handlerOptions = handlerOptionsForHost(options, host);
  const preparedHandlerOptions = prepareNodeHandlerOptions(handlerOptions);
  const server = createServer(resolveServerOptions(options));
  applyServerTimeouts(server, options);
  const webSockets = options.websocket
    ? installWebSockets(
        server,
        app,
        options.websocket === true ? {} : options.websocket,
        handlerOptions,
      )
    : undefined;
  const requests = installGracefulClose(server, options, webSockets);
  const applicationHandler = trackedNodeHandler(
    {
      async fetch(request, dispatchOptions) {
        const result = await app.fetch(request, dispatchOptions);
        const responseContentType = parseContentType(result.headers.get("content-type"));
        if (!result.headers.has("cache-control") && responseContentType === "text/html") {
          const headers = new Headers(result.headers);
          headers.set("cache-control", "no-cache");
          return new Response(result.body, {
            status: result.status,
            statusText: result.statusText,
            headers,
          });
        }
        return result;
      },
    },
    handlerOptions,
    requests,
  );
  server.on("request", async (request, response) => {
    if (!root) {
      applicationHandler(request, response);
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(
        resolveNodeRequestUrl(request, preparedHandlerOptions).pathname,
      );
    } catch {
      response.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("Bad Request");
      return;
    }
    const method = request.method ?? "GET";
    if ((method === "GET" || method === "HEAD") && isAssetPath(pathname)) {
      const unresolvedCandidate = resolve(root, `.${pathname}`);
      const inside = isWithinRoot(root, unresolvedCandidate);
      const segments = relative(root, unresolvedCandidate).split(sep);
      // The path below the root with `.`, `..` and repeated slashes resolved away. `exclude`
      // and the checks below must all see the same path that is read from disk.
      const assetPath = `/${segments.join("/")}${pathname.endsWith("/") ? "/" : ""}`;
      if (inside && options.assets?.exclude?.(assetPath)) {
        applicationHandler(request, response);
        return;
      }
      const extension = extname(assetPath).toLowerCase();
      let candidate: string | undefined;
      let file: Awaited<ReturnType<typeof stat>> | undefined;
      if (inside && !assetPath.endsWith("/") && !segments.some(isHidden) && extension !== ".map") {
        try {
          const [resolvedCandidate, candidateFile] = await Promise.all([
            realpath(unresolvedCandidate),
            stat(unresolvedCandidate),
          ]);
          if (
            isWithinRoot(root, resolvedCandidate) &&
            !(await foundUnderAnotherSpelling(root, segments, resolvedCandidate))
          ) {
            candidate = resolvedCandidate;
            file = candidateFile;
          }
        } catch {
          candidate = undefined;
          file = undefined;
        }
      }
      if (!candidate || !file?.isFile()) {
        if (response.destroyed || response.writableEnded) return;
        response
          .writeHead(404, {
            "content-type": "text/plain; charset=utf-8",
            "x-content-type-options": "nosniff",
          })
          .end("Not Found");
        return;
      }
      if (response.destroyed || response.writableEnded) return;
      const { etag, modified } = validators(
        Number(file.size),
        Number(file.mtimeMs),
        Number(file.ctimeMs),
      );
      const headers = {
        etag,
        ...(modified !== undefined && { "last-modified": new Date(modified).toUTCString() }),
        "cache-control":
          assetPath.startsWith("/assets/") && /-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(assetPath)
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        "x-content-type-options": "nosniff",
      };
      if (isNotModified(request.headers, etag, modified)) {
        response.writeHead(304, headers).end();
        return;
      }
      response.writeHead(200, {
        ...headers,
        "content-type": mimeTypes[extension] ?? "application/octet-stream",
        "content-length": Number(file.size),
      });
      if (method === "HEAD") response.end();
      else {
        const source = createReadStream(candidate);
        const stopSource = () => source.destroy();
        response.once("close", stopSource);
        pipeline(source, response, (error) => {
          response.off("close", stopSource);
          if (error) source.destroy();
        });
      }
      return;
    }
    applicationHandler(request, response);
  });
  let closing: Promise<void> | undefined;
  let serverClosed = false;
  server.once("close", () => {
    serverClosed = true;
  });
  const signals = options.signals === false ? [] : (options.signals ?? ["SIGINT", "SIGTERM"]);
  let abortListener: Disposable | undefined;
  // Signal listeners stay until close settles: a signal during a programmatic close must not
  // kill the process while requests drain. A repeated signal still does, because of `once`.
  const removeSignalListeners = () => {
    for (const signal of signals) process.removeListener(signal, shutdown);
  };
  const removeListeners = () => {
    abortListener?.[Symbol.dispose]();
    removeSignalListeners();
  };
  const close = () =>
    (closing ??= (async () => {
      abortListener?.[Symbol.dispose]();
      const closeServer = new Promise<void>((resolveClose, rejectClose) => {
        if (serverClosed) {
          resolveClose();
          return;
        }
        server.close((error) => (error ? rejectClose(error) : resolveClose()));
      });
      const errors: unknown[] = [];
      try {
        await closeServer;
      } catch (error) {
        errors.push(error);
      }
      try {
        await app.close?.();
      } catch (error) {
        errors.push(error);
      }
      removeSignalListeners();
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1)
        throw new AggregateError(errors, "Failed to close served application.");
    })());
  const shutdown = () => void close().catch(() => undefined);
  if (options.signal) abortListener = addAbortListener(options.signal, shutdown);
  for (const signal of signals) process.once(signal, shutdown);

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error) => {
      server.off("close", onClose);
      rejectListen(error);
    };
    const onClose = () => {
      server.off("error", onError);
      rejectListen(
        options.signal?.reason ?? new Error("Node server closed before it started listening."),
      );
    };
    server.once("error", onError);
    server.once("close", onClose);
    server.listen(options.port ?? 0, host, options.backlog, () => {
      server.off("error", onError);
      server.off("close", onClose);
      resolveListen();
    });
  }).catch(async (error) => {
    removeListeners();
    await close().catch(() => undefined);
    throw error;
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await close();
    throw new Error("serve requires a TCP address.");
  }
  return Object.freeze({ server, url: `http://${formatHostForUrl(host)}:${address.port}`, close });
}
