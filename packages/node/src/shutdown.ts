import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { ListenOptions } from "./contracts.js";

/** How long a closing server waits for in-flight requests before it aborts them. */
const defaultShutdownTimeout = 5_000;
/** How long aborted requests have to end their responses before connections are destroyed. */
const abortFlushTimeout = 1_000;

/** The requests an application is still answering, as the request handler reports them. */
export interface ActiveRequests {
  add(controller: AbortController, response: ServerResponse): void;
  /** Called with the application's response before it is written. */
  respond(controller: AbortController, result: Response): void;
  delete(controller: AbortController): void;
}

function shutdownTimeout(options: ListenOptions): number {
  const value = options.shutdownTimeout ?? defaultShutdownTimeout;
  // Longer delays overflow Node's timers and would fire immediately.
  if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647)
    throw new TypeError("shutdownTimeout must be an integer from 0 to 2147483647.");
  return value;
}

function isEventStream(result: Response): boolean {
  const type = result.headers.get("content-type")?.split(";", 1)[0]!.trim().toLowerCase();
  return type === "text/event-stream";
}

/**
 * Makes `server.close()` terminate. An event stream answering a GET is an open-ended
 * subscription that `EventSource` reconnects, so its signal aborts at once. Other in-flight
 * requests, including streamed answers to other methods, get `shutdownTimeout` to finish before
 * theirs do.
 * Whatever is still connected shortly after its signal aborted is destroyed.
 * Upgraded connections are no longer the HTTP server's and are closed by `webSockets`.
 *
 * @returns The registry in which the request handler reports active requests.
 */
export function installGracefulClose(
  server: Server,
  options: ListenOptions,
  webSockets: { close(): Promise<void> } | undefined,
): ActiveRequests {
  const timeout = shutdownTimeout(options);
  const requests = new Map<AbortController, ServerResponse>();
  const streams = new Set<AbortController>();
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

  const endStream = (controller: AbortController) => {
    const response = requests.get(controller);
    controller.abort();
    if (!response) return;
    const flush = setTimeout(() => response.destroy(), abortFlushTimeout).unref();
    response.once("close", () => clearTimeout(flush));
  };

  const drain = () => {
    if (draining) return;
    draining = true;
    // With pipelining, only the last response on a connection may announce the close.
    const last = new Map([...responses].map(([response, socket]) => [socket, response]));
    for (const response of last.values())
      if (!response.headersSent) response.shouldKeepAlive = false;
    for (const controller of streams) endStream(controller);
    let timer = setTimeout(() => {
      for (const controller of requests.keys()) controller.abort();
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

  return {
    add: (controller, response) => void requests.set(controller, response),
    respond(controller, result) {
      if (requests.get(controller)?.req.method !== "GET" || !isEventStream(result)) return;
      streams.add(controller);
      if (draining) endStream(controller);
    },
    delete(controller) {
      requests.delete(controller);
      streams.delete(controller);
    },
  };
}
