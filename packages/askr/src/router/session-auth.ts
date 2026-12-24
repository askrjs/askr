import type { AuthContext } from '@askrjs/auth';
import { anyAbortSignal } from '../common/abort-signal';
import type { RouteAuthOptions, RouteAuthResolver } from '../common/router';
import { Signal } from '../core/reactive/graph';
import { resolveNavigationUrl } from '../common/url';
import { reportUncaughtErrorLater } from '../common/report-error';
import { navigateToPublicHref } from './navigate';
import { addRouteBasePath, removeRouteBasePath } from './base-path';
import { getActiveRouteBasePath } from './store';
import { localTarget } from './local-target';
import { pendingNavigationHistory } from './navigation-state';
import {
  getCurrentRouteRequestId,
  isStaleRouteRequest,
} from './navigation-request';
import { loadDocument } from './document-navigation';
import { revokeHydratedCsrfToken } from '../common/csrf-token';
import {
  registerSessionAuthState,
  type SessionRecovery,
} from './session-auth-state';

/** Client binding for the same-origin askr-server provider-session routes. */
export interface SessionAuthOptions {
  /** App-owned login page, default `/login`. */
  readonly loginPath?: string;
  /** Native transport for session resolution and logout. */
  readonly fetch?: typeof globalThis.fetch;
}

export interface SessionLoginOptions {
  readonly returnTo: string;
  readonly resource?: string;
  readonly scopes?: readonly string[];
}

/** Pass this exact object as the registry or boot `auth` configuration. */
export interface SessionAuth extends RouteAuthOptions {
  readonly resolve: RouteAuthResolver;
  readonly dehydrate: NonNullable<RouteAuthOptions['dehydrate']>;
  loginHref(provider: string, options: SessionLoginOptions): string;
  /** Local logout; provider logout/revocation remains an explicit server action. */
  logout(): Promise<void>;
  /** Handle a decoded 401 problem or an @askrjs/fetch result/error. */
  handleAuthFailure(failure: unknown): boolean;
}

type Snapshot = Omit<AuthContext, 'session'>;
type Problem = {
  code: 'interaction-required';
  reason: 'login' | 'consent';
  provider: string;
  resource?: string;
  scopes: string[];
};

const anonymous: AuthContext = Object.freeze({
  authenticated: false,
  principal: null,
  session: null,
  tenant: null,
  scopes: Object.freeze([]) as unknown as string[],
});
const CHANNEL = 'askr:provider-session:1';
const STORAGE = '__askr_provider_session_1';
/** Recoveries allowed in the window while nobody acts on the page. */
const RECOVERY_LIMIT = 9;
const RECOVERY_WINDOW_MS = 30_000;
/** What shows that a person, not a loop, is asking again. */
const VISITOR_EVENTS = ['click', 'keydown', 'popstate'] as const;
const STOPPED = '[Askr] Session recovery stopped:';

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function scopes(value: readonly string[]): string[] {
  return [...new Set(value)].sort();
}

/** Construct the same minimal allowlist as the server; never spread claims. */
function project(context: AuthContext): Snapshot {
  if (!context.authenticated) {
    return { authenticated: false, principal: null, tenant: null, scopes: [] };
  }
  if (typeof context.principal?.id !== 'string' || !context.principal.id) {
    throw new TypeError('[Askr] Malformed provider-session identity.');
  }
  const subject = context.principal.subject;
  return {
    authenticated: true,
    principal: {
      id: context.principal.id,
      ...(typeof subject === 'string' ? { subject } : {}),
    },
    tenant: typeof context.tenant === 'string' ? context.tenant : null,
    scopes: scopes(context.scopes ?? []),
  };
}

function parseSnapshot(value: unknown): AuthContext {
  if (
    !object(value) ||
    Object.keys(value).sort().join(',') !==
      'authenticated,principal,scopes,tenant' ||
    typeof value.authenticated !== 'boolean' ||
    !(value.tenant === null || typeof value.tenant === 'string') ||
    !strings(value.scopes) ||
    (value.authenticated
      ? !object(value.principal) ||
        typeof value.principal.id !== 'string' ||
        !value.principal.id ||
        Object.keys(value.principal).some(
          (key) => key !== 'id' && key !== 'subject'
        ) ||
        ('subject' in value.principal &&
          typeof value.principal.subject !== 'string')
      : value.principal !== null ||
        value.tenant !== null ||
        value.scopes.length !== 0)
  ) {
    throw new TypeError('[Askr] Malformed provider-session snapshot.');
  }
  const snapshot = project(value as unknown as AuthContext);
  if (snapshot.principal) Object.freeze(snapshot.principal);
  Object.freeze(snapshot.scopes);
  return Object.freeze({ ...snapshot, session: null });
}

function browserHref(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

function localPath(value: string): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//')
  ) {
    throw new TypeError(
      '[Askr] Session auth requires a same-origin absolute path.'
    );
  }
  const url = resolveNavigationUrl(value);
  if (url.origin !== 'http://askr.invalid') {
    throw new TypeError(
      '[Askr] Session auth requires a same-origin absolute path.'
    );
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

function providerId(value: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new TypeError('[Askr] Invalid provider id.');
  }
  return value;
}

function abortError(): DOMException {
  return new DOMException('The session operation was cancelled.', 'AbortError');
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const cancel = () => {
      signal.removeEventListener('abort', cancel);
      reject(abortError());
    };
    signal.addEventListener('abort', cancel, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', cancel);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', cancel);
        reject(error);
      }
    );
  });
}

function readProblem(failure: unknown): Problem | undefined {
  if (!object(failure)) return undefined;
  // Only a typed HTTP 401 result is accepted through the result/error adapter.
  const result = object(failure.result) ? failure.result : failure;
  const value =
    result.status === 401 && result.ok === false && result.kind === 'http'
      ? result.error
      : failure;
  if (
    !object(value) ||
    value.code !== 'interaction-required' ||
    (value.reason !== 'login' && value.reason !== 'consent') ||
    typeof value.provider !== 'string' ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(value.provider) ||
    !(
      value.resource === undefined ||
      (typeof value.resource === 'string' &&
        value.resource.length > 0 &&
        value.resource.length <= 2048)
    ) ||
    !strings(value.scopes) ||
    value.scopes.length > 128 ||
    value.scopes.some(
      (scope) => !scope || scope.length > 256 || /[\s"\\]/.test(scope)
    )
  )
    return undefined;
  return {
    code: 'interaction-required',
    reason: value.reason,
    provider: value.provider,
    ...(value.resource === undefined ? {} : { resource: value.resource }),
    scopes: scopes(value.scopes),
  };
}

/** Bind server provider sessions to router auth in SSR and the browser. */
export function createSessionAuth(
  options: SessionAuthOptions = {}
): SessionAuth {
  if (
    typeof options !== 'object' ||
    options === null ||
    Array.isArray(options) ||
    (options.fetch !== undefined && typeof options.fetch !== 'function')
  ) {
    throw new TypeError('[Askr] Invalid session auth configuration.');
  }
  const loginPath = localPath(options.loginPath ?? '/login');
  const identity = new Signal<AuthContext | undefined>(undefined);
  const roots = new Map<object, () => void>();
  const mountedRoots = new Set<object>();
  let generation = 0;
  let cached: AuthContext | undefined;
  /** The last identity the server confirmed (serialized), for token revocation. */
  let confirmedIdentity: string | undefined;
  let pending:
    | { controller: AbortController; promise: Promise<AuthContext> }
    | undefined;
  let stopEvents: (() => void) | undefined;
  let channel: BroadcastChannel | undefined;
  let eventGeneration = 0;
  /** Shared by reports of one failure until its navigation is issued. */
  let recoveryTarget: SessionRecovery | undefined;
  /** The latest recovery, kept until the identity changes (boot guard). */
  let lastRecovery: SessionRecovery | undefined;
  /**
   * Per route registry: the pages sent to the login page since a route last
   * resolved, and whether the login page has redirected since (loop guard).
   */
  let circles = new WeakMap<object, { pages: Set<string>; ledAway: boolean }>();
  /** When the recent recoveries happened, for loops of any shape. */
  let recoveries: number[] = [];
  /** The last counted page, until a route resolves. */
  let countedPage: string | undefined;
  /** Whether `handleAuthFailure()` has reported the current stop. */
  let stopReported = false;
  const resetRecoveries = () => {
    recoveries = [];
    stopReported = false;
  };
  let transitions = 0;
  let announced = false;

  const transport: typeof globalThis.fetch = (...args) =>
    (options.fetch ?? globalThis.fetch)(...args);
  const loginHref = (
    provider: string,
    request: SessionLoginOptions
  ): string => {
    const query = new URLSearchParams({
      returnTo: localPath(request.returnTo),
    });
    if (request.resource !== undefined) query.set('resource', request.resource);
    for (const scope of scopes(request.scopes ?? []))
      query.append('scope', scope);
    return `/auth/login/${providerId(provider)}?${query}`;
  };
  const publish = (kind: 'changed' | 'logout') => {
    const message = {
      protocol: 1,
      kind,
      nonce: globalThis.crypto.randomUUID(),
    };
    channel?.postMessage(message);
    if (!channel) {
      try {
        window.localStorage.setItem(STORAGE, JSON.stringify(message));
      } catch {
        /* Focus fallback. */
      }
    }
  };
  const retire = () => {
    const errors: unknown[] = [];
    transitions++;
    try {
      // eslint-disable-next-line unicorn/no-useless-spread -- Snapshot callbacks before they can mutate roots.
      for (const callback of [...roots.values()]) {
        try {
          callback();
        } catch (error) {
          errors.push(error);
        }
      }
    } finally {
      transitions--;
    }
    for (const error of errors) reportUncaughtErrorLater(error);
  };
  const invalidate = (value: AuthContext | undefined) => {
    // `undefined` only asks for a fresh look at the server; a value is the
    // new identity (logout, a failed session). The token belongs to the
    // identity the server last confirmed, so it ends when that changes, not
    // when a 401 repeats the anonymous identity already confirmed.
    if (value !== undefined) {
      const next = JSON.stringify(project(value));
      if (confirmedIdentity !== next) revokeHydratedCsrfToken();
      confirmedIdentity = next;
    }
    generation++;
    const previous = pending;
    pending = undefined;
    cached = undefined;
    previous?.controller.abort();
    retire();
    cached = value;
    identity.write(value ?? anonymous);
  };
  const commit = (value: AuthContext) => {
    // The cache holds a placeholder identity after a revalidation hint, so
    // the token's session is judged against the last identity the server
    // confirmed.
    const next = JSON.stringify(project(value));
    if (confirmedIdentity !== undefined && confirmedIdentity !== next) {
      revokeHydratedCsrfToken();
      resetRecoveries();
    }
    confirmedIdentity = next;
    const previous = identity.peek();
    if (
      previous !== undefined &&
      JSON.stringify(project(previous)) !== JSON.stringify(project(value))
    ) {
      circles = new WeakMap();
      retire();
      if (mountedRoots.size)
        queueMicrotask(() =>
          navigateToPublicHref(
            browserHref(),
            { replace: true },
            { skipBlockers: true }
          )
        );
    }
    cached = value;
    recoveryTarget = undefined;
    lastRecovery = undefined;
    identity.write(value);
  };
  /** Forget everything an earlier recovery chose: the identity is changing. */
  const forgetRecovery = () => {
    recoveryTarget = undefined;
    lastRecovery = undefined;
    circles = new WeakMap();
  };
  // A script can dispatch these events too, so only the browser's own count.
  const visitorActed = (event: Event) => {
    if (event.isTrusted) resetRecoveries();
  };
  /**
   * Count one recovery, or say why it must not happen. Reports of one page
   * before any route resolves are one failure arriving late.
   */
  const countRecovery = (returnTo: string): Error | undefined => {
    if (returnTo === countedPage) return undefined;
    // Monotonic: setting the system clock must not hold the window open.
    const now = performance.now();
    recoveries = recoveries.filter((at) => now - at < RECOVERY_WINDOW_MS);
    if (recoveries.length >= RECOVERY_LIMIT)
      return new Error(
        `${STOPPED} ${returnTo} still needs sign-in after ${RECOVERY_LIMIT} recoveries in ${RECOVERY_WINDOW_MS / 1000} seconds.`
      );
    recoveries.push(now);
    countedPage = returnTo;
    stopReported = false;
    return undefined;
  };
  /** A page without the base path, always a path on this origin. */
  const logicalTarget = (href: string, basePath: string): string =>
    localTarget(removeRouteBasePath(href, basePath) ?? href);
  /** The logical pathname of a page, without a trailing slash. */
  const pagePath = (href: string, basePath: string): string =>
    resolveNavigationUrl(logicalTarget(href, basePath)).pathname.replace(
      /(.)\/$/,
      '$1'
    );
  const isLoginPage = (
    href: string,
    basePath = getActiveRouteBasePath()
  ): boolean => pagePath(href, basePath) === pagePath(loginPath, basePath);
  /**
   * Fetch the server session without touching the cached identity first.
   * `commit` retires private state and re-resolves the page only when the
   * identity differs; a failed or superseded fetch changes nothing.
   */
  let revalidating: Promise<void> | undefined;
  const revalidate = (): Promise<void> => {
    if (revalidating) return revalidating;
    if (pending)
      return pending.promise.then(
        () => undefined,
        () => undefined
      );
    const ownGeneration = generation;
    revalidating = (async () => {
      try {
        const response = await transport(
          new Request(new URL('/auth/session', window.location.href), {
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
          })
        );
        if (!response.ok) return;
        const value = parseSnapshot(await response.json());
        if (generation !== ownGeneration || pending || transitions) return;
        commit(value);
      } catch {
        // The current identity stands until a later hint or request.
      } finally {
        revalidating = undefined;
      }
    })();
    return revalidating;
  };
  const session = (signal: AbortSignal): AuthContext | Promise<AuthContext> => {
    if (signal.aborted || transitions) throw abortError();
    if (cached) return cached;
    const entry = pending ?? {
      controller: new AbortController(),
      promise: undefined as unknown as Promise<AuthContext>,
    };
    if (!pending) {
      const ownGeneration = generation;
      const { controller } = entry;
      let resolveEntry!: (value: AuthContext) => void;
      let rejectEntry!: (reason: unknown) => void;
      entry.promise = new Promise<AuthContext>((resolve, reject) => {
        resolveEntry = resolve;
        rejectEntry = reject;
      });
      pending = entry;
      void (async () => {
        try {
          const response = await transport(
            new Request(new URL('/auth/session', window.location.href), {
              credentials: 'same-origin',
              cache: 'no-store',
              redirect: 'error',
              signal: controller.signal,
            })
          );
          if (!response.ok)
            throw new Error('[Askr] Provider session request failed.');
          const value = parseSnapshot(await response.json());
          if (
            generation !== ownGeneration ||
            pending !== entry ||
            controller.signal.aborted
          )
            throw abortError();
          commit(value);
          resolveEntry(value);
        } catch (error) {
          rejectEntry(error);
        } finally {
          if (pending === entry) pending = undefined;
        }
      })();
    }
    // A synchronous transport failure can already have cleared pending.
    return waitFor(
      entry.promise,
      anyAbortSignal([signal, entry.controller.signal])
    );
  };
  /** Where one failed page signs in, and where it comes back to. */
  const recoveryTo = (
    problem: Problem,
    returnTo: string,
    basePath: string,
    onLoginPage: boolean
  ): SessionRecovery => {
    if (problem.reason === 'consent') {
      return {
        href: loginHref(problem.provider, {
          returnTo,
          resource: problem.resource,
          scopes: problem.scopes,
        }),
        document: true,
      };
    }
    // Both are logical here, as navigation adds the base path: `loginPath`
    // may already include it, and `next` goes from the login page to
    // `navigate()`.
    const target = new URL(
      logicalTarget(loginPath, basePath),
      'http://askr.invalid'
    );
    const next = logicalTarget(returnTo, basePath);
    target.searchParams.set('next', next);
    return {
      href: onLoginPage
        ? next
        : `${target.pathname}${target.search}${target.hash}`,
      document: false,
    };
  };
  const loginNeedsSignIn = (returnTo: string): string =>
    `the login page ${returnTo} needs sign-in itself`;
  const recover = (
    failure: unknown,
    returnTo: string,
    basePath = getActiveRouteBasePath()
  ): SessionRecovery | undefined => {
    const problem = readProblem(failure);
    if (!problem) return undefined;
    // Reports of one failure share its recovery until the navigation to the
    // login target is issued; a failure after that computes a fresh target,
    // so a later 401 from another page returns there after login.
    if (recoveryTarget) return recoveryTarget;
    const stopped = countRecovery(returnTo);
    if (stopped) throw Object.assign(stopped, { cause: failure });
    // The login page reports for itself: open it again as it is, without
    // nesting it in `next`.
    const onLoginPage =
      problem.reason === 'login' && isLoginPage(returnTo, basePath);
    // Read before invalidation retires a navigation that reported this itself.
    const history = onLoginPage
      ? 'replace'
      : pendingNavigationHistory(returnTo);
    invalidate(anonymous);
    recoveryTarget = recoveryTo(problem, returnTo, basePath, onLoginPage);
    const target = recoveryTarget;
    lastRecovery = target;
    if (mountedRoots.size) {
      const ownGeneration = generation;
      const ownRouteRequest = getCurrentRouteRequestId();
      queueMicrotask(() => {
        if (recoveryTarget === target) recoveryTarget = undefined;
        if (
          ownGeneration !== generation ||
          isStaleRouteRequest(ownRouteRequest) ||
          !mountedRoots.size
        )
          return;
        if (target.document)
          loadDocument(
            new URL(target.href, window.location.href).href,
            history
          );
        else
          navigateToPublicHref(
            addRouteBasePath(target.href, getActiveRouteBasePath()),
            { history },
            { skipBlockers: true }
          );
      });
    } else {
      // The caller navigates in this tick; reports in the same tick share
      // the target, and a later failure computes a fresh one.
      queueMicrotask(() => {
        if (recoveryTarget === target) recoveryTarget = undefined;
      });
    }
    return target;
  };
  /**
   * Recovery for a route that failed to resolve. The login page cannot be
   * recovered by opening the login page, and a page that fails again after the
   * login page redirected is going in a circle: both end in an error.
   */
  const recoverRoute = (
    failure: unknown,
    returnTo: string,
    basePath = getActiveRouteBasePath(),
    owner: object = binding
  ): SessionRecovery | undefined => {
    // Failures reported together share one recovery.
    if (!recoveryTarget && readProblem(failure)?.reason === 'login') {
      const page = pagePath(returnTo, basePath);
      const circle = circles.get(owner) ?? {
        pages: new Set<string>(),
        ledAway: false,
      };
      const loop = isLoginPage(returnTo, basePath)
        ? loginNeedsSignIn(returnTo)
        : circle.ledAway && circle.pages.has(page)
          ? `${returnTo} still needs sign-in, and the login page ${loginPath} leads back to it`
          : undefined;
      if (loop)
        throw Object.assign(new Error(`${STOPPED} ${loop}.`), {
          cause: failure,
        });
      circle.pages.add(page);
      circles.set(owner, circle);
    }
    return recover(failure, returnTo, basePath);
  };
  /** A route of `owner` resolved: to a page, or to a redirect from `from`. */
  const settled = (owner: object, from?: string, basePath = '') => {
    countedPage = undefined;
    if (from === undefined) {
      circles.delete(owner);
      return;
    }
    const circle = circles.get(owner);
    if (circle && isLoginPage(from, basePath)) circle.ledAway = true;
  };
  const handleAuthFailure = (failure: unknown): boolean => {
    if (typeof window === 'undefined') return false;
    const href = browserHref();
    // An anonymous visitor on the login page is already where recovery leads;
    // retiring the page would only run the failing request again.
    if (
      cached?.authenticated === false &&
      readProblem(failure)?.reason === 'login' &&
      isLoginPage(href)
    )
      return true;
    let target: SessionRecovery | undefined;
    try {
      target = recover(failure, href);
    } catch (stopped) {
      // The caller asked for recovery, so it gets no exception: the page
      // stays, and the error says why.
      if (!stopReported) reportUncaughtErrorLater(stopped);
      stopReported = true;
      return true;
    }
    if (!target) return false;
    if (mountedRoots.size) return true;
    if (target.document)
      loadDocument(new URL(target.href, window.location.href).href, 'replace');
    else if (!roots.size)
      navigateToPublicHref(
        addRouteBasePath(target.href, getActiveRouteBasePath()),
        { replace: true },
        { skipBlockers: true }
      );
    return true;
  };
  const attachEvents = () => {
    const ownEvents = ++eventGeneration;
    const changed = (value: unknown) => {
      if (
        ownEvents !== eventGeneration ||
        !roots.size ||
        !object(value) ||
        value.protocol !== 1 ||
        (value.kind !== 'changed' && value.kind !== 'logout')
      )
        return;
      forgetRecovery();
      // A channel message is only an invalidation hint. It may be delayed
      // past a newer login, so always consult the current server authority.
      invalidate(undefined);
      if (mountedRoots.size)
        navigateToPublicHref(
          browserHref(),
          { replace: true },
          { skipBlockers: true }
        );
    };
    const storage = (event: StorageEvent) => {
      if (event.key !== STORAGE || !event.newValue) return;
      try {
        changed(JSON.parse(event.newValue));
      } catch {
        /* Unrelated malformed storage value. */
      }
    };
    // Regaining the page is only a chance that a hint was missed: the
    // server is consulted in the background and the app is retired only
    // when the identity actually changed. Pending navigation and component
    // state survive an unchanged identity.
    const refocus = () => {
      if (ownEvents !== eventGeneration || !roots.size) return;
      void revalidate();
    };
    const focus = () => {
      if (!channel) refocus();
    };
    const pageshow = (event: PageTransitionEvent) => {
      if (event.persisted) refocus();
    };
    let wasHidden = document.visibilityState === 'hidden';
    const visibility = () => {
      const visible = document.visibilityState === 'visible';
      if (visible && wasHidden) refocus();
      wasHidden = !visible;
    };
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(CHANNEL);
        channel.onmessage = (event) => changed(event.data);
      }
    } catch {
      channel = undefined;
    }
    window.addEventListener('storage', storage);
    window.addEventListener('focus', focus);
    window.addEventListener('pageshow', pageshow);
    document.addEventListener('visibilitychange', visibility);
    for (const type of VISITOR_EVENTS)
      window.addEventListener(type, visitorActed, true);
    stopEvents = () => {
      eventGeneration++;
      channel?.close();
      channel = undefined;
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', focus);
      window.removeEventListener('pageshow', pageshow);
      document.removeEventListener('visibilitychange', visibility);
      for (const type of VISITOR_EVENTS)
        window.removeEventListener(type, visitorActed, true);
    };
  };

  const binding: SessionAuth = {
    loginPath,
    resolve: (context) =>
      context.mode === 'spa' ? session(context.signal) : anonymous,
    dehydrate: project,
    loginHref,
    async logout() {
      if (typeof window === 'undefined')
        throw new Error('[Askr] Session logout requires a browser.');
      // Invalidate before the network await; older GET completions cannot win.
      forgetRecovery();
      resetRecoveries();
      invalidate(anonymous);
      const ownGeneration = generation;
      // The server session is still alive when the request fails: drop the
      // anonymous assumption and re-resolve so the signed-in app returns.
      const restore = () => {
        if (ownGeneration !== generation) return;
        invalidate(undefined);
        navigateToPublicHref(
          browserHref(),
          { replace: true },
          { skipBlockers: true }
        );
      };
      let response: Response;
      try {
        response = await transport(
          new Request(new URL('/auth/logout', window.location.href), {
            method: 'POST',
            credentials: 'same-origin',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
        );
      } catch (error) {
        restore();
        throw error;
      }
      if (!response.ok) {
        restore();
        throw new Error('[Askr] Provider logout request failed.');
      }
      if (ownGeneration !== generation) return;
      publish('logout');
      navigateToPublicHref(
        browserHref(),
        { replace: true },
        { skipBlockers: true }
      );
    },
    handleAuthFailure,
  };
  registerSessionAuthState(binding, {
    read: () => identity.read(),
    capture() {
      const expected = generation;
      return () => {
        if (expected !== generation || transitions) throw abortError();
      };
    },
    adopt(context) {
      const value = parseSnapshot({
        authenticated: context.authenticated,
        principal: context.principal,
        tenant: context.tenant,
        scopes: context.scopes,
      });
      if (generation !== 0 || cached !== undefined) {
        return (
          cached !== undefined &&
          JSON.stringify(project(cached)) === JSON.stringify(project(value))
        );
      }
      commit(value);
      return true;
    },
    hasMountedRoots: () => mountedRoots.size > 0,
    recovery: () => lastRecovery,
    settled,
    attach(root, callback, mounted = true) {
      roots.set(root, callback);
      if (mounted) mountedRoots.add(root);
      if (roots.size === 1) {
        attachEvents();
        // A new page binding announces presence once. Reattaching a cancelled
        // initial boot must not make two tabs invalidate one another forever.
        if (!announced) {
          announced = true;
          publish('changed');
        }
      }
      return (preserveIdentity = false) => {
        roots.delete(root);
        mountedRoots.delete(root);
        if (!roots.size) {
          stopEvents?.();
          stopEvents = undefined;
          if (!preserveIdentity && !transitions) invalidate(undefined);
        }
      };
    },
    recover: recoverRoute,
    redirect(failure, returnTo, basePath) {
      const problem = readProblem(failure);
      if (!problem) return undefined;
      if (problem.reason === 'login' && isLoginPage(returnTo, basePath))
        throw Object.assign(
          new Error(`${STOPPED} ${loginNeedsSignIn(returnTo)}.`),
          { cause: failure }
        );
      return recoveryTo(problem, returnTo, basePath, false);
    },
  });
  return Object.freeze(binding);
}
