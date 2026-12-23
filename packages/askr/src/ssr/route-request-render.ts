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
  type DeferredBoundarySite,
} from '../common/render-context';
import {
  serializeHydrationRenderData,
  withHydratedAuth,
} from './hydration-data';
import type { PageRenderEnvelope } from '../common/page-render-envelope';
import { validateCspNonce } from '../csp-nonce';
import { createBoundaryToken } from './deferred-patch';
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
  cspNonce: string | undefined;
  authContext: AuthContext | undefined;
  route: RenderRouteState;
  /** Marks this response's boundaries. */
  boundaryToken: string;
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
      if (context) setDeferredBoundaryParent(context, boundary.id);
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
      boundaryToken: pass.boundaryToken,
      onContext: (context) => {
        styles.push(...context.ssrStyles.values());
        boundaries.push(...context.deferredBoundaries);
      },
    }
  );
  return { html: stripHydrationPayload(html), styles, boundaries };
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

/**
 * A patch is parsed in a `<template>`, which reads table rows and options as
 * such but knows nothing of SVG or MathML, so foreign content is written inside
 * the elements (`depth` of them) that the apply step unwraps.
 */
function patchWrapper(
  namespace: DeferredBoundarySite['namespace'] | undefined
): { open: string; close: string; depth: 1 | 2 } | undefined {
  if (namespace === 'svg' || namespace === 'math') {
    return {
      open: `<${namespace}>`,
      close: `</${namespace}>`,
      depth: 1,
    };
  }
  if (namespace === 'math-annotation') {
    return {
      open: '<math><annotation-xml>',
      close: '</annotation-xml></math>',
      depth: 2,
    };
  }
  return undefined;
}

/**
 * The template and the script that moves its content to the boundary's place.
 * The script's range covers markers the parser left in different parents, such
 * as around rows it wrapped in an implied `tbody`. A live range is updated on
 * every later mutation, so the script then moves it to the template's inert
 * document; without that, many patches cost quadratic time.
 */
function patchChunk(
  boundary: DeferredBoundaryRegistration,
  html: string,
  styles: readonly SSRStyleRegistration[],
  cspNonce: string | undefined
): string {
  const { id } = boundary;
  const wrapper = patchWrapper(boundary.site?.namespace);
  const styleCarrier =
    styles.length === 0
      ? ''
      : `<style data-askr-style-registry="true" data-askr-deferred-style="true"${
          cspNonce ? ` nonce="${escapeHtmlAttribute(cspNonce)}"` : ''
        }>${escapeStyleRawText(styles.map((style) => style.cssText).join('\n'))}\n</style>`;
  return (
    `${styleCarrier}<template data-askr-deferred-patch="${escapeHtmlAttribute(id)}"${
      wrapper ? ` data-askr-deferred-wrap="${wrapper.depth}"` : ''
    }>${wrapper ? wrapper.open + html + wrapper.close : html}</template>` +
    `<script${cspNonce ? ` nonce="${escapeHtmlAttribute(cspNonce)}"` : ''} data-askr-deferred-apply="${escapeHtmlAttribute(id)}">(function(s){var t=s.previousElementSibling;var c=t&&t.previousElementSibling;var r=document.querySelector('style[data-askr-style-registry="true"]:not([data-askr-deferred-style])');if(c&&c.tagName==='STYLE'&&r&&r!==c){r.append(c.textContent||'');c.remove();}else if(c&&c.tagName==='STYLE'){c.removeAttribute('data-askr-deferred-style');}var w=document.createTreeWalker(document,128),f=function(d,n){while((n=w.nextNode())&&n.data!=d);return n},a=f(${JSON.stringify(`askr:${id}`)}),z=f(${JSON.stringify(`/askr:${id}`)});if(z&&t){var p=t.content.cloneNode(true)${
      wrapper
        ? `,o=p.firstChild,e=o${wrapper.depth === 2 ? '.firstChild' : ''};while(e.firstChild)o.before(e.firstChild);o.remove()`
        : ''
    };var g=new Range();g.setStartBefore(a);g.setEndAfter(z);g.deleteContents();g.insertNode(p);g.setStart(t.content,0);}if(t)t.remove();s.remove();})(document.currentScript)</script>`
  );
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
    void settleWithSignal(boundary.promise, local.signal)
      .then(
        (value) => ({ state: 'fulfilled' as const, payload: value }),
        (error: unknown) => ({ state: 'rejected' as const, payload: error })
      )
      .then(({ state, payload }) => {
        if (cancelled || closed || local.signal.aborted) return;
        ready.push(() => {
          try {
            const rendered = renderBoundary(boundary, state, payload, pass);
            controller.enqueue(
              encoder.encode(
                patchChunk(
                  boundary,
                  rendered.html,
                  rendered.styles,
                  pass.cspNonce
                )
              )
            );
            for (const nested of rendered.boundaries) {
              streamBoundary(controller, nested);
            }
            unsettled -= 1;
            if (unsettled > 0) return;
            const hydration = serializeHydrationRenderData(
              pass.data ?? undefined,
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
    const boundaryToken = createBoundaryToken();
    context.boundaryToken = boundaryToken;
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
                boundaryToken,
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
