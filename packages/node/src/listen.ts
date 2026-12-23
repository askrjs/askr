import { addAbortListener } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ServerApp } from "@askrjs/server";
import type { ListenOptions } from "./contracts.js";
import { handlerOptionsForHost, resolveBindHost } from "./bind.js";
import { trackedNodeHandler } from "./handler.js";
import { applyServerTimeouts, resolveServerOptions } from "./server-options.js";
import { installGracefulClose } from "./shutdown.js";
import { installWebSockets } from "./websocket.js";

/** A Node HTTP server that is guaranteed to be listening for connections. */
export type ListeningServer = Server & {
  address(): AddressInfo | string | null;
};

/**
 * Starts a Node HTTP server for an `@askrjs/server` application and resolves once it is listening.
 *
 * Optionally installs WebSocket support and wires up graceful shutdown on
 * `options.signal`. `server.close()` aborts event streams answering a GET at once and gives
 * other in-flight requests `options.shutdownTimeout` milliseconds before aborting them. Unlike {@link serve}, this does not serve static assets
 * or install OS signal handlers.
 *
 * @param app - The application to serve.
 * @param options - Listen options such as port, host, timeouts, and WebSocket support.
 * @returns A promise resolving to the listening server once it has bound successfully.
 * @example
 * const server = await listen(app, { port: 3000 });
 */
export function listen(app: ServerApp, options: ListenOptions = {}): Promise<ListeningServer> {
  options.signal?.throwIfAborted();
  const host = resolveBindHost(options);
  const handlerOptions = handlerOptionsForHost(options, host);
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
  server.on("request", trackedNodeHandler(app, handlerOptions, requests));
  const close = () => server.close();
  const abortListener = options.signal ? addAbortListener(options.signal, close) : undefined;
  const disposeAbortListener = () => abortListener?.[Symbol.dispose]();
  server.once("close", disposeAbortListener);
  return new Promise((resolve, reject) => {
    const onClose = () => {
      server.off("error", onError);
      reject(
        options.signal?.reason ?? new Error("Node server closed before it started listening."),
      );
    };
    const onError = (error: unknown) => {
      server.off("error", onError);
      server.off("close", onClose);
      disposeAbortListener();
      void Promise.allSettled([webSockets?.close()]).then(() => reject(error));
    };
    server.once("error", onError);
    server.once("close", onClose);
    try {
      server.listen(options.port ?? 0, host, options.backlog, () => {
        server.off("error", onError);
        server.off("close", onClose);
        resolve(server as ListeningServer);
      });
    } catch (error) {
      onError(error);
    }
  });
}
