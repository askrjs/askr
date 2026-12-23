import type { Middleware, ServerContext } from "../contracts";
import { addHeaders } from "../http/headers";

/** Options for {@link cors}. */
export interface CorsOptions {
  origin?: string | ((origin: string, context: ServerContext) => string | null);
  methods?: readonly string[];
  allowedHeaders?: readonly string[];
  exposedHeaders?: readonly string[];
  credentials?: boolean;
  maxAgeSeconds?: number;
}

function tokens(value: string | null): string[] {
  return (
    value
      ?.split(",")
      .map((token) => token.trim())
      .filter(Boolean) ?? []
  );
}

function mergeVary(headers: Headers, ...values: string[]): void {
  const merged = tokens(headers.get("vary"));
  const seen = new Set(merged.map((value) => value.toLowerCase()));
  for (const value of values) {
    if (!seen.has(value.toLowerCase())) {
      seen.add(value.toLowerCase());
      merged.push(value);
    }
  }
  if (merged.length) headers.set("vary", merged.join(", "));
}

function corsHeaders(origin: string, credentials: boolean): Headers {
  const headers = new Headers({ "access-control-allow-origin": origin });
  if (credentials) headers.set("access-control-allow-credentials", "true");
  return headers;
}

/** Adds to `Vary`. An upgrade response cannot be copied, and no cache keeps one. */
function varyOn(response: Response, ...values: string[]): Response {
  if (response.status === 101) return response;
  const headers = new Headers({ vary: response.headers.get("vary") ?? "" });
  mergeVary(headers, ...values);
  return addHeaders(response, headers);
}

/**
 * The browser's `Sec-Fetch-Site` decides when it is sent: page scripts cannot set
 * it, and it holds behind a proxy that ends TLS or rewrites the host. Only a
 * request without it is judged by the request URL.
 *
 * A host name rebound to this server is same-origin to the browser too, so it
 * passes here. Only a check of the `Host` header tells it apart.
 */
function sameOrigin(ctx: ServerContext, origin: string): boolean {
  const site = ctx.headers.get("sec-fetch-site");
  return site === null ? origin === ctx.url.origin : site === "same-origin";
}

function rejected(ctx: ServerContext, message: string, ...vary: string[]): Response {
  return varyOn(ctx.forbidden(message), "Origin", ...vary);
}

/**
 * Creates CORS middleware that validates the request origin, answers preflight `OPTIONS`
 * requests with `204` and the appropriate `Access-Control-*` headers, and adds
 * `Access-Control-Allow-Origin`/`Vary: Origin` (plus exposed headers) to actual responses.
 * A same-origin request whose origin is not configured passes without CORS headers; any other
 * unlisted origin gets `403`. This middleware does not defend against DNS rebinding: check the
 * `Host` header for that.
 * Genuine preflight is quota-neutral in {@link rateLimit} regardless of middleware order.
 *
 * @param options - Allowed origin(s)/methods/headers, credential support, and preflight max-age.
 * @throws {TypeError} If `credentials` is combined with a wildcard origin, or `maxAgeSeconds`
 * is not a non-negative safe integer.
 */
export function cors(options: CorsOptions = {}): Middleware {
  const configured = options.origin ?? "*";
  if (options.credentials && configured === "*") {
    throw new TypeError("CORS credentials cannot be used with a wildcard origin.");
  }
  if (
    options.maxAgeSeconds !== undefined &&
    (!Number.isSafeInteger(options.maxAgeSeconds) || options.maxAgeSeconds < 0)
  ) {
    throw new TypeError("CORS maxAgeSeconds must be a non-negative safe integer.");
  }
  const methods = (
    options.methods ?? ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
  ).map((method) => method.toUpperCase());
  const allowedHeaders = options.allowedHeaders ?? [
    "content-type",
    "authorization",
    "x-request-id",
  ];
  const allowedHeaderSet = new Set(allowedHeaders.map((header) => header.toLowerCase()));

  return async (ctx, next) => {
    const requestOrigin = ctx.request.headers.get("origin");
    if (!requestOrigin) return varyOn(await next(), "Origin");

    const resolved =
      typeof configured === "function"
        ? configured(requestOrigin, ctx)
        : configured === "*" || configured === requestOrigin
          ? configured
          : null;
    if (!resolved) {
      // Browsers send `Origin` with same-origin writes, which need no CORS headers.
      return sameOrigin(ctx, requestOrigin)
        ? varyOn(await next(), "Origin", "Sec-Fetch-Site")
        : rejected(ctx, "Origin is not allowed", "Sec-Fetch-Site");
    }
    if (options.credentials && resolved === "*") {
      throw new TypeError("A dynamic CORS origin cannot return '*' when credentials are enabled.");
    }

    const requestedMethod = ctx.request.headers.get("access-control-request-method");
    const preflight = ctx.request.method === "OPTIONS" && requestedMethod !== null;
    if (preflight) {
      const normalizedMethod = requestedMethod.toUpperCase();
      if (!methods.includes(normalizedMethod)) {
        return rejected(ctx, "Requested method is not allowed", "Access-Control-Request-Method");
      }
      const requestedHeaders = tokens(ctx.request.headers.get("access-control-request-headers"));
      if (requestedHeaders.some((header) => !allowedHeaderSet.has(header.toLowerCase()))) {
        return rejected(
          ctx,
          "Requested headers are not allowed",
          "Access-Control-Request-Method",
          "Access-Control-Request-Headers",
        );
      }
      const headers = corsHeaders(resolved, options.credentials === true);
      headers.set("access-control-allow-methods", methods.join(", "));
      if (requestedHeaders.length)
        headers.set("access-control-allow-headers", allowedHeaders.join(", "));
      if (options.maxAgeSeconds !== undefined) {
        headers.set("access-control-max-age", String(options.maxAgeSeconds));
      }
      mergeVary(
        headers,
        "Origin",
        "Access-Control-Request-Method",
        ...(requestedHeaders.length ? ["Access-Control-Request-Headers"] : []),
      );
      return new Response(null, { status: 204, headers });
    }

    const response = await next();
    const headers = corsHeaders(resolved, options.credentials === true);
    if (options.exposedHeaders?.length) {
      headers.set("access-control-expose-headers", options.exposedHeaders.join(", "));
    }
    const existingVary = response.headers.get("vary");
    if (existingVary) headers.set("vary", existingVary);
    mergeVary(headers, "Origin");
    return addHeaders(response, headers);
  };
}
