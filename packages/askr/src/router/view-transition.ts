/**
 * View transitions: when enabled and the browser provides
 * `document.startViewTransition`, a navigation commit runs inside the
 * transition's update callback so the browser can animate old to new.
 */
import { logger } from '../common/logger';
import { beginWebMcpReadiness } from '../webmcp/readiness';
import {
  getRouteRequestSignal,
  isStaleRouteRequest,
} from './navigation-request';

/** The `viewTransitions` option of `createSPA()` and `hydrateSPA()`. */
export type ViewTransitionsOption =
  | boolean
  | ((from: string, to: string) => boolean);

type ViewTransitionLike = {
  ready?: Promise<unknown>;
  finished?: Promise<unknown>;
  updateCallbackDone?: Promise<unknown>;
};

let viewTransitionsOption: ViewTransitionsOption = false;

export function configureViewTransitions(option?: ViewTransitionsOption): void {
  viewTransitionsOption = option ?? false;
}

/** @internal Part of the router-wide reset. */
export function resetViewTransitions(): void {
  viewTransitionsOption = false;
}

/**
 * Whether a navigation from `from` to `to` animates: an explicit request wins,
 * otherwise the app option decides. A throwing option function means no.
 */
export function shouldUseViewTransition(
  requested: boolean | undefined,
  from: string,
  to: string
): boolean {
  if (requested !== undefined) return requested;
  if (typeof viewTransitionsOption === 'function') {
    try {
      return viewTransitionsOption(from, to) === true;
    } catch (error) {
      logger.error('[Askr] viewTransitions option failed:', error);
      return false;
    }
  }
  return viewTransitionsOption === true;
}

/**
 * Run a navigation commit, inside a view transition when `animate` is set and
 * the browser supports it, otherwise directly. Inside a transition the browser
 * decides when the callback runs, so a newer navigation can have superseded
 * `requestId` by then; the commit is skipped in that case.
 */
export function runNavigationCommit(
  animate: boolean,
  requestId: number,
  commit: () => void,
  onFailure?: () => void
): void {
  const start =
    animate && typeof document !== 'undefined'
      ? (document as unknown as { startViewTransition?: unknown })
          .startViewTransition
      : undefined;
  if (typeof start !== 'function') {
    commit();
    return;
  }
  const signal = getRouteRequestSignal(requestId);
  const webMcpReady = signal && beginWebMcpReadiness(document, signal);
  let commitStarted = false;
  const update = () => {
    if (commitStarted) return;
    commitStarted = true;
    if (isStaleRouteRequest(requestId)) return;
    try {
      commit();
    } catch (error) {
      // The browser owns this callback: a failure here cannot reach the
      // caller the way a direct commit's does, so it is reported here.
      logger.error('[Askr] navigation failed:', error);
      if (!isStaleRouteRequest(requestId)) onFailure?.();
    } finally {
      webMcpReady?.();
    }
  };
  let transition: ViewTransitionLike | undefined;
  try {
    transition = start.call(document, update) as ViewTransitionLike | undefined;
  } catch (error) {
    logger.error('[Askr] view transition failed:', error);
    try {
      if (!commitStarted) {
        commitStarted = true;
        if (!isStaleRouteRequest(requestId)) commit();
      }
    } finally {
      webMcpReady?.();
    }
    return;
  }
  // A rejected promise only reports the transition itself as skipped.
  for (const promise of [
    transition?.ready,
    transition?.finished,
    transition?.updateCallbackDone,
  ]) {
    promise?.catch(() => undefined);
  }
  if (webMcpReady)
    void transition?.updateCallbackDone?.then(webMcpReady, webMcpReady);
}
