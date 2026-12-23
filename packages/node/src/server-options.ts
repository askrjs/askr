import type { IncomingMessage, Server, ServerOptions } from "node:http";
import type { ListenOptions } from "./contracts.js";

function timeout(value: number | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${name} must be a non-negative safe integer.`);
  return value;
}

/** Whether a request offers the one protocol the built-in WebSocket support speaks. */
export function isWebSocketUpgrade(request: IncomingMessage): boolean {
  return request.headers.upgrade?.toLowerCase() === "websocket";
}

/**
 * Node takes a request with any `Upgrade` header away from the request handler once an `upgrade`
 * listener exists. Other offers, such as `h2c`, stay ordinary requests unless the application
 * added a listener of its own.
 */
function shouldUpgrade(this: Server, request: IncomingMessage): boolean {
  const listeners = this.listenerCount("upgrade");
  return listeners > 1 || (listeners === 1 && isWebSocketUpgrade(request));
}

export function resolveServerOptions(options: ListenOptions): ServerOptions {
  const requestTimeout = timeout(options.requestTimeout, "requestTimeout");
  const headersTimeout = timeout(options.headersTimeout, "headersTimeout");
  const keepAliveTimeout = timeout(options.keepAliveTimeout, "keepAliveTimeout");
  const enforced = [requestTimeout, headersTimeout].filter(
    (value): value is number => value !== undefined && value > 0,
  );
  return {
    requestTimeout:
      requestTimeout !== undefined &&
      headersTimeout !== undefined &&
      headersTimeout > requestTimeout
        ? headersTimeout
        : requestTimeout,
    headersTimeout,
    keepAliveTimeout,
    connectionsCheckingInterval: enforced.length ? Math.min(1_000, ...enforced) : undefined,
    shouldUpgradeCallback: options.websocket ? shouldUpgrade : undefined,
  };
}

export function applyServerTimeouts(server: Server, options: ListenOptions): void {
  const requestTimeout = timeout(options.requestTimeout, "requestTimeout");
  const headersTimeout = timeout(options.headersTimeout, "headersTimeout");
  const keepAliveTimeout = timeout(options.keepAliveTimeout, "keepAliveTimeout");
  if (requestTimeout !== undefined) server.requestTimeout = requestTimeout;
  if (headersTimeout !== undefined) server.headersTimeout = headersTimeout;
  if (keepAliveTimeout !== undefined) server.keepAliveTimeout = keepAliveTimeout;
}
