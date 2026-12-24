import type { RouteHandler, RouteRegistry } from '../common/router';
import type { DataRuntime } from '../data/types';
import { resolveRouteFromRoutes } from '../router/route-matching';
import { createRenderContext, type SSRData } from './context';
import type { PageRenderEnvelope } from '../common/page-render-envelope';
import {
  normalizeRouteBasePath,
  removeRouteBasePath,
} from '../router/base-path';
import { validateCspNonce } from '../csp-nonce';
import { renderSSRRouteAppToSink, renderToStringSync } from './render-sync';
import { deferredPatchChunk } from './deferred-patch';
import {
  getActiveRenderContext,
  setDeferredBoundaryParent,
} from '../common/render-context';
import type { VNode } from './types';
import { StringSink } from './sink';
import type { AuthContext } from '@askrjs/auth';

function sameRouteParams(
  left: Record<string, string> | undefined,
  right: Record<string, string> | undefined
): boolean {
  if (!left || !right) {
    return !left && !right;
  }

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }

  for (const key of leftKeys) {
    if (left[key] !== right[key]) {
      return false;
    }
  }

  return true;
}

/** Request, registry, and resolved handler for a synchronous route render. */
export interface ResolvedRouteRender {
  url: string;
  registry: RouteRegistry;
  handler: RouteHandler;
  params?: Record<string, string>;
  options?: {
    seed?: number;
    data?: SSRData;
    dataRuntime?: DataRuntime;
    envelope?: PageRenderEnvelope;
    layoutData?: ReadonlyMap<unknown, unknown>;
    cspNonce?: string;
  };
}

/** @internal Render a resolved route handler, with the request-local auth context used by hydration verification. */
export function renderResolvedForHydrationSync(
  opts: ResolvedRouteRender,
  authContext: AuthContext | undefined
): string {
  const { url, registry, handler, params, options } = opts;
  const routes = registry.routes;
  const requestUrl = new URL(url, 'http://localhost');
  const logicalTarget = removeRouteBasePath(
    `${requestUrl.pathname}${requestUrl.search}${requestUrl.hash}`,
    normalizeRouteBasePath(registry.manifest.basePath)
  );

  const matchedIndex = routes.findIndex((route) => {
    if (logicalTarget === undefined) return false;
    const resolved = resolveRouteFromRoutes(
      new URL(logicalTarget, 'http://localhost').pathname,
      [route]
    );

    return (
      resolved !== null &&
      resolved.handler === route.handler &&
      sameRouteParams(resolved.params, params ?? {})
    );
  });

  if (matchedIndex < 0) {
    throw new Error(
      `renderResolvedForHydrationSync: no route found for url: ${url}`
    );
  }

  const effectiveRoutes = routes.map((route, index) =>
    index === matchedIndex ? { ...route, handler } : route
  );
  const matchedRoute = routes[matchedIndex]!;
  const cspNonce = validateCspNonce(options?.cspNonce);
  const ctx = createRenderContext(options?.seed, {
    url,
    basePath: registry.manifest.basePath,
    data: options?.data,
    params,
    routes: effectiveRoutes,
    routeAuth: registry.manifest.auth,
    authContext,
    dataRuntime: options?.dataRuntime,
    envelope: options?.envelope,
    layoutData: options?.layoutData,
    cspNonce,
  });
  // Never `d`, whose boundaries `applyDeferredStreamPatches` reads as old ones.
  ctx.boundaryToken = 'v';
  const sink = new StringSink();
  renderSSRRouteAppToSink({
    route: { ...matchedRoute, handler },
    params: params ?? {},
    data: options?.data,
    ctx,
    sink,
  });
  sink.end();
  // What `Resolve`s streamed by `withStreamedPlaces` left to patch.
  let patches = '';
  const pending = [...ctx.deferredBoundaries];
  for (const boundary of pending) {
    const { state, value, error } = boundary.value!;
    if (state === 'pending') continue;
    const html = renderToStringSync(
      () => {
        const context = getActiveRenderContext()!;
        setDeferredBoundaryParent(context, boundary.id, boundary.place);
        return (
          state === 'fulfilled'
            ? boundary.fulfilled(value)
            : boundary.rejected(error)
        ) as VNode;
      },
      {},
      {
        seed: options?.seed,
        envelope: options?.envelope,
        cspNonce,
        authContext,
        route: {
          url: ctx.url,
          routes: ctx.routes,
          basePath: ctx.basePath,
          params: ctx.params,
        },
        site: boundary.site,
        patch: boundary.id,
        boundaryToken: 'v',
        onContext: (context) => pending.push(...context.deferredBoundaries),
      }
    );
    patches += deferredPatchChunk({
      token: 'v',
      id: boundary.id,
      namespace: boundary.site?.namespace,
      html,
      styles: '',
      nonce: '',
      first: false,
      last: false,
    });
  }
  return sink.toString() + patches;
}
