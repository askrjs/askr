import { logger } from '../common/logger';
import type { AuthContext } from '@askrjs/auth';
import type {
  AccessDenyDecision,
  AccessRedirectDecision,
  RouteAuthOptions,
  RouteRegistry,
} from '../common/router';
import { createDataRuntime } from '../data/data-runtime';
import {
  createQueryPrefetchContext,
  dehydrateDataRuntime,
} from '../data/query-registry';
import type { DataRuntime, QueryPrefetchContext } from '../data/types';
import type { ServerQueryRegistry } from '../data/query-registry';
import {
  bindResolvedRouteData,
  getRouteLayoutData,
  hasRouteRenderData,
  resolveRouteRequest,
} from '../router/resolution';
import { ROUTE_LAYOUT_DATA, ROUTE_LOADED_AT } from '../router/route-hydration';
import {
  createDeniedHandler,
  createRouteErrorHandler,
  deniedRouteRecord,
  isRouteErrorResult,
  publicRouteError,
  routeErrorComponent,
  routeErrorOf,
  routeErrorOutcome,
  ROUTE_ERROR_OUTCOME,
} from '../router/route-error';
import {
  pageRenderEnvelope,
  withPageFramework,
  createPageRenderEnvelope,
  FAILED_BOUNDARY,
  STREAMED_BOUNDARIES,
  type PageRenderEnvelope,
} from '../common/page-render-envelope';
import type { RouteHandler, RouteRecord } from '../common/router';
import {
  createRenderContext,
  withRenderContextAsync,
  type RenderContext,
  type RenderRouteState,
  type SSRData,
} from './context';
import { renderSSRRouteAppToSink } from './render-sync';
import { renderToStringSync } from './render-sync';
import { StringSink } from './sink';
import type { CoreTelemetry } from '../common/telemetry';
import { withTelemetry } from '../common/telemetry';
import {
  getActiveRenderContext,
  setDeferredBoundaryParent,
  type DeferredBoundaryRegistration,
} from '../common/render-context';
import {
  serializeHydrationRenderData,
  exposedDeferredError,
  withHydratedAuth,
} from './hydration-data';
import { validateCspNonce } from '../csp-nonce';
import { createBoundaryToken, deferredPatchChunk } from './deferred-patch';
import type { SSRStyleRegistration } from '../common/ssr';

/** Options for {@link renderRouteRequest} and {@link renderRouteRequestToString}. */
export interface RenderRouteRequestOptions {
  url: string;
  registry: RouteRegistry;
  auth?: RouteAuthOptions;
  authContext?: AuthContext;
  /** Must have the same pathname and query as `url`; its fragment is ignored. */
  request?: Request;
  /** Composed with `request.signal` when both are supplied. */
  signal?: AbortSignal;
  seed?: number;
  data?: SSRData;
  /** Askr-owned state retained independently from route loader output. */
  framework?: Readonly<Record<string, unknown>>;
  dataRuntime?: DataRuntime;
  queryPrefetch?: QueryPrefetchContext;
  queryRegistry?: ServerQueryRegistry;
  telemetry?: CoreTelemetry;
  cspNonce?: string;
}

/** Outcome of rendering a route request for SSR: a render, redirect, deny, or no-match. */
export type RenderRouteRequestResult =
  | {
      kind: 'render';
      html: string;
      stream?: ReadableStream<Uint8Array>;
      styles: readonly SSRStyleRegistration[];
      params: Record<string, string>;
      /**
       * `404` when a `fallback()` rendered the miss, `500` when a route's
       * `error` component rendered a failure, the denial status (`401`,
       * `403` or `404`) when its `forbidden` component rendered a denial;
       * absent for a route.
       */
      status?: 401 | 403 | 404 | 500;
      /** The failure an `error` component rendered (only with status `500`). */
      error?: unknown;
      /** `true` when a `forbidden` component rendered a denial; `status` is the denial status. */
      denied?: true;
      record?: import('../common/router').RouteRecord;
    }
  | AccessRedirectDecision
  | AccessDenyDecision
  | { kind: 'no-match' };

function abortError(): Error {
  const error = new Error('Deferred route rendering was aborted.');
  error.name = 'AbortError';
  return error;
}

function settleWithSignal(
  promise: Promise<unknown>,
  signal: AbortSignal
): Promise<unknown> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const abort = () => reject(abortError());
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      }
    );
  });
}

function stripHydrationPayload(html: string): string {
  return html.replace(
    /<script type="application\/json" data-askr-render-data="true">[\s\S]*?<\/script>$/,
    ''
  );
}

/** Request-local state every deferred boundary pass renders with. */
interface BoundaryRenderPass {
  seed: number | undefined;
  data: PageRenderEnvelope | null;
  /** A boundary failed to render after the shell was sent. */
  failed?: boolean;
  cspNonce: string | undefined;
  authContext: AuthContext | undefined;
  route: RenderRouteState;
  /** Marks this response's boundaries; see `deferred-patch.ts`. */
  boundaryToken: string;
  /** Portal content was written, in the shell or in a patch. */
  portals: boolean;
  /** Where the streamed `Resolve`s stand; see `claimResolvePlace`. */
  places: string[];
}

function hasPortalContent(context: RenderContext): boolean {
  return [...context.ssrPortals.slots.values()].some(
    (slot) => slot.writers.size > 0
  );
}

/**
 * Tell the browser's markup check what was streamed: a streamed response puts
 * portal content elsewhere than a whole render does.
 */
function markStreamed(
  data: PageRenderEnvelope | null,
  places: readonly string[]
): PageRenderEnvelope {
  return createPageRenderEnvelope({
    ...data,
    framework: { ...data?.framework, [STREAMED_BOUNDARIES]: places },
  });
}

function renderBoundary(
  boundary: DeferredBoundaryRegistration,
  state: 'fulfilled' | 'rejected',
  payload: unknown,
  pass: BoundaryRenderPass
): {
  html: string;
  styles: SSRStyleRegistration[];
  boundaries: DeferredBoundaryRegistration[];
} {
  const styles: SSRStyleRegistration[] = [];
  const boundaries: DeferredBoundaryRegistration[] = [];
  const html = renderToStringSync(
    () => {
      const context = getActiveRenderContext();
      if (context) {
        setDeferredBoundaryParent(context, boundary.id, boundary.place);
      }
      return (state === 'fulfilled'
        ? boundary.fulfilled(payload)
        : boundary.rejected(payload)) as unknown as import('./types').VNode;
    },
    {},
    {
      seed: pass.seed,
      envelope: pass.data ?? undefined,
      cspNonce: pass.cspNonce,
      authContext: pass.authContext,
      route: pass.route,
      site: boundary.site,
      patch: boundary.id,
      boundaryToken: pass.boundaryToken,
      onContext: (context) => {
        styles.push(...context.ssrStyles.values());
        boundaries.push(...context.deferredBoundaries);
        pass.portals ||= hasPortalContent(context);
      },
    }
  );
  return { html: stripHydrationPayload(html), styles, boundaries };
}

/** Tell the client its markup will not match where a boundary failed. */
function markFailed(data: PageRenderEnvelope | null): PageRenderEnvelope {
  return createPageRenderEnvelope({
    ...data,
    framework: { ...data?.framework, [FAILED_BOUNDARY]: true },
  });
}

/**
 * A boundary that settled, rendered after the shell was sent. A failure here
 * cannot fail the response any more: content that throws gives way to the
 * rejected state, and `null` leaves the pending state in place.
 */
function renderSettledBoundary(
  boundary: DeferredBoundaryRegistration,
  state: 'fulfilled' | 'rejected',
  payload: unknown,
  pass: BoundaryRenderPass
): ReturnType<typeof renderBoundary> | null {
  try {
    return renderBoundary(boundary, state, payload, pass);
  } catch (error) {
    logger.error('[Askr] A deferred boundary failed to render:', error);
    pass.failed = true;
    if (state === 'rejected') return null;
    // Redacted like the reason of a rejected value in the hydration data.
    const reason = new Error(exposedDeferredError(error));
    return renderSettledBoundary(boundary, 'rejected', reason, pass);
  }
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeStyleRawText(value: string): string {
  return value.replace(/<\/style/gi, '<\\/style');
}

function styleCarrier(
  styles: readonly SSRStyleRegistration[],
  nonce: string
): string {
  if (styles.length === 0) return '';
  const css = styles.map((style) => style.cssText).join('\n');
  return `<style data-askr-style-registry="true" data-askr-deferred-style="true"${nonce}>${escapeStyleRawText(css)}\n</style>`;
}

/**
 * Stream the shell, then one patch per boundary in the order boundaries
 * settle. A boundary whose content renders another pending `Resolve` queues
 * that nested boundary with the same request state; hydration data follows
 * once every boundary, nested ones included, has been patched.
 */
function createDeferredRenderStream(
  initialHtml: string,
  boundaries: readonly DeferredBoundaryRegistration[],
  signal: AbortSignal,
  pass: BoundaryRenderPass,
  runtime: DataRuntime
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const local = new AbortController();
  let cancelled = false;
  let closed = false;
  let unsettled = 0;
  let patched = false;
  const ready: (() => void)[] = [];
  const drain = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    while (
      !closed &&
      !cancelled &&
      (controller.desiredSize ?? 0) > 0 &&
      ready.length
    ) {
      ready.shift()!();
    }
  };
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cleanup = () => {
    ready.length = 0;
    signal.removeEventListener('abort', abort);
  };
  const close = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (closed) return;
    closed = true;
    cleanup();
    controller.close();
  };
  const fail = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    error: unknown
  ) => {
    if (closed) return;
    closed = true;
    cleanup();
    local.abort(error);
    controller.error(error);
  };
  const abort = () => {
    local.abort(signal.reason);
    if (controllerRef) close(controllerRef);
  };
  signal.addEventListener('abort', abort, { once: true });

  const streamBoundary = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    boundary: DeferredBoundaryRegistration
  ) => {
    unsettled += 1;
    pass.places.push(boundary.place!);
    void settleWithSignal(boundary.promise, local.signal)
      .then(
        (value) => ({ state: 'fulfilled' as const, payload: value }),
        (error: unknown) => ({ state: 'rejected' as const, payload: error })
      )
      .then(({ state, payload }) => {
        if (cancelled || closed || local.signal.aborted) return;
        ready.push(() => {
          try {
            const rendered = renderSettledBoundary(
              boundary,
              state,
              payload,
              pass
            );
            if (rendered) {
              const nonce = pass.cspNonce
                ? ` nonce="${escapeHtmlAttribute(pass.cspNonce)}"`
                : '';
              controller.enqueue(
                encoder.encode(
                  deferredPatchChunk({
                    token: pass.boundaryToken,
                    id: boundary.id,
                    namespace: boundary.site?.namespace,
                    html: rendered.html,
                    styles: styleCarrier(rendered.styles, nonce),
                    nonce,
                    first: !patched,
                    last: unsettled === 1 && rendered.boundaries.length === 0,
                  })
                )
              );
              patched = true;
              for (const nested of rendered.boundaries) {
                streamBoundary(controller, nested);
              }
            }
            unsettled -= 1;
            if (unsettled > 0) return;
            const data = pass.portals
              ? markStreamed(pass.data, pass.places)
              : pass.data;
            const hydration = serializeHydrationRenderData(
              pass.failed ? markFailed(data) : (data ?? undefined),
              runtime
            );
            if (hydration) controller.enqueue(encoder.encode(hydration));
            close(controller);
          } catch (error) {
            fail(controller, error);
          }
        });
        drain(controller);
      });
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      if (signal.aborted) {
        abort();
        return;
      }
      controller.enqueue(encoder.encode(stripHydrationPayload(initialHtml)));
      for (const boundary of boundaries) streamBoundary(controller, boundary);
    },
    pull: drain,
    cancel(reason) {
      cancelled = true;
      local.abort(reason);
      cleanup();
    },
  });
}

/** Resolve and render a route request for SSR, streaming the body when possible. */
export async function renderRouteRequest(
  options: RenderRouteRequestOptions
): Promise<RenderRouteRequestResult> {
  return renderRouteRequestInternal(options);
}

/** Resolve and render a route request for SSR, always fully buffering the HTML. */
export async function renderRouteRequestToString(
  options: RenderRouteRequestOptions
): Promise<RenderRouteRequestResult> {
  const result = await renderRouteRequestInternal(options);
  if (result.kind !== 'render' || !result.stream) return result;
  const buffered = {
    ...result,
    html: await new Response(result.stream).text(),
    stream: undefined,
  };
  // The record is private (non-enumerable), so the spread above drops it.
  if (result.record) {
    Object.defineProperty(buffered, 'record', {
      value: result.record,
      enumerable: false,
    });
  }
  return buffered;
}

async function renderRouteRequestInternal(
  options: RenderRouteRequestOptions
): Promise<RenderRouteRequestResult> {
  if (!options?.registry) {
    throw new TypeError('renderRouteRequest requires options.registry.');
  }

  const cspNonce = validateCspNonce(options.cspNonce);
  const manifest = options.registry.manifest;
  const inputRequest =
    options.request ??
    new Request(new URL(options.url, 'http://localhost'), {
      signal: options.signal,
    });
  const signal =
    options.signal && options.signal !== inputRequest.signal
      ? AbortSignal.any([options.signal, inputRequest.signal])
      : (options.signal ?? inputRequest.signal);
  const request =
    signal === inputRequest.signal
      ? inputRequest
      : new Request(inputRequest, { signal });
  const routeUrl = new URL(options.url, request.url);
  const requestUrl = new URL(request.url);
  if (
    routeUrl.pathname !== requestUrl.pathname ||
    routeUrl.search !== requestUrl.search
  ) {
    throw new TypeError(
      'renderRouteRequest: request URL must match options.url pathname and query.'
    );
  }
  const runtime = options.dataRuntime ?? createDataRuntime();
  const prefetch =
    options.queryPrefetch ??
    createQueryPrefetchContext({
      runtime,
      registry: options.queryRegistry,
      request,
      signal,
      mode: 'ssr',
      telemetry: options.telemetry,
    });
  const createContext = (): RenderContext =>
    createRenderContext(options.seed, {
      url: options.url,
      basePath: manifest.basePath,
      routes: options.registry.routes,
      routeAuth: options.auth ?? manifest.auth,
      data: options.data,
      framework: options.framework,
      signal,
      dataRuntime: runtime,
      queryPrefetch: prefetch,
      mode: 'ssr',
      cspNonce,
    });
  const context = createContext();
  return withTelemetry(options.telemetry?.ssrRender, {}, () =>
    withRenderContextAsync(context, async () => {
      const resolved = await resolveRouteRequest(options.url, {
        registry: options.registry,
        mode: 'ssr',
        auth: options.auth ?? manifest.auth,
        authContext: options.authContext,
        request,
        signal,
        telemetry: options.telemetry,
        routeErrors: true,
      });
      if (!resolved) return { kind: 'no-match' };
      if (resolved.kind === 'deny') {
        const denied = deniedRouteRecord(resolved);
        // Without a `forbidden` component the host owns the denial response.
        if (!denied) return resolved;
        return renderOutcome({
          context,
          createContext,
          handler: createDeniedHandler(resolved),
          params: {},
          record: denied,
          extra: { status: resolved.status, denied: true },
        });
      }
      if (resolved.kind !== 'render') return resolved;
      const failure = isRouteErrorResult(resolved)
        ? { error: routeErrorOf(resolved) }
        : undefined;
      const handler = resolved.handler;
      const record = resolved.record;
      const layout = getRouteLayoutData(resolved);
      // The page's loader data is as old as this render, not as hydration.
      const loadedAt =
        hasRouteRenderData(resolved) || layout ? Date.now() : undefined;
      try {
        return renderOutcome({
          context,
          createContext,
          handler,
          params: resolved.params,
          record,
          extra: failure
            ? { status: 500, error: failure.error }
            : record?.isFallback
              ? { status: 404 }
              : {},
          transportError: failure
            ? (publicRouteError(failure.error) as Error)
            : undefined,
          loadedAt,
        });
      } catch (error) {
        // A render failure shows the route's declared error component.
        if (failure || !record || !routeErrorComponent(record)) throw error;
        const shown = publicRouteError(error);
        // The error page renders for the same visitor, inside the same
        // layouts: the identity and the group/page loader data carry over.
        const retry = createContext();
        retry.authContext = context.authContext;
        const errorHandler = createRouteErrorHandler(record, shown)!;
        const layoutHydration = pageRenderEnvelope(context.hydrationData)
          .framework[ROUTE_LAYOUT_DATA];
        return renderOutcome({
          context: retry,
          createContext,
          handler: layout
            ? bindResolvedRouteData(
                errorHandler,
                undefined,
                undefined,
                {
                  values: layout,
                  hydration: Array.isArray(layoutHydration)
                    ? layoutHydration
                    : undefined,
                },
                false
              )
            : errorHandler,
          params: resolved.params,
          record,
          extra: { status: 500, error },
          transportError: shown,
          loadedAt,
        });
      }
    })
  );

  /** Render one resolved handler into a result, in the given request context. */
  function renderOutcome(input: {
    context: RenderContext;
    createContext: () => RenderContext;
    handler: RouteHandler;
    params: Record<string, string>;
    record: RouteRecord | undefined;
    extra: {
      status?: 401 | 403 | 404 | 500;
      error?: unknown;
      denied?: true;
    };
    transportError?: Error;
    loadedAt?: number;
  }): Extract<RenderRouteRequestResult, { kind: 'render' }> {
    const { context, record, extra } = input;
    context.params = input.params;
    if (input.loadedAt !== undefined) {
      const current = pageRenderEnvelope(context.hydrationData);
      context.hydrationData = withPageFramework(current, {
        ...current.framework,
        [ROUTE_LOADED_AT]: input.loadedAt,
      });
    }
    if (context.hydrationData) {
      context.hydrationData = withHydratedAuth(
        context.hydrationData,
        options.auth ?? manifest.auth,
        context.authContext
      );
    }
    if (input.transportError) {
      const current = pageRenderEnvelope(context.hydrationData);
      context.hydrationData = withPageFramework(current, {
        ...current.framework,
        [ROUTE_ERROR_OUTCOME]: routeErrorOutcome(input.transportError),
      });
    }
    context.createBoundaryToken = createBoundaryToken;
    const sink = new StringSink();
    renderSSRRouteAppToSink({
      route: { path: '', handler: input.handler },
      params: input.params,
      data: options.data,
      ctx: context,
      sink,
    });
    sink.end();
    const html = sink.toString();
    const boundaries = [...context.deferredBoundaries];
    // A streamed response embeds query data only after its last boundary;
    // fail before the shell is sent rather than truncating the stream.
    if (boundaries.length > 0) dehydrateDataRuntime(runtime);
    const result: Extract<RenderRouteRequestResult, { kind: 'render' }> = {
      kind: 'render',
      html,
      styles: Array.from(context.ssrStyles.values()),
      ...(boundaries.length > 0
        ? {
            stream: createDeferredRenderStream(
              html,
              boundaries,
              signal,
              {
                seed: options.seed,
                data: context.hydrationData,
                cspNonce,
                boundaryToken: context.boundaryToken!,
                portals: hasPortalContent(context),
                places: [],
                authContext: context.authContext,
                route: {
                  url: context.url,
                  routes: context.routes,
                  basePath: context.basePath,
                  params: context.params,
                },
              },
              runtime
            ),
          }
        : {}),
      params: input.params,
      // A host serving this result needs the status without reaching for
      // the private record: a fallback match is a not-found page.
      ...extra,
    };
    if (record) {
      Object.defineProperty(result, 'record', {
        value: record,
        enumerable: false,
      });
    }
    return result;
  }
}
