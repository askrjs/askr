import type { AuthContext, AuthDecision } from '@askrjs/auth';
import type {
  AccessDecision,
  RouteAuthOptions,
  RouteDestination,
  RouteContext,
  RouteMetaContext,
  RouteHandler,
  RouteOptions,
  RouteScopeLoader,
  RouteStaleTime,
  RoutePolicy,
  RouteRecord,
  RouteRenderResult,
  RouteRequestOptions,
  RouteRequestResult,
  AccessRedirectDecision,
} from '../common/router';
import { isPromiseLike } from '../common/promise';
import { getActiveRenderContext } from '../common/render-context';
import {
  pageRenderEnvelope,
  replacePageRoute,
} from '../common/page-render-envelope';
import type { CoreTelemetry } from '../common/telemetry';
import { withTelemetry } from '../common/telemetry';
import { createQueryPrefetchContext } from '../data/query-registry';
import type { DataRuntime } from '../data/types';
import {
  buildRouteContext,
  buildRouteContextBase,
  parseLocation,
} from './route-context';
import { emptyRouteSearch, parseRouteSearch } from './route-search';
import { getRenderHandler } from './rendering';
import { getMatchingRouteRecord } from './route-matching';
import { getActiveRouteAuthOptions } from './store';
import { setCurrentAuth, unresolvedAuth } from './auth';
import { _preloadRouteRecord, _routeRecordLoadFailure } from './lazy';
import {
  loadThroughCache,
  routeLoaderKey,
  seedLoaderCache,
  type CachedLoad,
} from './route-loader-cache';
import type { InternalRouteRecord } from './internal-types';
import {
  prepareRouteHydrationData,
  ROUTE_HYDRATION_METADATA,
  ROUTE_LAYOUT_DATA,
  validateRouteHydrationData,
  withoutRouteHydrationMetadata,
  type PreparedRouteHydrationData,
} from './route-hydration';
import { withPageFramework } from '../common/page-render-envelope';
import {
  checkAccessDecision,
  exposeRedirectDecision,
  markRouterRedirect,
  redirectDecision,
} from './policy';
import { formatNavigationUrl, resolveNavigationUrl } from '../common/url';
import { normalizeRouteBasePath, removeRouteBasePath } from './base-path';
import { getSessionAuthState } from './session-auth-state';
import { RouteDataLoadError } from './route-data-loader';
import { canonicalPathRedirect } from './path-canonical';
import {
  createRouteErrorHandler,
  markDeniedRoute,
  markRouteErrorResult,
  publicRouteError,
  routeErrorComponent,
  routeForbiddenComponent,
} from './route-error';
import { loadDocument } from './document-navigation';
import { reloadForStaleDeployment } from './stale-deployment';
import { isAbortError } from './route-data-loader';

export { resolveRoute } from './route-matching';

function isAbortLikeError(error: unknown): boolean {
  return isAbortError(error);
}

/** Tell session recovery where a resolution of `owner` ended up. */
function settleSessionRecovery(
  result: RouteRequestResult | PromiseLike<RouteRequestResult>,
  auth: RouteAuthOptions | undefined,
  owner: object,
  target: string,
  basePath: string
): void {
  const state = getSessionAuthState(auth);
  if (!state) return;
  if (isPromiseLike(result)) {
    void Promise.resolve(result).then(
      (next) => settleSessionRecovery(next, auth, owner, target, basePath),
      () => undefined
    );
  } else if (result) {
    state.settled(
      owner,
      result.kind === 'redirect' ? target : undefined,
      basePath
    );
  }
}

function rememberResolvedAuth(
  result: RouteRequestResult | PromiseLike<RouteRequestResult>,
  auth: AuthContext
): void {
  if (isPromiseLike(result)) {
    void Promise.resolve(result).then(
      (settled) => rememberResolvedAuth(settled, auth),
      () => undefined
    );
    return;
  }
  if (result && typeof result === 'object' && result.kind !== 'render') {
    resolvedAuthContexts.set(result, auth);
  }
}

const routeRenderContexts = new WeakMap<object, RouteContext>();
const routeRenderData = new WeakMap<object, unknown>();
const routeLayoutData = new WeakMap<object, ReadonlyMap<unknown, unknown>>();
/**
 * Group/page loader results that did load before another loader failed,
 * keyed by that failure, so the error component renders inside layouts that
 * have their data.
 */
const partialLayoutData = new WeakMap<object, BoundLayoutData>();
const routeRevalidations = new WeakMap<object, Promise<unknown[]>>();
const routeRevalidationCurrent = new WeakMap<object, () => boolean>();

export function getRouteRenderContext(
  result: RouteRenderResult
): RouteContext | undefined {
  return routeRenderContexts.get(result);
}

/**
 * Make the identity a client navigation resolved the browser's current one.
 * Called by the navigation commit boundary and at initial mount, so a
 * pending, failed or superseded navigation never changes what the rendered
 * page reads from `currentAuth()`.
 */
export function publishResolvedAuth(result: RouteRequestResult): void {
  if (!result || typeof result !== 'object') return;
  const auth =
    (result.kind === 'render'
      ? routeRenderContexts.get(result)?.auth
      : undefined) ?? resolvedAuthContexts.get(result);
  if (auth) setCurrentAuth(auth, 'spa');
}

/** The identity each browser resolution produced, for denials and redirects. */
const resolvedAuthContexts = new WeakMap<object, AuthContext>();

/** The context metadata sources receive: the route context plus loader data. */
export function getRouteMetaContext(
  result: RouteRenderResult
): RouteMetaContext | undefined {
  const context = routeRenderContexts.get(result);
  if (!context) return undefined;
  const full = withSearchParams(context);
  return routeRenderData.has(result)
    ? { ...full, data: routeRenderData.get(result) }
    : full;
}

export function getRouteRenderData(result: RouteRenderResult): unknown {
  return routeRenderData.get(result);
}

/** Router-owned inspection of the record selected by request resolution. */
export function resolvedRouteHasLoader(result: RouteRenderResult): boolean {
  return typeof result.record?.options?.loader === 'function';
}

function createRouteRenderResult(
  record: RouteRecord,
  params: Record<string, string>,
  context: RouteContext,
  handler: RouteHandler
): RouteRenderResult {
  const result: RouteRenderResult = { kind: 'render', handler, params };
  Object.defineProperty(result, 'record', {
    value: record,
    enumerable: false,
  });
  routeRenderContexts.set(result, context);
  return result;
}

function getDefaultRouteMode(): RouteContext['mode'] {
  return typeof window !== 'undefined' ? 'spa' : 'ssr';
}

function withoutInitialRouteHydrationMetadata(
  envelope: ReturnType<typeof replacePageRoute>
) {
  return withPageFramework(
    envelope,
    withoutRouteHydrationMetadata(envelope.framework) ?? {}
  );
}

/** Group/page loader results bound to one route render. */
export interface BoundLayoutData {
  readonly values: ReadonlyMap<unknown, unknown>;
  /** JSON transport array aligned with the record's loader chain (SSR only). */
  readonly hydration?: readonly unknown[];
}

/** @internal Bind resolved loader output to one route subtree and its hydration envelope. */
export function bindResolvedRouteData(
  handler: RouteHandler,
  data: unknown,
  hydration?: PreparedRouteHydrationData,
  layout?: BoundLayoutData,
  hasLeafData = true
): RouteHandler {
  return (params, context) => {
    const renderContext = getActiveRenderContext();
    if (renderContext) {
      if (hasLeafData) {
        const envelope = replacePageRoute(renderContext.renderData, data);
        renderContext.renderData = hydration
          ? envelope
          : withoutInitialRouteHydrationMetadata(envelope);
        const hydrationEnvelope = replacePageRoute(
          renderContext.hydrationData,
          hydration?.data ?? data
        );
        renderContext.hydrationData = hydration
          ? withPageFramework(hydrationEnvelope, {
              ...hydrationEnvelope.framework,
              [ROUTE_HYDRATION_METADATA]: hydration.metadata,
            })
          : withoutInitialRouteHydrationMetadata(hydrationEnvelope);
      }
      if (layout) {
        renderContext.layoutData = layout.values;
        if (layout.hydration) {
          const current = pageRenderEnvelope(renderContext.hydrationData);
          renderContext.hydrationData = withPageFramework(current, {
            ...current.framework,
            [ROUTE_LAYOUT_DATA]: layout.hydration,
          });
        }
      }
    }
    return handler(params, context);
  };
}

/** Group/page loader results of a resolved render, keyed by loader function. */
export function getRouteLayoutData(
  result: RouteRenderResult
): ReadonlyMap<unknown, unknown> | undefined {
  return routeLayoutData.get(result);
}

/**
 * Insert the loader data hydration adopted into the loader cache, under the
 * keys a client resolution of the same location computes, so returning to the
 * first page does not run its loaders again. A leaf that declares
 * `dehydrate()` is skipped: the page holds only part of its data.
 */
export function seedRouteLoaderCache(
  result: RouteRenderResult,
  runtime: DataRuntime,
  adopted: {
    leaf?: { readonly value: unknown };
    layout?: ReadonlyMap<unknown, unknown>;
    /** When the server ran the loaders; the data is that old, not new. */
    completedAt?: number;
  }
): void {
  const record = result.record;
  const context = routeRenderContexts.get(result);
  if (!record || !context) return;
  const keyFor = (slot: string) =>
    routeLoaderKey(record, record.path, result.params, context.search, slot);
  // A clock ahead of the browser's must not make the data count as fresh
  // for longer than `staleTimeMs`.
  const now = Date.now();
  const completedAt = Math.min(adopted.completedAt ?? now, now);
  const chain = (record as InternalRouteRecord).loaderChain ?? [];
  chain.forEach((scope, index) => {
    if (adopted.layout?.has(scope.loader)) {
      seedLoaderCache(
        runtime,
        keyFor(`layout${index}`),
        adopted.layout.get(scope.loader),
        completedAt
      );
    }
  });
  if (
    adopted.leaf &&
    typeof record.options?.loader === 'function' &&
    !record.options.dehydrate
  ) {
    seedLoaderCache(runtime, keyFor('leaf'), adopted.leaf.value, completedAt);
  }
}

/** Settles with every loader's fresh value once cached data was revalidated. */
export function getRouteRevalidation(
  result: RouteRenderResult
): Promise<unknown[]> | undefined {
  return routeRevalidations.get(result);
}

/** Whether every cached loader entry that produced revalidation data is live. */
export function isRouteRevalidationCurrent(result: RouteRenderResult): boolean {
  return routeRevalidationCurrent.get(result)?.() ?? true;
}

export function hasRouteRenderData(result: RouteRenderResult): boolean {
  return routeRenderData.has(result);
}

type LoaderRun = {
  readonly loader: RouteScopeLoader;
  readonly staleTimeMs: RouteStaleTime;
  /** Separates a group/page loader's cache entry from the leaf's. */
  readonly slot: string;
};

function collectLoaderRuns(
  record: RouteRecord,
  includeLeaf: RouteOptions['loader']
): { runs: LoaderRun[]; layoutCount: number } {
  const chain = (record as InternalRouteRecord).loaderChain ?? [];
  const runs: LoaderRun[] = chain.map((scope, index) => ({
    loader: scope.loader,
    staleTimeMs: scope.staleTimeMs ?? 0,
    slot: `layout${index}`,
  }));
  if (includeLeaf) {
    runs.push({
      loader: includeLeaf as RouteScopeLoader,
      staleTimeMs: record.options?.staleTimeMs ?? 0,
      slot: 'leaf',
    });
  }
  return { runs, layoutCount: chain.length };
}

function assembleLoadedResult(
  record: RouteRecord,
  params: Record<string, string>,
  context: RouteContext,
  request: Request | undefined,
  renderHandler: RouteHandler,
  runs: readonly LoaderRun[],
  layoutCount: number,
  hasLeaf: boolean,
  settled: readonly unknown[]
): RouteRenderResult {
  const data = hasLeaf ? settled[layoutCount] : undefined;
  const layout = new Map<unknown, unknown>();
  for (let index = 0; index < layoutCount; index += 1) {
    layout.set(runs[index]!.loader, settled[index]);
  }
  const route = context.href || context.pathname || record.path;
  const hydration =
    context.mode === 'ssr' && hasLeaf
      ? prepareRouteHydrationData(
          data,
          record.options?.dehydrate,
          { ...context, params, request },
          route
        )
      : undefined;
  const layoutHydration =
    context.mode === 'ssr' && layoutCount > 0
      ? Array.from({ length: layoutCount }, (_, index) => {
          validateRouteHydrationData(settled[index], `${route} (layout)`);
          return settled[index] ?? null;
        })
      : undefined;
  const result = createRouteRenderResult(
    record,
    params,
    context,
    bindResolvedRouteData(
      renderHandler,
      data,
      hydration,
      layoutCount > 0
        ? { values: layout, hydration: layoutHydration }
        : undefined,
      hasLeaf
    )
  );
  if (hasLeaf) routeRenderData.set(result, data);
  if (layoutCount > 0) routeLayoutData.set(result, layout);
  return result;
}

/**
 * A sibling of `result` carrying freshly revalidated loader values, in the
 * order the cached read produced them (group/page loaders, then the leaf).
 */
export function refreshRouteRenderResult(
  result: RouteRenderResult,
  values: readonly unknown[]
): RouteRenderResult | undefined {
  const record = result.record;
  const context = routeRenderContexts.get(result);
  if (!record || !context) return undefined;
  const hasLeaf = typeof record.options?.loader === 'function';
  const { runs, layoutCount } = collectLoaderRuns(
    record,
    record.options?.loader
  );
  return assembleLoadedResult(
    record,
    result.params,
    context,
    undefined,
    getRenderHandler(record),
    runs,
    layoutCount,
    hasLeaf,
    values
  );
}

function withSearchParams(context: RouteContext): RouteContextWithSearch {
  return context.searchParams
    ? (context as RouteContextWithSearch)
    : { ...context, searchParams: emptyRouteSearch() };
}

type RouteContextWithSearch = RouteContext & {
  searchParams: NonNullable<RouteContext['searchParams']>;
};

function buildRenderResult(
  record: RouteRecord,
  params: Record<string, string>,
  baseContext: RouteContext,
  request: Request | undefined,
  telemetry: CoreTelemetry | undefined,
  load: boolean,
  dataRuntime: DataRuntime | undefined,
  assertCurrent?: () => void
): RouteRequestResult | Promise<RouteRequestResult> {
  assertCurrent?.();
  const context = withSearchParams(baseContext);
  const renderHandler = getRenderHandler(record);
  const useLoaders = context.mode !== 'ssg' && load;
  const leafLoader = useLoaders ? record.options?.loader : undefined;
  const { runs, layoutCount } = useLoaders
    ? collectLoaderRuns(record, leafLoader)
    : { runs: [] as LoaderRun[], layoutCount: 0 };
  const preload = record.options?.preload;
  const active = getActiveRenderContext();
  const prefetch =
    active?.queryPrefetch ??
    createQueryPrefetchContext({
      mode: context.mode === 'ssg' ? 'ssr' : context.mode,
      request,
      signal: context.signal,
      runtime: (active?.dataRuntime as DataRuntime | undefined) ?? dataRuntime,
      telemetry,
    });
  // The lazy chunk, preload and every loader are independent: start them
  // together so the slowest decides latency instead of their sum.
  const pending: Array<PromiseLike<unknown>> = [];
  const lazyImport = _preloadRouteRecord(record);
  if (lazyImport) pending.push(lazyImport);
  if (preload) {
    pending.push(
      new Promise<unknown>((resolve) =>
        resolve(preload({ ...context, params, request, data: prefetch }))
      )
    );
  }
  const cacheRuntime = context.mode === 'spa' ? dataRuntime : undefined;
  const loads: CachedLoad[] = [];
  let failure: { error: unknown } | undefined;
  for (const run of runs) {
    const invoke = (signal?: AbortSignal) =>
      withTelemetry(telemetry?.loader, { route: record.path }, () =>
        run.loader({
          ...context,
          ...(signal ? { signal } : {}),
          params,
          request,
        })
      );
    try {
      assertCurrent?.();
      loads.push(
        cacheRuntime
          ? loadThroughCache(
              cacheRuntime,
              routeLoaderKey(
                record,
                record.path,
                params,
                context.search,
                run.slot
              ),
              invoke,
              { signal: context.signal, staleTimeMs: run.staleTimeMs }
            )
          : { value: invoke() }
      );
    } catch (error) {
      failure = { error };
      break;
    }
  }
  const values: unknown[] = loads.map((load) => load.value);
  if (failure) {
    if (pending.length === 0 && loads.length === 0) throw failure.error;
    values.push(Promise.reject(failure.error));
  }
  const asyncLoads = values.some(isPromiseLike);

  const finalize = (settled: unknown[]): RouteRenderResult => {
    assertCurrent?.();
    if (runs.length === 0) {
      return createRouteRenderResult(record, params, context, renderHandler);
    }
    const result = assembleLoadedResult(
      record,
      params,
      context,
      request,
      renderHandler,
      runs,
      layoutCount,
      Boolean(leafLoader),
      settled
    );
    if (loads.some((load) => load.revalidation)) {
      const revalidation = Promise.all(
        loads.map((load, index) => load.revalidation ?? settled[index])
      );
      // A result that is never committed must not leave a rejection unhandled.
      revalidation.catch(() => undefined);
      routeRevalidations.set(result, revalidation);
      routeRevalidationCurrent.set(result, () =>
        loads.every(
          (load) =>
            !load.revalidation || load.isRevalidationCurrent?.() !== false
        )
      );
    }
    return result;
  };
  if (!asyncLoads && pending.length === 0) return finalize(values);
  // With group/page loaders every loader settles before a failure surfaces,
  // so the error component renders inside layouts that have their data.
  const loaded =
    asyncLoads && layoutCount > 0
      ? Promise.allSettled(values).then((outcomes) => {
          const rejected = outcomes.find(
            (outcome): outcome is PromiseRejectedResult =>
              outcome.status === 'rejected'
          );
          if (!rejected) {
            return outcomes.map(
              (outcome) => (outcome as PromiseFulfilledResult<unknown>).value
            );
          }
          rememberPartialLayoutData(
            rejected.reason,
            runs,
            layoutCount,
            outcomes,
            context.mode === 'ssr'
              ? context.href || context.pathname || record.path
              : undefined
          );
          throw rejected.reason;
        })
      : Promise.all(values);
  return Promise.all([loaded, ...pending]).then(([settled]) => {
    // A lazy chunk that failed to load is not a result: surface it here, where
    // the route can show its error component, not later while rendering.
    const failure = lazyImport ? _routeRecordLoadFailure(record) : undefined;
    if (failure) throw failure.error;
    return finalize(settled);
  });
}

/**
 * Keep the group/page loader values that did load against the failure that
 * stops this resolution. On the server they also enter the hydration
 * envelope, as a successful render's would.
 */
function rememberPartialLayoutData(
  error: unknown,
  runs: readonly LoaderRun[],
  layoutCount: number,
  outcomes: readonly PromiseSettledResult<unknown>[],
  ssrRoute: string | undefined
): void {
  if (!error || typeof error !== 'object') return;
  const values = new Map<unknown, unknown>();
  for (let index = 0; index < layoutCount; index += 1) {
    const outcome = outcomes[index]!;
    if (outcome.status === 'fulfilled') {
      values.set(runs[index]!.loader, outcome.value);
    }
  }
  if (values.size === 0) return;
  let hydration: unknown[] | undefined;
  if (ssrRoute !== undefined) {
    try {
      hydration = Array.from({ length: layoutCount }, (_, index) => {
        const outcome = outcomes[index]!;
        if (outcome.status !== 'fulfilled') return null;
        validateRouteHydrationData(outcome.value, `${ssrRoute} (layout)`);
        return outcome.value ?? null;
      });
    } catch {
      // Data the page cannot carry stays out of the envelope; the server
      // render still binds it.
      hydration = undefined;
    }
  }
  partialLayoutData.set(error, { values, hydration });
}

function runPolicies(
  policies: readonly RoutePolicy[],
  context: RouteContext,
  record: RouteRecord,
  params: Record<string, string>,
  request: Request | undefined,
  telemetry: CoreTelemetry | undefined,
  load: boolean,
  dataRuntime: DataRuntime | undefined,
  assertCurrent: (() => void) | undefined,
  start = 0
): RouteRequestResult | Promise<RouteRequestResult> {
  for (let index = start; index < policies.length; index += 1) {
    assertCurrent?.();
    const result = policies[index](context);
    if (isPromiseLike(result)) {
      return Promise.resolve(result).then((decision) =>
        decision.kind === 'allow'
          ? runPolicies(
              policies,
              context,
              record,
              params,
              request,
              telemetry,
              load,
              dataRuntime,
              assertCurrent,
              index + 1
            )
          : checkAccessDecision(decision)
      );
    }
    if (result.kind !== 'allow') return checkAccessDecision(result);
  }
  return buildRenderResult(
    record,
    params,
    context,
    request,
    telemetry,
    load,
    dataRuntime,
    assertCurrent
  );
}

type PathTarget = string | RouteDestination;
type PathSetting =
  | PathTarget
  | ((context: RouteContext) => PathTarget | PromiseLike<PathTarget>);

function resolvePath(
  value: PathSetting | undefined,
  fallback: string,
  context: RouteContext
) {
  return typeof value === 'function' ? value(context) : (value ?? fallback);
}

function appendNext(path: string, href: string): string {
  const target = resolveNavigationUrl(path);
  target.searchParams.set('next', href);
  return formatNavigationUrl(target);
}

function mapAuthDecision(
  decision: AuthDecision,
  context: RouteContext,
  options: RouteAuthOptions | undefined
): AccessDecision | Promise<AccessDecision> {
  if (decision.allowed) return { kind: 'allow' };
  if (decision.reason === 'forbidden') return { kind: 'deny', status: 403 };
  const setting =
    decision.reason === 'unauthenticated'
      ? options?.loginPath
      : options?.authenticatedRedirectTo;
  const target = resolvePath(
    setting,
    decision.reason === 'unauthenticated' ? '/login' : '/',
    context
  );
  const finalize = (path: PathTarget): AccessDecision =>
    markRouterRedirect(
      redirectDecision(
        path,
        {
          replace:
            decision.reason === 'unauthenticated'
              ? context.mode === 'spa'
              : true,
        },
        (href) =>
          decision.reason === 'unauthenticated'
            ? appendNext(href, context.href)
            : href
      )
    );
  return isPromiseLike(target)
    ? Promise.resolve(target).then(finalize)
    : finalize(target);
}

function resolveMatchedRoute(
  record: RouteRecord,
  params: Record<string, string>,
  context: RouteContext,
  authOptions: RouteAuthOptions | undefined,
  request: Request | undefined,
  telemetry: CoreTelemetry | undefined,
  load: boolean,
  dataRuntime: DataRuntime | undefined,
  assertCurrent?: () => void
): RouteRequestResult | Promise<RouteRequestResult> {
  const continueResolution = (decision?: AuthDecision) => {
    assertCurrent?.();
    if (decision) {
      const access = mapAuthDecision(decision, context, authOptions);
      if (isPromiseLike(access)) {
        return Promise.resolve(access).then((next) =>
          next.kind === 'allow'
            ? runPolicies(
                record.options.policies ?? [],
                context,
                record,
                params,
                request,
                telemetry,
                load,
                dataRuntime,
                assertCurrent
              )
            : next
        );
      }
      if (access.kind !== 'allow') return access;
    }
    return runPolicies(
      record.options.policies ?? [],
      context,
      record,
      params,
      request,
      telemetry,
      load,
      dataRuntime,
      assertCurrent
    );
  };
  if (!record.options.auth) return continueResolution();
  const decision = record.options.auth(context.auth);
  return isPromiseLike(decision)
    ? Promise.resolve(decision).then(continueResolution)
    : continueResolution(decision);
}

/**
 * Callers may omit `signal`, and `RouteRequestOptions.signal` is optional in the
 * published contract. Route context still needs an `AbortSignal`, so this stands
 * in for "this caller supplied no cancellation". It never aborts: a route loader
 * receiving it cannot be cancelled through `context.signal`. Prefer passing a
 * real signal.
 */
const NEVER_ABORTED: AbortSignal = new AbortController().signal;

/** Resolve `target` against a route registry, applying auth/policies to produce a render/redirect/deny result. */
export function resolveRouteRequest(
  target: string,
  options: RouteRequestOptions
): RouteRequestResult | Promise<RouteRequestResult> {
  return resolveRouteRequestInternal(target, options);
}

/** @internal Navigation retains the exact app owner through deferred resolution. */
export function resolveOwnedRouteRequest(
  target: string,
  options: RouteRequestOptions,
  assertCurrent: () => void
): RouteRequestResult | Promise<RouteRequestResult> {
  return resolveRouteRequestInternal(target, options, assertCurrent);
}

/** Whether the redirects from `from`, such as a login page's, reach `page`. */
async function leadsBack(
  from: string,
  page: string,
  options: RouteRequestOptions,
  authContext: AuthContext | undefined,
  assertCurrent: (() => void) | undefined
): Promise<boolean> {
  const pathname = (href: string) =>
    resolveNavigationUrl(href).pathname.replace(/(.)\/$/, '$1');
  let next = from;
  for (let hops = 0; hops < 5 && next.startsWith('/'); hops += 1) {
    let result: RouteRequestResult;
    try {
      result = await resolveRouteRequestInternal(
        next,
        {
          ...options,
          authContext,
          load: false,
          prefetch: true,
          routeErrors: false,
        },
        assertCurrent
      );
    } catch {
      // The login page reports its own failure when it is requested.
      return false;
    }
    if (result?.kind !== 'redirect') return false;
    next = result.to;
    if (pathname(next) === pathname(page)) return true;
  }
  return false;
}

function resolveRouteRequestInternal(
  target: string,
  options: RouteRequestOptions,
  assertCurrent?: () => void
): RouteRequestResult | Promise<RouteRequestResult> {
  if (!options?.registry) {
    throw new TypeError('resolveRouteRequest requires options.registry.');
  }
  const basePath = normalizeRouteBasePath(options.registry.manifest.basePath);
  const logicalTarget = removeRouteBasePath(target, basePath);
  if (logicalTarget === undefined) return null;
  return withTelemetry(options.telemetry?.routeMatch, {}, () => {
    const records = options.registry.manifest.records;
    const canonical = canonicalPathRedirect(
      logicalTarget,
      options.registry.manifest
    );
    if (canonical) {
      return basePath ? exposeRedirectDecision(canonical, basePath) : canonical;
    }
    const match = getMatchingRouteRecord(logicalTarget, records);
    if (!match) return null;
    assertCurrent?.();
    const mode = options.mode ?? getDefaultRouteMode();
    const signal =
      options.signal ?? getActiveRenderContext()?.signal ?? NEVER_ABORTED;
    const authOptions = getActiveRouteAuthOptions(
      options.auth ?? options.registry.manifest.auth
    );
    const searchParams = match.record.options.search
      ? parseRouteSearch(
          match.record.options.search,
          parseLocation(logicalTarget).search
        )
      : emptyRouteSearch();
    const base = buildRouteContextBase(logicalTarget, match.params, {
      mode,
      signal,
      searchParams,
    });
    const exposeRedirect = (result: RouteRequestResult): RouteRequestResult =>
      result?.kind === 'redirect'
        ? exposeRedirectDecision(result, basePath)
        : result;
    let resolvedContext: RouteContext | undefined;
    const finalize = (authContext: AuthContext) => {
      assertCurrent?.();
      // A server or hydration render owns its identity at once. A browser
      // navigation publishes it when it commits (see publishResolvedAuth),
      // so a page still on screen keeps the identity it rendered with; a
      // prefetch never publishes.
      if (
        !signal.aborted &&
        !options.prefetch &&
        (mode !== 'spa' || getActiveRenderContext())
      ) {
        setCurrentAuth(authContext, mode);
      }
      resolvedContext = buildRouteContext(logicalTarget, match.params, {
        mode,
        signal,
        authContext,
        searchParams,
      });
      const result = resolveMatchedRoute(
        match.record,
        match.params,
        resolvedContext,
        authOptions,
        options.request,
        options.telemetry,
        options.load !== false,
        options.dataRuntime,
        assertCurrent
      );
      const marked = markDenial(result);
      if (mode === 'spa') rememberResolvedAuth(marked, authContext);
      if (mode === 'spa' && !options.prefetch)
        settleSessionRecovery(
          marked,
          authOptions,
          options.registry.manifest,
          logicalTarget,
          basePath
        );
      if (!basePath) return marked;
      return isPromiseLike(marked)
        ? Promise.resolve(marked).then(exposeRedirect)
        : exposeRedirect(marked);
    };
    const markDenial = (
      result: RouteRequestResult | Promise<RouteRequestResult>
    ): RouteRequestResult | Promise<RouteRequestResult> => {
      // Only a route with a forbidden component needs the marking hop.
      if (!routeForbiddenComponent(match.record)) return result;
      const mark = (next: RouteRequestResult): RouteRequestResult => {
        if (next?.kind !== 'deny' || !routeForbiddenComponent(match.record)) {
          return next;
        }
        // A copy: the decision a policy returned may be shared.
        const denied = { ...next };
        markDeniedRoute(denied, match.record);
        return denied;
      };
      return isPromiseLike(result)
        ? Promise.resolve(result).then(mark)
        : mark(result);
    };
    const showError = (error: unknown): RouteRequestResult => {
      reloadStaleDeployment(error);
      if (
        !options.routeErrors ||
        signal.aborted ||
        isAbortLikeError(error) ||
        !routeErrorComponent(match.record)
      ) {
        throw error;
      }
      assertCurrent?.();
      // A server render shows the page's visitors only what the failure
      // opted in to expose; the host still receives the failure itself.
      const handler = createRouteErrorHandler(
        match.record,
        mode === 'ssr' ? publicRouteError(error) : error
      )!;
      // Layouts above the error component read the loader data that did load.
      const layout =
        error && typeof error === 'object'
          ? partialLayoutData.get(error)
          : undefined;
      const result = createRouteRenderResult(
        match.record,
        match.params,
        resolvedContext ??
          buildRouteContext(logicalTarget, match.params, {
            mode,
            signal,
            authContext: options.authContext ?? unresolvedAuth(mode),
            searchParams,
          }),
        layout
          ? bindResolvedRouteData(handler, undefined, undefined, layout, false)
          : handler
      );
      if (layout) routeLayoutData.set(result, layout.values);
      markRouteErrorResult(result, error);
      return result;
    };
    const reloadStaleDeployment = (error: unknown): void => {
      if (mode !== 'spa' || options.prefetch || signal.aborted) return;
      const url = resolveNavigationUrl(target, window.location.href);
      reloadForStaleDeployment(
        error,
        url.href,
        url.href === window.location.href ? 'replace' : 'push'
      );
    };
    // The server sends a failure that needs sign-in where the client would.
    const redirectToSignIn = (
      error: unknown
    ): RouteRequestResult | Promise<RouteRequestResult> | undefined => {
      if (mode !== 'ssr' || signal.aborted || options.prefetch) return;
      let target;
      try {
        target = getSessionAuthState(authOptions)?.redirect(
          error instanceof RouteDataLoadError ? error.cause : error,
          targetHref(),
          basePath
        );
      } catch (stopped) {
        return showError(stopped);
      }
      if (!target) return;
      const redirect = markRouterRedirect({
        kind: 'redirect' as const,
        to: target.href,
        replace: true,
      });
      if (target.document) return redirect;
      const exposed = basePath ? exposeRedirect(redirect)! : redirect;
      // A login page that sends this visitor straight back would repeat the
      // failure without end.
      const failed = targetHref();
      const loginHref = (exposed as AccessRedirectDecision).to;
      const leads = (identity: AuthContext | undefined) =>
        leadsBack(loginHref, failed, options, identity, assertCurrent);
      // The browser drops its identity before it opens the login page, so the
      // target is decided for an anonymous visitor. The request for that page
      // still carries the host's identity, and must not come straight back.
      const host = options.authContext;
      return (
        host?.authenticated
          ? leads(undefined).then((circle) => circle || leads(host))
          : leads(undefined)
      ).then((circle) =>
        circle
          ? showError(
              Object.assign(
                new Error(
                  `[Askr] Session recovery stopped: ${failed} still needs sign-in, and the login page leads back to it.`
                ),
                { cause: error }
              )
            )
          : exposed
      );
    };
    const recover = (
      error: unknown
    ): RouteRequestResult | Promise<RouteRequestResult> => {
      assertCurrent?.();
      const signIn = redirectToSignIn(error);
      if (signIn !== undefined) return signIn;
      if (serverErrors) return showError(error);
      if (mode !== 'spa' || signal.aborted || options.prefetch) throw error;
      const state = getSessionAuthState(authOptions);
      let recovery;
      try {
        recovery = state?.recover(
          error instanceof RouteDataLoadError ? error.cause : error,
          targetHref(),
          basePath,
          options.registry.manifest
        );
      } catch (stopped) {
        return showError(stopped);
      }
      if (!recovery) return showError(error);
      if (recovery.document) {
        if (!state!.hasMountedRoots())
          loadDocument(
            new URL(recovery.href, window.location.href).href,
            'replace'
          );
        return null;
      }
      const redirect = markRouterRedirect({
        kind: 'redirect' as const,
        to: recovery.href,
        replace: true,
      });
      return basePath ? exposeRedirect(redirect) : redirect;
    };
    // A server render shows a declared error component for a failing route.
    const serverErrors =
      mode === 'ssr' &&
      Boolean(options.routeErrors) &&
      !options.prefetch &&
      Boolean(routeErrorComponent(match.record));
    const targetHref = () => {
      const url = resolveNavigationUrl(
        target,
        typeof window === 'undefined' ? undefined : window.location.href
      );
      return `${url.pathname}${url.search}${url.hash}`;
    };
    try {
      const result = options.authContext
        ? finalize(options.authContext)
        : !authOptions?.resolve
          ? finalize(unresolvedAuth(mode))
          : (() => {
              const resolved = authOptions.resolve(base);
              return isPromiseLike(resolved)
                ? Promise.resolve(resolved).then(finalize)
                : finalize(resolved);
            })();
      return (getSessionAuthState(authOptions) ||
        (mode === 'spa' &&
          options.routeErrors &&
          routeErrorComponent(match.record)) ||
        serverErrors) &&
        isPromiseLike(result)
        ? Promise.resolve(result).catch(recover)
        : result;
    } catch (error) {
      return recover(error);
    }
  });
}
