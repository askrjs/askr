import type {
  AccessDenyDecision,
  RouteMeta,
  RouteRequestResult,
  ResolvedRoute,
} from '../common/router';
import type { ComponentFunction } from '../common/component';
import type { AppRenderRouteState } from '../common/app-render-runtime';
import {
  prepareRootUpdate,
  type PreparedRootUpdate,
} from '../common/root-update';
import { logger } from '../common/logger';
import { reportUncaughtErrorLater } from '../common/report-error';
import { flushSync } from '../core/reactive/scheduler';
import {
  getCurrentPathname,
  getCurrentHref,
  getWindowHref,
  setCurrentRouteLocation,
  syncAppRegistrationLocation,
  syncRegisteredRouteSnapshot,
} from './navigation-registry';
import {
  getRouteRenderData,
  hasRouteRenderData,
  publishResolvedAuth,
  getRouteLayoutData,
} from './resolution';
import { reconcileRouteMeta } from './metadata';
import { settleNavigationChunks } from './stale-deployment';
import { readClientAuth, setCurrentAuth } from './auth';
import {
  createDeniedHandler,
  isRouteErrorResult,
  rootRendersRouteError,
  setRootRendersRouteError,
} from './route-error';
export { createDeniedStatusNode } from './route-error';
import { isStaleRouteRequest } from './navigation-request';
import { isTraversalUnrendered, setTraversalUnrendered } from './history-index';
import {
  hasCurrentNavigationOwners,
  isRenderResult,
  type AppNavigationTarget,
} from './navigation-types';

const EMPTY_ROUTE_META: Readonly<RouteMeta> = Object.freeze({});
let navigationApplyDepth = 0;
let navigationRollbackDepth = 0;
const deferredNavigations: Array<() => void> = [];

/** Location updates of a page that is published before its URL is written. */
let pendingLocationUpdates: Array<() => void> | null = null;

/**
 * Keep an update of the current location until the page that asked for it has
 * its URL. Refs, tasks and watches of a pushed page run before that.
 */
export function deferUntilLocationCommits(update: () => void): boolean {
  if (!pendingLocationUpdates) return false;
  pendingLocationUpdates.push(update);
  return true;
}

const renderedRevisions = new WeakMap<object, number>();

/** Changes each time a navigation or refresh renders `app`'s route again. */
export function getRenderedRevision(app: object): number {
  return renderedRevisions.get(app) ?? 0;
}

/** Keep user navigation callbacks outside a partially applied root batch. */
export function deferNavigationUntilCommitSettles(
  navigate: () => void
): boolean {
  if (navigationApplyDepth === 0 && navigationRollbackDepth === 0) return false;
  deferredNavigations.push(navigate);
  return true;
}

function scheduleDeferredNavigations(): void {
  if (
    navigationApplyDepth > 0 ||
    navigationRollbackDepth > 0 ||
    deferredNavigations.length === 0
  ) {
    return;
  }
  const pending = deferredNavigations.splice(0);
  queueMicrotask(() => {
    for (const navigate of pending) {
      try {
        navigate();
      } catch (error) {
        reportUncaughtErrorLater(error);
      }
    }
  });
}

/** The last rendered destination's identity becomes the client identity. */
function publishNavigationAuth(targets: readonly AppNavigationTarget[]): void {
  for (let index = targets.length - 1; index >= 0; index -= 1) {
    const resolved = targets[index]?.resolved;
    if (resolved && (isRenderResult(resolved) || resolved.kind === 'deny')) {
      publishResolvedAuth(resolved);
      return;
    }
  }
}

/**
 * The last app with resolved metadata owns the document head. When no
 * destination declares any, the previous route's metadata is still replaced
 * by an empty set so it cannot describe a page it no longer belongs to.
 */
function reconcileNavigationMetadata(
  targets: readonly AppNavigationTarget[]
): void {
  for (let index = targets.length - 1; index >= 0; index -= 1) {
    const metadata = targets[index]?.metadata;
    if (metadata) {
      reconcileRouteMeta(metadata);
      return;
    }
  }
  if (targets.length > 0) reconcileRouteMeta(EMPTY_ROUTE_META);
}

function createDeniedResolvedRoute(
  decision: AccessDenyDecision
): ResolvedRoute {
  return { handler: createDeniedHandler(decision), params: {} };
}

function bindResolvedRouteHandler(resolved: ResolvedRoute): ComponentFunction {
  return () =>
    resolved.handler(resolved.params) as ReturnType<ComponentFunction>;
}

function flattenLifecycleErrors(error: unknown, result: unknown[]): void {
  if (error instanceof AggregateError) {
    for (const nested of error.errors) {
      flattenLifecycleErrors(nested, result);
    }
    return;
  }

  result.push(error);
}

function reportRouteCleanupErrors(errors: unknown[]): void {
  for (const error of errors) {
    const flattened: unknown[] = [];
    flattenLifecycleErrors(error, flattened);
    for (const cleanupError of flattened.length > 0 ? flattened : [error]) {
      logger.error('[Askr] route cleanup failed:', cleanupError);
    }
  }
}

function getResolvedRouteHandler(resolved: RouteRequestResult): ResolvedRoute {
  if (!resolved) {
    throw new Error('[Askr] cannot prepare an unmatched navigation target');
  }
  if (resolved.kind === 'deny') {
    return createDeniedResolvedRoute(resolved);
  }
  if (!isRenderResult(resolved)) {
    throw new Error('[Askr] cannot prepare a redirect as a destination root');
  }
  return {
    handler: resolved.handler,
    params: resolved.params,
  };
}

function prepareNavigationRoot(
  target: AppNavigationTarget,
  href: string,
  replaceLifetime: boolean,
  locationState: AppRenderRouteState
): PreparedRootUpdate {
  const resolved = target.resolved;
  return prepareRootUpdate(target.app.instance, {
    handler: bindResolvedRouteHandler(getResolvedRouteHandler(resolved)),
    href,
    locationState,
    routeData: isRenderResult(resolved)
      ? getRouteRenderData(resolved)
      : undefined,
    hasRouteData: isRenderResult(resolved) && hasRouteRenderData(resolved),
    layoutData: isRenderResult(resolved)
      ? getRouteLayoutData(resolved)
      : undefined,
    replaceLifetime,
  });
}

/**
 * Render every destination root, then commit all of them or none. Lifecycle
 * work of the committed destination runs before history is updated, so a
 * navigation it starts supersedes this one.
 */
export function commitNavigationRoots(
  requestId: number,
  pathname: string,
  href: string,
  targets: AppNavigationTarget[],
  locationState: AppRenderRouteState,
  updateHistory: () => void,
  updateScroll: () => void,
  restoreHistory?: () => void,
  isCommitCurrent: () => boolean = () => true
): void {
  if (!hasCurrentNavigationOwners(targets)) return;
  const previousPathname = getCurrentPathname();
  const previousHref = getCurrentHref();
  const roots = targets.map((target) => {
    // Entering or leaving an error rendering swaps the root's handler, which
    // only a new lifetime does.
    const replaceLifetime =
      pathname !== target.app.pathname ||
      !isRenderResult(target.resolved) ||
      isRouteErrorResult(target.resolved) ||
      rootRendersRouteError(target.app.instance);
    return {
      target,
      replaceLifetime,
      prepared: prepareNavigationRoot(
        target,
        href,
        replaceLifetime,
        locationState
      ),
    };
  });

  try {
    const previousAuth = readClientAuth();
    const traversalUnrendered = isTraversalUnrendered();
    const rollback = () => {
      const errors: unknown[] = [];
      setTraversalUnrendered(traversalUnrendered);
      navigationRollbackDepth += 1;
      try {
        for (let index = roots.length - 1; index >= 0; index--) {
          errors.push(...roots[index]!.prepared.rollback());
        }
        setCurrentRouteLocation(previousPathname, previousHref);
        setCurrentAuth(previousAuth, 'spa');
        try {
          restoreHistory?.();
        } catch (error) {
          errors.push(error);
        }
      } finally {
        navigationRollbackDepth -= 1;
        scheduleDeferredNavigations();
      }
      reportRouteCleanupErrors(errors);
    };

    // The destination renders with the identity its navigation resolved; a
    // rollback puts the departing page's identity back with its DOM.
    publishNavigationAuth(targets);
    navigationApplyDepth += 1;
    try {
      try {
        // Replacement lifetimes render before refreshed ones.
        for (const replaceLifetime of [true, false]) {
          for (const root of roots) {
            if (root.replaceLifetime === replaceLifetime) root.prepared.apply();
          }
        }
      } catch (error) {
        rollback();
        logger.error('[Askr] navigation failed:', error);
        throw error;
      }
    } finally {
      navigationApplyDepth -= 1;
      scheduleDeferredNavigations();
    }
    // Applying prepared DOM can synchronously run custom-element callbacks.
    // A callback may invalidate the cache entry that produced this refresh.
    if (!isCommitCurrent()) {
      rollback();
      return;
    }
    if (isStaleRouteRequest(requestId)) {
      rollback();
      return;
    }

    // The page on screen is the destination's from here on, so its own refs,
    // tasks and watches may change the location. A traversal is there already;
    // any other navigation writes it below. A refresh of the page that a
    // pending traversal is leaving changes neither.
    const isLocated = getWindowHref() === href;
    const moves = href !== previousHref;
    if (isLocated || moves) setTraversalUnrendered(false);
    const locationUpdates: Array<() => void> = [];
    const outerLocationUpdates = pendingLocationUpdates;
    pendingLocationUpdates = moves && !isLocated ? locationUpdates : null;
    try {
      // Publish every root. A commit undone by a failed DOM write aborts the
      // navigation: roots not yet published are rolled back and the location
      // stays. Failures after a commit applied (a throwing ref) are reported, and
      // the navigation completes because the page did change.
      const committedFailures: unknown[] = [];
      for (const root of roots) {
        const result = root.prepared.publish();
        if (result.aborted) {
          rollback();
          const failure = result.errors[0];
          logger.error('[Askr] navigation failed:', failure);
          throw failure;
        }
        committedFailures.push(...result.errors);
        setRootRendersRouteError(
          root.target.app.instance,
          isRenderResult(root.target.resolved) &&
            isRouteErrorResult(root.target.resolved)
        );
        syncAppRegistrationLocation(root.target.app, pathname, href);
        const app = root.target.app;
        renderedRevisions.set(app, getRenderedRevision(app) + 1);
      }
      for (const failure of committedFailures)
        reportUncaughtErrorLater(failure);
      const retired: unknown[] = [];
      for (const root of roots) retired.push(...root.prepared.retire());
      if (retired.length) {
        reportUncaughtErrorLater(
          retired.length === 1
            ? retired[0]
            : new AggregateError(retired, 'Route cleanup failed')
        );
      }

      // The pages changed, so work that fails here is reported like a failing
      // ref and the navigation still completes.
      try {
        flushSync();
      } catch (error) {
        reportUncaughtErrorLater(error);
      }
    } finally {
      pendingLocationUpdates = outerLocationUpdates;
    }
    if (isStaleRouteRequest(requestId)) return;
    try {
      updateHistory();
      setCurrentRouteLocation(pathname, href);
      syncRegisteredRouteSnapshot();
      reconcileNavigationMetadata(targets);
      // An error component rendering in place of a missing chunk is not a
      // consistent deployment; only a destination whose chunks all loaded
      // settles the stale-deployment marker.
      if (
        !targets.some(
          (target) =>
            target.resolved &&
            isRenderResult(target.resolved) &&
            isRouteErrorResult(target.resolved)
        )
      ) {
        settleNavigationChunks();
      }
      updateScroll();
      for (const update of locationUpdates) update();
    } catch (error) {
      logger.error('[Askr] navigation failed:', error);
      throw error;
    }
  } finally {
    for (const root of roots) root.prepared.complete();
  }
}
