import type { RequestContext } from "./types";

// A `Request` only gives its body back as a stream. This keeps the value it was made
// from, so that a copy at another URL need not read a file into memory.
const ORIGINAL_BODY = Symbol("askr-fetch-original-body");

type ContextWithBody = RequestContext & {
  readonly [ORIGINAL_BODY]?: { readonly request: Request; readonly body: Blob | FormData };
};

/** The body `context.request` was made from, unless a middleware has since replaced it. */
export function originalBody(context: RequestContext): Blob | FormData | undefined {
  const original = (context as ContextWithBody)[ORIGINAL_BODY];
  return original?.request === context.request ? original.body : undefined;
}

/** Records the body of `context.request`, when it is one that can hold files. */
export function withOriginalBody(context: RequestContext, body: unknown): RequestContext {
  if (body instanceof FormData) {
    // The request took the fields as they are now; the caller may go on to change them.
    const fields = new FormData();
    for (const [name, value] of body) fields.append(name, value);
    return {
      ...context,
      [ORIGINAL_BODY]: { request: context.request, body: fields },
    } as ContextWithBody;
  }
  if (!(body instanceof Blob)) return context;
  return { ...context, [ORIGINAL_BODY]: { request: context.request, body } } as ContextWithBody;
}

/** `context` with a request derived from its own, which therefore has the same body. */
export function withRequest(
  context: RequestContext,
  request: Request,
  extra: Partial<RequestContext> = {},
): RequestContext {
  const body = originalBody(context);
  return Object.freeze({
    ...context,
    ...extra,
    request,
    ...(body ? { [ORIGINAL_BODY]: { request, body } } : {}),
  });
}
