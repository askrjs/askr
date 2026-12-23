import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { ListenOptions } from "./contracts.js";

/** How long a closing server waits for in-flight requests before it aborts them. */
const defaultShutdownTimeout = 10_000;
/** How long aborted requests have to end their responses before connections are destroyed. */
const abortFlushTimeout = 1_000;

function shutdownTimeout(options: ListenOptions): number {
  const value = options.shutdownTimeout ?? defaultShutdownTimeout;
  // Longer delays overflow Node's timers and would fire immediately.
  if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647)
    throw new TypeError("shutdownTimeout must be an integer from 0 to 2147483647.");
  return value;
}

/**
 * Makes `server.close()` terminate. In-flight requests get `shutdownTimeout` to finish; then
 * their signals abort, and whatever is still connected shortly afterwards is destroyed.
 * Upgraded connections are no longer the HTTP server's and are closed by `webSockets`.
 *
 * @returns The set in which the request handler registers the controllers of active requests.
 */
export function installGracefulClose(
  server: Server,
  options: ListenOptions,
  webSockets: { close(): Promise<void> } | undefined,
): Set<AbortController> {
  const timeout = shutdownTimeout(options);
  const requests = new Set<AbortController>();
  const responses = new Map<ServerResponse, IncomingMessage["socket"]>();
  let draining = false;

  server.prependListener("request", (request: IncomingMessage, response: ServerResponse) => {
    const socket = request.socket;
    responses.set(response, socket);
    if (draining) response.shouldKeepAlive = false;
    response.once("finish", () => {
      responses.delete(response);
      // A response whose headers promised keep-alive must not hold the closing server open.
      if (!draining || socket.writableEnded) return;
      for (const other of responses.values()) if (other === socket) return;
      socket.end(() => socket.destroy());
    });
    response.once("close", () => responses.delete(response));
  });

  const drain = () => {
    if (draining) return;
    draining = true;
    // With pipelining, only the last response on a connection may announce the close.
    const last = new Map([...responses].map(([response, socket]) => [socket, response]));
    for (const response of last.values())
      if (!response.headersSent) response.shouldKeepAlive = false;
    let timer = setTimeout(() => {
      for (const controller of requests) controller.abort();
      timer = setTimeout(() => server.closeAllConnections(), abortFlushTimeout).unref();
    }, timeout).unref();
    server.once("close", () => {
      clearTimeout(timer);
      draining = false;
    });
  };

  const nativeClose = server.close.bind(server);
  server.close = ((callback?: (error?: Error) => void) => {
    drain();
    if (!webSockets) {
      nativeClose(callback);
      return server;
    }
    let remaining = 2;
    let closeError: Error | undefined;
    const complete = (error?: Error) => {
      closeError ??= error;
      remaining -= 1;
      if (remaining === 0) callback?.(closeError);
    };
    nativeClose(complete);
    void webSockets.close().then(() => complete(), complete);
    return server;
  }) as Server["close"];

  return requests;
}
