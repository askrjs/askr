import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { CLIENT_ADDRESS_HEADER, normalizeClientAddress } from "./client-address.js";
import type { NodeHandlerOptions } from "./contracts.js";

export class NodeRequestError extends TypeError {}

interface AllowedAuthority {
  readonly host?: string;
  readonly hostname: string;
}

export interface PreparedNodeHandlerOptions {
  readonly allowedHosts: readonly AllowedAuthority[];
  readonly baseUrl?: string;
  readonly hostCache: {
    base?: string;
    secure?: boolean;
    value?: string;
  };
}

interface ParsedAuthority {
  readonly host: string;
  readonly hostname: string;
}

function explicitPort(authority: string): string | undefined {
  if (authority.startsWith("[")) {
    const bracket = authority.indexOf("]");
    return bracket >= 0 && authority[bracket + 1] === ":"
      ? authority.slice(bracket + 2)
      : undefined;
  }
  const first = authority.indexOf(":");
  return first >= 0 && first === authority.lastIndexOf(":")
    ? authority.slice(first + 1)
    : undefined;
}

function parseAuthority(value: string, allowBareIpv6 = false): ParsedAuthority {
  if (!value || value.trim() !== value)
    throw new NodeRequestError("Request host must be a non-empty HTTP authority.");
  const bareIpv6 = isIP(value) === 6;
  if (bareIpv6 && !allowBareIpv6)
    throw new NodeRequestError("IPv6 request hosts must use brackets.");
  const authority = bareIpv6 ? `[${value}]` : value;
  const port = explicitPort(authority);
  let parsed: URL;
  try {
    parsed = new URL(`http://${authority}`);
  } catch {
    throw new NodeRequestError("Request host is not a valid HTTP authority.");
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash ||
    (port !== undefined && !/^\d+$/u.test(port))
  ) {
    throw new NodeRequestError("Request host is not a valid HTTP authority.");
  }
  return {
    hostname: parsed.hostname,
    host: port === undefined ? parsed.hostname : `${parsed.hostname}:${Number(port)}`,
  };
}

function prepareBaseUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError("Node handler baseUrl must be a valid HTTP or HTTPS origin.");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new TypeError("Node handler baseUrl must be an HTTP or HTTPS origin.");
  }
  return parsed.origin;
}

export function prepareNodeHandlerOptions(options: NodeHandlerOptions): PreparedNodeHandlerOptions {
  const allowedHosts = (options.allowedHosts ?? []).map((value) => {
    try {
      const parsed = parseAuthority(value, true);
      return explicitPort(isIP(value) === 6 ? `[${value}]` : value) === undefined
        ? { hostname: parsed.hostname }
        : parsed;
    } catch (error) {
      throw new TypeError(
        `Node handler allowedHosts contains an invalid host: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });
  const baseUrl = options.baseUrl === undefined ? undefined : prepareBaseUrl(options.baseUrl);
  if (!baseUrl && allowedHosts.length === 0)
    throw new TypeError("Node handling requires baseUrl or an allowedHosts allowlist.");
  return { allowedHosts, baseUrl, hostCache: {} };
}

function requestHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const key in request.headers) {
    // HTTP/2 pseudo-headers are not header names.
    if (key.startsWith(":")) continue;
    const value = request.headers[key];
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  // Applications read `host`, whichever way the request named its authority.
  const authority = requestAuthority(request);
  if (authority !== undefined) headers.set("host", authority);
  headers.set(CLIENT_ADDRESS_HEADER, normalizeClientAddress(request.socket.remoteAddress));
  return headers;
}

/**
 * HTTP/2 names the authority in `:authority`, and may leave `Host` out. A `Host`
 * that names another authority makes the request ambiguous, so it is refused.
 */
function requestAuthority(request: IncomingMessage): string | undefined {
  const host = request.headers.host;
  if (request.httpVersionMajor !== 2) return host;
  const authority = request.headers[":authority"];
  if (typeof authority !== "string") return host;
  if (host !== undefined && host.toLowerCase() !== authority.toLowerCase())
    throw new NodeRequestError("Request Host header does not match :authority.");
  return authority;
}

function resolveNodeRequestHref(
  request: IncomingMessage,
  options: PreparedNodeHandlerOptions,
): string {
  const host = requestAuthority(request);
  if (!host) throw new NodeRequestError("Request Host header is required.");
  const secure = (request.socket as { encrypted?: boolean } | undefined)?.encrypted === true;
  const cache = options.hostCache;
  let base = cache.value === host && cache.secure === secure ? cache.base : undefined;
  if (!base) {
    const authority = parseAuthority(host);
    if (
      options.allowedHosts.length > 0 &&
      !options.allowedHosts.some((allowed) =>
        allowed.host === undefined
          ? allowed.hostname === authority.hostname
          : allowed.host === authority.host,
      )
    )
      throw new NodeRequestError("Request Host header is not allowed.");
    base = options.baseUrl ?? `${secure ? "https" : "http"}://${authority.host}`;
    cache.value = host;
    cache.secure = secure;
    cache.base = base;
  }
  const requestTarget = request.url || "/";
  if (requestTarget === "*") {
    if (request.method === "OPTIONS") return `${base}/*`;
    throw new NodeRequestError("Asterisk-form request targets require OPTIONS.");
  }
  if (requestTarget.startsWith("//"))
    throw new NodeRequestError("Network-path request targets are not allowed.");
  if (requestTarget.startsWith("/")) {
    if (requestTarget.includes("\\"))
      throw new NodeRequestError("Request targets must not contain backslashes.");
    if (requestTarget.includes("#"))
      throw new NodeRequestError("Request targets must not contain fragments.");
    return `${base}${requestTarget}`;
  }
  if (!/^https?:\/\//iu.test(requestTarget))
    throw new NodeRequestError("Request target must use origin-form or absolute-form.");
  let target: URL;
  try {
    target = new URL(requestTarget, base);
  } catch {
    throw new NodeRequestError("Request target is not a valid HTTP URL.");
  }
  if (target.origin !== new URL(base).origin)
    throw new NodeRequestError("Absolute-form request target origin is not allowed.");
  if (target.hash) throw new NodeRequestError("Request targets must not contain fragments.");
  return target.href;
}

export function resolveNodeRequestUrl(
  request: IncomingMessage,
  options: PreparedNodeHandlerOptions,
): URL {
  try {
    return new URL(resolveNodeRequestHref(request, options));
  } catch (error) {
    if (error instanceof NodeRequestError) throw error;
    throw new NodeRequestError("Request target is not a valid HTTP URL.");
  }
}

/**
 * HTTP/1.x frames a request body with `Transfer-Encoding` or a positive `Content-Length`;
 * a request with neither has no body, whatever its method. An HTTP/2 request without a
 * `Content-Length` has a body unless its stream ended with the headers.
 */
function hasRequestBody(request: IncomingMessage): boolean {
  if (request.method === "GET" || request.method === "HEAD") return false;
  if (request.headers["transfer-encoding"] !== undefined) return true;
  if (request.httpVersionMajor === 2 && request.headers["content-length"] === undefined)
    return !(request as { stream?: { endAfterHeaders?: boolean } }).stream?.endAfterHeaders;
  return Number(request.headers["content-length"] ?? 0) > 0;
}

/**
 * An HTTP/2 request ends its readable side also when the client cancels the upload. Node reports
 * the cancellation from the same native callback, right after `end`, so it is known once that
 * callback has returned, which is before anything queued with `setImmediate` runs.
 */
async function* completeHttp2Body(request: IncomingMessage): AsyncGenerator<Uint8Array> {
  yield* request;
  await new Promise((resolve) => setImmediate(resolve));
  if (request.aborted) throw new Error("The request was cancelled before its body ended.");
}

export function requestFromNode(
  request: IncomingMessage,
  options: PreparedNodeHandlerOptions,
  signal: AbortSignal,
): Request {
  const target = resolveNodeRequestHref(request, options);
  const method = request.method ?? "GET";
  const body = hasRequestBody(request)
    ? ((request.httpVersionMajor === 2
        ? completeHttp2Body(request)
        : request) as unknown as BodyInit)
    : undefined;
  if (!body) request.resume();
  try {
    return new Request(target, {
      method,
      headers: requestHeaders(request),
      body,
      signal,
      ...(body ? { duplex: "half" as const } : {}),
    } as RequestInit & { duplex?: "half" });
  } catch {
    throw new NodeRequestError("Node request cannot be represented as a Web Request.");
  }
}
