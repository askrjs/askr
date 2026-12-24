/**
 * Application roots: one per mounted container element.
 *
 * An application root owns a core render root, its application runtime (route
 * data, data runtime), its default portal, and its cleanup callbacks. The
 * rendered tree is `RootView`, which provides the application runtime and
 * renders the current route handler followed by the automatic default portal
 * host. The root view keeps shared route shells in place across navigation.
 */

import { clarifyRenderOverflow } from '../common/render-depth';
import {
  createAppRenderRuntime,
  type AppRenderRuntime,
} from '../common/app-render-runtime';
import type { AppRootHandle } from '../common/app-root';
import type { ComponentFunction } from '../common/component';
import { ELEMENT_TYPE, type JSXElement } from '../common/jsx';
import { reportUncaughtErrorLater } from '../common/report-error';
import { currentComponent, provideAppRuntime } from '../core/api/hooks';
import {
  provideDefaultPortal,
  withoutPortalWritesUnder,
} from '../core/api/portal';
import {
  dormantHostFor,
  hydrateDormantHost,
  settleHeldContent,
} from '../core/dom/nodes';
import { Pass } from '../core/dom/pass';
import { createRoot, type Root } from '../core/dom/root';
import type { HydrationOptions } from '../core/dom/hydration';
import { ROOT, type Parent } from '../core/dom/tree';
import { flushSync, getHeldBatchCount } from '../core/reactive/scheduler';
import { validateCspNonce } from '../csp-nonce';
import {
  assertDataRuntimeActive,
  findDataRuntimeState,
} from '../data/data-runtime';
import type { DataRuntime } from '../data/types';
import {
  initializeNavigation,
  registerAppInstance,
  unregisterAppInstance,
} from '../router/navigate';
import { clearRouteState } from '../router/store';
import { ensureBrowserRuntime } from './composition';
import { resolveRootElement } from './root-element';
import { wrapRootRouteHandler } from './root-handler';
import type { BootAppRouteSource } from './types';
import {
  attachSessionAuthRoot,
  detachSessionAuthRoot,
  isSessionDataRuntime,
} from './session-auth-runtime';
import { getSessionAuthState } from '../router/session-auth-state';

export class AppRoot implements AppRootHandle {
  readonly element: Element;
  readonly root: Root;
  appRuntime: AppRenderRuntime | undefined;
  cspNonce: string | undefined;
  cleanupStrict = false;
  /** The route handler as supplied, before wrapping. */
  component: ComponentFunction;
  handler: ComponentFunction;
  /** Changes when the route lifetime is replaced. */
  generation = 0;
  routed = false;
  /** A commit is in progress, so teardown waits for it to finish. */
  committing = false;
  /** `cleanupApp` was called during that commit. */
  disposeRequested = false;
  readonly callbacks = new Set<() => void>();

  constructor(
    element: Element,
    component: ComponentFunction,
    hydrate: boolean,
    hydrateOptions?: HydrationOptions
  ) {
    this.element = element;
    this.root = createRoot(element, { owner: null, hydrate, hydrateOptions });
    provideDefaultPortal(this.root.owner, element);
    this.component = component;
    this.handler = component;
  }

  view(): JSXElement {
    return {
      $$typeof: ELEMENT_TYPE,
      type: RootView,
      props: { handler: this.handler, runtime: this.appRuntime },
      key: this.routed ? 0 : this.generation,
    } as unknown as JSXElement;
  }
}

interface RootViewProps {
  handler: ComponentFunction;
  runtime: AppRenderRuntime | undefined;
}

function RootView(props: RootViewProps, context?: unknown): unknown {
  provideAppRuntime(props.runtime);
  // The handler runs inline; diagnostics name its hooks after it.
  const instance = currentComponent();
  if (instance) instance.name = props.handler.name || null;
  return props.handler({}, context as never);
}

const appRoots = new WeakMap<Element, AppRoot>();
let routedRootCount = 0;

export function getAppRoot(element: Element): AppRoot | undefined {
  return appRoots.get(element);
}

export function registerRootCleanupCallback(
  rootElement: Element,
  callback: () => void
): () => void {
  const app = appRoots.get(rootElement);
  if (!app) {
    // The app is already gone, so what the callback releases is released now.
    callback();
    return () => {};
  }
  app.callbacks.add(callback);
  return () => app.callbacks.delete(callback);
}

/**
 * Run a commit and the work it scheduled. A teardown requested meanwhile (by a
 * `ref`, a focus handler, a `connectedCallback`) runs once the commit is over,
 * so that everything the commit set up is in place to be released. Its cleanup
 * failures are reported: the caller of `cleanupApp` has already returned.
 */
function whileCommitting(
  app: AppRoot,
  routed: boolean,
  work: () => void
): void {
  const nested = app.committing;
  app.committing = true;
  try {
    work();
  } finally {
    app.committing = nested;
    if (!nested && app.disposeRequested && appRoots.get(app.element) === app) {
      // Route state is released with the last routed app, mounted or not yet.
      if (routed && !app.routed) {
        app.routed = true;
        routedRootCount++;
      }
      finishCommit(() => disposeAppRoot(app));
    }
  }
}

function disposeAppRoot(app: AppRoot): void {
  if (appRoots.get(app.element) !== app) return;
  if (app.committing) {
    app.disposeRequested = true;
    return;
  }
  appRoots.delete(app.element);
  restoreInnerHTML(app.element);
  const errors = app.root.dispose();
  for (const callback of Array.from(app.callbacks)) {
    try {
      callback();
    } catch (error) {
      errors.push(error);
    }
  }
  app.callbacks.clear();
  unregisterAppInstance(app);
  if (app.routed) {
    app.routed = false;
    routedRootCount--;
    if (routedRootCount === 0) clearRouteState();
  }
  if (errors.length === 0) return;
  if (app.cleanupStrict) {
    throw new AggregateError(errors, 'cleanup failed for app root');
  }
  reportUncaughtErrorLater(
    errors.length === 1
      ? errors[0]
      : new AggregateError(errors, 'cleanup failed for app root')
  );
}

/**
 * Clearing a root's markup with `innerHTML = ''` tears the app down first,
 * so its lifetimes end with the DOM they own.
 */
function interceptInnerHTML(app: AppRoot): void {
  const element = app.element;
  const descriptor =
    Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML') ??
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      'innerHTML'
    );
  if (!descriptor?.set || !descriptor.get) return;
  try {
    Object.defineProperty(element, 'innerHTML', {
      configurable: true,
      get(this: Element) {
        return descriptor.get!.call(this);
      },
      set(this: Element, value: string) {
        if (value === '' && appRoots.get(this) === app) {
          disposeAppRoot(app);
          if (appRoots.has(this)) return;
        }
        descriptor.set!.call(this, value);
      },
    });
  } catch {
    // A frozen element keeps the native accessor.
  }
}

function restoreInnerHTML(element: Element): void {
  if (Object.prototype.hasOwnProperty.call(element, 'innerHTML')) {
    Reflect.deleteProperty(element, 'innerHTML');
  }
}

export interface MountOptions {
  cleanupStrict?: boolean;
  appRuntime?: AppRenderRuntime;
  cspNonce?: string;
  /** The container holds server-rendered markup for this app to adopt. */
  hydrate?: boolean;
  /** How hydration treats server markup: strict attributes, mismatch reports. */
  hydrateOptions?: HydrationOptions;
  /** Navigation is registered for this root once it has mounted. */
  routed?: boolean;
  /** Runs after the render commits, before the work it scheduled flushes. */
  onCommit?: () => void;
}

/**
 * Run work that follows a commit. The page already shows that commit, so a
 * failure is reported and the caller carries on to leave the app complete.
 */
export function finishCommit(work: () => void): void {
  try {
    work();
  } catch (error) {
    reportUncaughtErrorLater(error);
  }
}

/**
 * Commit the app's view. Throws when nothing was committed, and an app that
 * fails that way on its first render is removed. Once the view is in the
 * document a failure (a `ref`, a mount effect) is reported instead.
 */
function commitView(app: AppRoot, created: boolean): void {
  let prepared: ReturnType<Root['prepare']>;
  try {
    prepared = app.root.prepare(app.view());
    prepared.apply();
  } catch (error) {
    if (created) {
      app.committing = false;
      try {
        disposeAppRoot(app);
        detachSessionAuthRoot(app);
      } catch (cleanup) {
        reportUncaughtErrorLater(cleanup);
      }
    }
    throw error;
  }
  finishCommit(() => prepared.publish());
}

/**
 * Render what a commit scheduled. A failure is reported for a mount, and for a
 * write by a handler or `batch()` during the commit, which would have been
 * reported like any handler's. Anything else is thrown to the caller.
 */
function flushCommit(report: boolean, heldBefore: number): void {
  if (report || getHeldBatchCount() !== heldBefore) finishCommit(flushSync);
  else flushSync();
}

/** Mount `component` at `rootElement`, or re-render the app already there. */
export function mountOrUpdate(
  rootElement: Element,
  component: ComponentFunction,
  options?: MountOptions
): AppRoot {
  ensureBrowserRuntime();
  const nonce = validateCspNonce(options?.cspNonce);
  let app = appRoots.get(rootElement);
  const created = app === undefined;
  const replacingIsland =
    app !== undefined && app.component !== component && !app.routed;
  if (!app) {
    app = new AppRoot(
      rootElement,
      component,
      options?.hydrate === true,
      options?.hydrateOptions
    );
    appRoots.set(rootElement, app);
    interceptInnerHTML(app);
  } else if (app.component !== component) {
    // A different component starts fresh state.
    app.generation++;
  }
  app.component = component;
  app.handler = wrapRootRouteHandler(component, nonce);
  app.cspNonce = nonce;
  app.appRuntime = options?.appRuntime;
  attachSessionAuthRoot(app, () => disposeAppRoot(app!));
  if (typeof options?.cleanupStrict === 'boolean') {
    app.cleanupStrict = options.cleanupStrict;
  }
  const mounted = app;
  // Mounting again after a `cleanupApp` in the same commit keeps the app.
  mounted.disposeRequested = false;
  whileCommitting(mounted, options?.routed === true || mounted.routed, () => {
    const commit = () => {
      commitView(mounted, created);
      options?.onCommit?.();
      finishCommit(flushSync);
    };
    // The replaced component's portal content must not render into the new one.
    if (replacingIsland) withoutPortalWritesUnder(mounted.root.owner, commit);
    else commit();
  });
  if (replacingIsland) {
    const callbacks = Array.from(app.callbacks);
    app.callbacks.clear();
    const errors: unknown[] = [];
    for (const callback of callbacks) {
      try {
        callback();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      if (app.cleanupStrict) {
        throw new AggregateError(errors, 'cleanup failed for app root');
      }
      reportUncaughtErrorLater(
        errors.length === 1
          ? errors[0]
          : new AggregateError(errors, 'cleanup failed for app root')
      );
    }
  }
  return app;
}

export async function registerAppNavigation(
  rootElement: Element,
  path: string,
  source: BootAppRouteSource
): Promise<void> {
  ensureBrowserRuntime();
  const app = appRoots.get(rootElement);
  if (!app) throw new Error('Internal error: app instance missing');
  if (!app.routed) {
    app.routed = true;
    routedRootCount++;
  }
  registerAppInstance(app, path, source);
  initializeNavigation();
}

export function activateHydrationBoundary(
  rootElement: Element,
  boundary: Element
): boolean {
  const app = appRoots.get(rootElement);
  if (!app || !rootElement.contains(boundary)) return false;
  const host = dormantHostFor(boundary);
  if (!host) return false;
  let parent: Parent | null = host.parent;
  while (parent && parent.kind !== ROOT) parent = parent.parent;
  if (parent !== app.root.node) return false;

  const pass = new Pass();
  try {
    pass.run(() => hydrateDormantHost(pass, host));
  } catch (error) {
    for (const failure of pass.discard()) reportUncaughtErrorLater(failure);
    throw clarifyRenderOverflow(error);
  }
  const heldBefore = getHeldBatchCount();
  whileCommitting(app, true, () => {
    pass.commit();
    settleHeldContent(rootElement);
    // Activation is routed boot work, but its callers take a throw as a failed
    // activation, so only a write during the commit is reported.
    flushCommit(false, heldBefore);
  });
  return true;
}

/**
 * Tear down the app mounted at `root`: its content, lifetimes, and cleanup
 * callbacks, and its route registration.
 */
export function cleanupApp(root: Element | string): void {
  const rootElement = resolveRootElement(root);
  if (!rootElement) return;
  const app = appRoots.get(rootElement);
  if (app) disposeAppRoot(app);
}

/** Replace a mounted app's data owner without replacing its component lifetime. */
export function replaceDataRuntime(
  root: Element | string,
  next: DataRuntime
): void {
  const rootElement = resolveRootElement(root);
  const app = rootElement ? appRoots.get(rootElement) : undefined;
  if (!app)
    throw new Error('[Askr] replaceDataRuntime requires a mounted app root.');
  if (
    getSessionAuthState(app.appRuntime?.routeAuth) &&
    !isSessionDataRuntime(next)
  ) {
    throw new TypeError('[Askr] Session auth owns its data runtime.');
  }
  const state = findDataRuntimeState(next);
  if (!state)
    throw new Error(
      '[Askr] data runtime was not created by createDataRuntime().'
    );
  assertDataRuntimeActive(state);
  const previous = app.appRuntime;
  if (previous?.dataRuntime === next) return;
  app.appRuntime = previous
    ? { ...previous, owner: {}, dataRuntime: next }
    : createAppRenderRuntime({ dataRuntime: next });
  let prepared: ReturnType<Root['prepare']> | undefined;
  try {
    prepared = app.root.prepare(app.view());
    prepared.apply();
  } catch (error) {
    app.appRuntime = previous;
    throw error;
  }
  const heldBefore = getHeldBatchCount();
  try {
    prepared.publish();
  } catch (error) {
    if (prepared.aborted) app.appRuntime = previous;
    throw error;
  }
  flushCommit(app.routed, heldBefore);
}

/** Check whether an app is currently mounted at `root`. */
export function hasApp(root: Element | string): boolean {
  const rootElement = resolveRootElement(root);
  const app = rootElement ? appRoots.get(rootElement) : undefined;
  return app !== undefined && !app.disposeRequested;
}
