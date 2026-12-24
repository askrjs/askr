import type {
  RouteMeta,
  RouteRenderResult,
  RouteRequestResult,
} from '../common/router';
import type { AppRegistration } from './navigation-registry';
import { isCurrentAppRegistration } from './navigation-registry';
import type { NavigationScrollBehavior } from './navigation-scroll';
import type { AppRenderRuntime } from '../common/app-render-runtime';

/** Options for {@link navigate}. */
export type NavigateOptions = {
  history?: 'push' | 'replace';
  replace?: boolean;
  scroll?: NavigationScrollBehavior;
  /** Entry-local browser history state. It is not serialized into the URL or sent to the server. */
  state?: unknown;
  /**
   * Throw a `TypeError` for any target on another origin, including an
   * explicit `http:`/`https:` URL, which `navigate()` otherwise hands to the
   * browser. Use it when the target came from untrusted input.
   */
  sameOrigin?: boolean;
  /**
   * Animate the page change with `document.startViewTransition()` when the
   * browser has it; otherwise the navigation commits directly. Overrides the
   * `viewTransitions` app option for this navigation.
   */
  viewTransition?: boolean;
};

/** The history entry of a page that is arriving. */
export type ArrivingEntry = {
  /** Its navigation has written it. */
  written: boolean;
};

export type NavigationRedirectState = {
  /**
   * The entry of the arriving page that started this navigation without
   * saying how to write history.
   */
  startedBy?: ArrivingEntry | null;
  /** How the pending navigation that this one repeats writes history. */
  repeats?: () => 'push' | 'replace';
  redirects: number;
  visited: Set<string>;
  /** Blockers were consulted by the caller (a traversal, a session retry). */
  skipBlockers?: boolean;
  /** Blocker messages the visitor already confirmed during this navigation. */
  confirmed?: Set<string>;
};

export type AppNavigationTarget = {
  app: AppRegistration;
  /** Exact app owner at resolution start; replacement invalidates pending targets. */
  runtime: AppRenderRuntime | undefined;
  resolved: RouteRequestResult;
  metadata?: Readonly<RouteMeta>;
};

/**
 * Whether `app` still has the owner it had with `runtime`. A refresh of the
 * page renews the runtime object and keeps the owner, so a navigation that is
 * resolving meanwhile stays valid.
 */
export function isNavigationOwner(
  app: AppRegistration,
  runtime: AppRenderRuntime | undefined
): boolean {
  const current = app.instance.appRuntime;
  return current === runtime || (!!current && current.owner === runtime?.owner);
}

export function hasCurrentNavigationOwners(
  targets: readonly AppNavigationTarget[]
): boolean {
  return targets.every(
    (target) =>
      target.resolved === null ||
      (isCurrentAppRegistration(target.app) &&
        isNavigationOwner(target.app, target.runtime))
  );
}

export function isRenderResult(
  result: RouteRequestResult
): result is RouteRenderResult {
  return result !== null && result.kind === 'render';
}
