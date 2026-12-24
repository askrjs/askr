import { isDevelopmentEnvironment } from '../common/env';
import { logger } from '../common/logger';
import {
  applyHistoryScroll,
  applyNavigationScroll,
  hasSavedScrollPosition,
  offsetBeforeAnchorJump,
  saveScrollPosition,
} from './navigation-scroll';
import { publishLocation } from './route-query';
import { currentRouteLocationState } from './activity';
import {
  runNavigationCommit,
  shouldUseViewTransition,
} from './view-transition';
import {
  allowNavigationLeave,
  hasNavigationBlockers,
} from './navigation-block';
import { reportBlockedNavigation } from './navigation-state';
import { applyNavigationFocus } from './navigation-focus';
import {
  getCurrentHref,
  getCurrentPathname,
  getWindowHref,
  isCurrentOrigin,
  parseNavigationTarget,
  parseTargetUrl,
  toDocumentUrl,
} from './navigation-registry';
import { loadDocument, reloadDocument } from './document-navigation';
import {
  commitHistoryIndex,
  isTraversalUnrendered,
  nextHistoryIndex,
  returnToRenderedHistoryEntry,
} from './history-index';
import {
  getCurrentRouteRequestId,
  isStaleRouteRequest,
} from './navigation-request';
import {
  commitNavigationRoots,
  getRenderedRevision,
} from './navigation-commit';
import { createNavigationTarget } from './navigation-resolution';
import { requestsReplace } from './policy';
import {
  getRouteRevalidation,
  isRouteRevalidationCurrent,
  refreshRouteRenderResult,
} from './resolution';
import { hasCurrentNavigationOwners, isRenderResult } from './navigation-types';
import type {
  NavigateOptions,
  NavigationRedirectState,
  AppNavigationTarget,
} from './navigation-types';

export type {
  NavigateOptions,
  NavigationRedirectState,
  AppNavigationTarget,
} from './navigation-types';
export {
  beginRouteRequest,
  isStaleRouteRequest,
  cancelRouteRequests,
} from './navigation-request';
export { resolveNavigationTargetsForApps } from './navigation-resolution';

/**
 * A committed route that rendered cached loader data refreshes in place once
 * the background request settles. Another render of the app's route, or a
 * replaced app owner, makes the refresh obsolete; the cache is already up to
 * date for the next visit. A query or fragment change keeps the page, so the
 * refresh applies to it, and so does a navigation that is still resolving.
 */
function scheduleRevalidationRefresh(
  href: string,
  targets: readonly AppNavigationTarget[]
): void {
  for (const target of targets) {
    const resolved = target.resolved;
    if (!isRenderResult(resolved)) continue;
    const revalidation = getRouteRevalidation(resolved);
    if (!revalidation) continue;
    // Only a root that actually committed this location refreshes.
    if (getCurrentHref() !== href) continue;
    // The committed root's runtime owns the refresh; a replaced one does not.
    const committed = target.app.instance.appRuntime;
    const revision = getRenderedRevision(target.app);
    const isObsolete = () =>
      target.app.instance.appRuntime !== committed ||
      getRenderedRevision(target.app) !== revision ||
      !isRouteRevalidationCurrent(resolved);
    void revalidation.then(
      async (values) => {
        if (isObsolete()) return;
        const refreshed = refreshRouteRenderResult(resolved, values);
        if (!refreshed) return;
        const next = await createNavigationTarget(
          target.app,
          refreshed,
          committed
        );
        if (isObsolete()) return;
        try {
          commitNavigationRoots(
            getCurrentRouteRequestId(),
            getCurrentPathname(),
            getCurrentHref(),
            [next],
            currentRouteLocationState(),
            () => undefined,
            () => undefined,
            undefined,
            () => isRouteRevalidationCurrent(resolved)
          );
        } catch (error) {
          logger.error('[Askr] route data refresh failed:', error);
        }
      },
      () => undefined
    );
  }
}

const MAX_NAVIGATION_REDIRECTS = 20;

export function getNavigationHistoryMode(
  options: NavigateOptions
): 'push' | 'replace' {
  if (options.history) {
    return options.history;
  }

  return options.replace ? 'replace' : 'push';
}

/**
 * How a navigation writes history once it has resolved. One that an arriving
 * page started replaces that page's entry, if the page got one meanwhile:
 * otherwise Back would reopen the page, which would forward again.
 */
export function getEntryHistoryMode(
  options: NavigateOptions,
  redirectState: NavigationRedirectState
): 'push' | 'replace' {
  if (redirectState.repeats) return redirectState.repeats();
  return redirectState.startedBy?.written
    ? 'replace'
    : getNavigationHistoryMode(options);
}

/**
 * A navigation ended without rendering. If it replaced a back or forward
 * navigation that had not rendered, the URL still names that entry: go back to
 * the rendered one.
 */
export function leaveUnrenderedEntry(): void {
  if (isTraversalUnrendered() && !returnToRenderedHistoryEntry()) {
    reloadDocument();
  }
}

export function applyNavigationTargets(
  requestId: number,
  path: string,
  options: NavigateOptions,
  redirectState: NavigationRedirectState,
  pathname: string,
  href: string,
  targets: AppNavigationTarget[],
  navigateWithRedirectState: (
    path: string,
    options: NavigateOptions,
    redirectState: NavigationRedirectState
  ) => void
): void {
  if (isStaleRouteRequest(requestId)) {
    return;
  }
  if (!hasCurrentNavigationOwners(targets)) return;
  const previousPathname = getCurrentPathname();
  const previousHref = getCurrentHref();

  for (const target of targets) {
    const resolved = target.resolved;
    if (!resolved || resolved.kind !== 'redirect') {
      continue;
    }

    const redirectTarget = parseNavigationTarget(resolved.to);
    const redirectHref = isCurrentOrigin(redirectTarget)
      ? `${redirectTarget.pathname}${redirectTarget.search}${redirectTarget.hash}`
      : redirectTarget.href;
    if (redirectHref === href) {
      if (isDevelopmentEnvironment()) {
        logger.warn(
          `Navigation guard redirected to the same path: ${redirectHref}`
        );
      }
      leaveUnrenderedEntry();
      return;
    }

    if (redirectState.visited.has(redirectHref)) {
      throw new Error(
        `[Askr] Navigation redirect cycle detected at ${redirectHref}.`
      );
    }
    if (redirectState.redirects >= MAX_NAVIGATION_REDIRECTS) {
      throw new Error(
        `[Askr] Navigation redirect limit exceeded (${MAX_NAVIGATION_REDIRECTS}).`
      );
    }

    // Leaving for the redirect target is leaving the page like any other;
    // a blocker that began objecting while the route resolved refuses it.
    if (
      !redirectState.skipBlockers &&
      hasNavigationBlockers() &&
      !allowNavigationLeave(redirectState.confirmed)
    ) {
      reportBlockedNavigation(redirectHref);
      leaveUnrenderedEntry();
      return;
    }

    redirectState.visited.add(redirectHref);
    redirectState.redirects++;
    // The redirecting URL never got a history entry, so the destination takes
    // the one this navigation was going to write: a push still pushes, and
    // Back returns to the page the user was on. `replace: true` asks otherwise.
    navigateWithRedirectState(
      redirectHref,
      {
        ...options,
        history: requestsReplace(resolved)
          ? 'replace'
          : getEntryHistoryMode(options, redirectState),
      },
      redirectState
    );
    return;
  }

  const matchedTargets = targets.filter((target) => target.resolved !== null);
  if (matchedTargets.length === 0) {
    // No registered app can render it (unmatched, or outside every basePath),
    // so the browser must load it rather than the click doing nothing. The
    // current URL is already loaded: reloading it could loop forever when
    // unrouted code navigates on mount.
    if (isDevelopmentEnvironment()) {
      logger.warn(`No route found for path: ${path}`);
    }
    if (href !== getWindowHref()) {
      loadDocument(
        toDocumentUrl(href),
        getEntryHistoryMode(options, redirectState)
      );
    }
    return;
  }

  if (isStaleRouteRequest(requestId)) {
    return;
  }

  const hasState = Object.prototype.hasOwnProperty.call(options, 'state');
  const locationState = {
    hasState,
    state: hasState ? options.state : undefined,
  };
  if (hasState) assertCloneableHistoryState(locationState.state);
  // Read the departing page's offset before its content is replaced: the
  // browser clamps the scroll position as soon as the document shrinks.
  saveScrollPosition(previousHref);
  runNavigationCommit(
    shouldUseViewTransition(options.viewTransition, previousHref, href),
    requestId,
    () => {
      commitNavigationRoots(
        requestId,
        pathname,
        href,
        matchedTargets,
        locationState,
        () => {
          // A redirect back to the current page must not stack a duplicate,
          // nor must opening the address that is showing by now.
          const repeats =
            (redirectState.redirects > 0 && href === previousHref) ||
            (options.history === undefined && href === getWindowHref());
          const historyMode = repeats
            ? 'replace'
            : getEntryHistoryMode(options, redirectState);
          const historyIndex = nextHistoryIndex(historyMode);
          window.history[
            historyMode === 'replace' ? 'replaceState' : 'pushState'
          ](
            {
              path: href,
              askrHasState: locationState.hasState,
              askrState: locationState.state,
              askrIndex: historyIndex,
            },
            '',
            toDocumentUrl(href)
          );
          commitHistoryIndex(historyIndex);
        },
        () => {
          const destination = parseTargetUrl(href);
          if (pathname !== previousPathname || destination.hash)
            applyNavigationScroll(options.scroll);
          // A fragment names its own target and a same-page query change keeps
          // the visitor where they are.
          if (pathname !== previousPathname && !destination.hash) {
            applyNavigationFocus({
              pathname: destination.pathname,
              search: destination.search,
              hash: destination.hash,
            });
          }
        }
      );
      scheduleRevalidationRefresh(href, matchedTargets);
    },
    leaveUnrenderedEntry
  );
}

/**
 * A history entry for the rendered page that differs only by fragment: the
 * page stays, the location and scroll move. Mirrors `navigate()`'s fragment
 * path for back/forward traversal.
 */
export function applyPopStateFragmentChange(
  previousHref: string,
  historyIndex: number | undefined,
  pathname: string,
  href: string,
  state: unknown
): void {
  // An entry without state is new: an anchor link, not back or forward.
  saveScrollPosition(
    previousHref,
    state === null ? offsetBeforeAnchorJump() : undefined
  );
  commitHistoryIndex(historyIndex);
  publishLocation(pathname, href);
  // An entry traversed before (back, forward) restores its offset; a fresh
  // one (a native anchor click) scrolls to its fragment, as navigate() does.
  if (hasSavedScrollPosition(href, state)) applyHistoryScroll(href, state);
  else applyNavigationScroll();
}

export function applyPopStateNavigationTargets(
  requestId: number,
  previousHref: string,
  historyIndex: number | undefined,
  pathname: string,
  href: string,
  state: unknown,
  targets: AppNavigationTarget[],
  navigate: (path: string, options: NavigateOptions) => void
): void {
  if (isStaleRouteRequest(requestId)) {
    return;
  }
  if (!hasCurrentNavigationOwners(targets)) {
    if (!returnToRenderedHistoryEntry()) reloadDocument();
    return;
  }

  const matchedTargets = targets.filter((target) => target.resolved !== null);
  if (matchedTargets.length === 0) {
    // The browser already moved to this entry; only a document load can
    // render it, so the old page does not stay mounted under the new URL.
    if (isDevelopmentEnvironment()) {
      logger.warn(`No route found for path: ${pathname}`);
    }
    reloadDocument();
    return;
  }

  for (const target of matchedTargets) {
    const resolved = target.resolved!;
    if (resolved.kind !== 'redirect') {
      continue;
    }

    // The browser is already on the entry the destination belongs to.
    navigate(resolved.to, { history: 'replace' });
    return;
  }

  saveScrollPosition(previousHref);
  const historyState = state as {
    askrHasState?: unknown;
    askrState?: unknown;
  } | null;
  const hasState = historyState?.askrHasState === true;
  runNavigationCommit(
    shouldUseViewTransition(undefined, previousHref, href),
    requestId,
    () => {
      commitNavigationRoots(
        requestId,
        pathname,
        href,
        matchedTargets,
        { hasState, state: hasState ? historyState?.askrState : undefined },
        () => commitHistoryIndex(historyIndex),
        () => applyHistoryScroll(href, state),
        () => {
          // A newer navigation owns history now.
          if (isStaleRouteRequest(requestId)) return;
          // Traverse back to the entry whose page is still rendered, which may
          // be several entries away when this traversal superseded a pending
          // one, rather than rewriting the entry the user landed on. If either
          // position is unknown, the landed URL is the only truth left: load it.
          if (!returnToRenderedHistoryEntry()) reloadDocument();
        }
      );
      scheduleRevalidationRefresh(href, matchedTargets);
    }
  );
}

/**
 * `history.pushState` rejects state that cannot be structured-cloned, and it
 * runs after the destination has rendered. Checking first keeps the page and
 * the URL in agreement: an uncloneable value fails before anything changes.
 */
export function assertCloneableHistoryState(state: unknown): void {
  if (typeof structuredClone !== 'function') return;
  try {
    structuredClone(state);
  } catch (error) {
    const failure = new TypeError(
      '[Askr] Navigation state must be structured-cloneable; it is stored in history.state.'
    );
    (failure as { cause?: unknown }).cause = error;
    throw failure;
  }
}
